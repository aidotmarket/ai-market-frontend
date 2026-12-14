'use client';

import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ComponentProps, type MouseEvent } from 'react';
import Link from 'next/link';
import { checkoutReplayKey, clearCheckoutReplay, clearHandoffCheckoutReplay, readHandoffCheckoutReplays, readCheckoutReplay, saveCheckoutReplay } from '@/lib/checkout-replay';
import { createHandoffOperationTracker } from '@/lib/checkout-handoff-operation-tracker';
import { handoffGateGuidance, handoffRefusal } from '@/lib/checkout-handoff-refusal';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { useParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { createCheckout, getCheckoutHandoff, type CheckoutHandoff } from '@/api/checkout';
import { getListing } from '@/api/listings';
import BuyButton, { parseCheckoutRefusal } from '@/components/BuyButton';
import { checkoutDestination, checkoutDomainEnabled, checkoutWebPath, paymentUrl, validHandoffToken } from '@/lib/checkout-domain';
import { isListingLicenseDetails } from '@/lib/listingLicense';
import type { ListingDetail } from '@/types';
import { AxiosError } from 'axios';

const tracker = createHandoffOperationTracker();
type Review = ReturnType<typeof tracker.openReview>;
type Inspection = ReturnType<Review['beginInspection']>;
const noopSubscribe = () => () => {};
const initialRevision = () => 0;

function receiptKind(handoff: CheckoutHandoff) {
  if (handoff.status !== 'consumed') return;
  if (handoff.checkout_status === 'failed' || handoff.checkout_status === 'refunded' || handoff.checkout_status === 'payment_conflict'
    || (handoff.checkout_status === 'finalised' && handoff.checkout_url === null && !!handoff.order_id)) return 'closed';
  return handoff.checkout_status === 'finalised' ? 'finalised' : 'processing';
}

export default function CheckoutHandoffReview() {
  const { token } = useParams<{ token: string }>();
  const { user, token: accessToken, hydrated, isLoading } = useAuthStore();
  const enabled = checkoutDomainEnabled();
  const valid = validHandoffToken(token);
  const sessionGeneration = useSessionGeneration(accessToken);
  const buyerId = user?.id;
  const identity = JSON.stringify([buyerId, sessionGeneration, token]);
  const canInspect = enabled && valid && hydrated && !isLoading && !!accessToken && !!buyerId;
  const [view, setView] = useState<{ identity: string; review: Review } | null>(null);
  const review = canInspect && view?.identity === identity ? view.review : null;
  const [data, setData] = useState<{ review: Review; handoff: CheckoutHandoff; listing: ListingDetail | null; inspection: Inspection } | null>(null);
  const [error, setError] = useState<{ review: Review; cause: unknown } | null>(null);
  const [expired, setExpired] = useState<{ review: Review; inspection: Inspection; uncertain: boolean } | null>(null);
  useSyncExternalStore(review?.subscribe ?? noopSubscribe, review?.getRevision ?? initialRevision, initialRevision);

  useLayoutEffect(() => {
    if (!canInspect || !buyerId) return;
    const review = tracker.openReview(buyerId, token);
    review.restoreSavedClaims(readHandoffCheckoutReplays(buyerId, token));
    setView({ identity, review });
    return () => review.release();
  }, [canInspect, buyerId, token, identity]);

  const inspect = useCallback(async (review: Review, explicit: boolean, existingListing?: ListingDetail | null) => {
    if (!review.isActive()) return;
    const inspection = review.beginInspection(explicit);
    setError(null);
    setExpired(null);
    let outcome: Parameters<typeof inspection.finish>[0] = { refusal: 'transient' };
    let next: { handoff: CheckoutHandoff; listing: ListingDetail | null } | undefined;
    let failure: { cause: unknown } | undefined;
    let expiry: { uncertain: boolean } | undefined;
    try {
      const handoff = await getCheckoutHandoff(token);
      let listing: ListingDetail | null = null;
      const elapsedOpen = () => handoff.status === 'open' && Date.parse(handoff.expires_at) <= Date.now();
      if (handoff.status === 'open' && !elapsedOpen() && review.canInspectOpen(explicit)) {
        try {
          listing = existingListing ?? await getListing(encodeURIComponent(handoff.listing_id));
        } catch {
          // A listing read failure does not invalidate the handoff or its known facts.
        }
      }
      if (handoff.status === 'expired' || handoff.status === 'superseded' || elapsedOpen()) {
        // Expiry can close an open link while the same purchase still needs reconciliation.
        const uncertain = handoff.status !== 'superseded' && (review.hasPurchaseClaim() || review.hasRecoverableClaim());
        expiry = { uncertain };
        outcome = { refusal: uncertain ? 'transient' : 'terminal' };
      } else {
        outcome = { facts: { ...handoff, status: handoff.status }, receipt: receiptKind(handoff) };
        next = { handoff, listing };
      }
    } catch (cause) {
      outcome = { refusal: handoffRefusal(cause, 'inspection') };
      failure = { cause };
    } finally {
      inspection.finish(outcome);
      if (buyerId && (inspection.rejectedAcceptance() || review.getRefusal() === 'terminal' || review.hasClosedReceipt())) {
        clearHandoffCheckoutReplay(buyerId, token);
      }
    }
    if (!inspection.isCurrent()) return;
    if (failure) setError({ review, cause: failure.cause });
    if (next) setData({ review, ...next, inspection });
    if (expiry) setExpired({ review, inspection, ...expiry });
  }, [buyerId, token]);

  useLayoutEffect(() => {
    if (!review) return;
    const refusal = review.getRefusal();
    const recheckOpenGate = refusal === 'gate' && review.canInspectOpen(true);
    if (!refusal || recheckOpenGate) void inspect(review, recheckOpenGate);
  }, [review, user, inspect]);

  const current = data?.review === review ? data : null;
  const pending = review?.isPending() ?? false;
  const refusal = review?.getRefusal();
  const access = current?.inspection.access();
  const failure = error?.review === review ? error.cause : null;
  const checkStatus = () => { if (review) void inspect(review, true); };
  const path = `/checkout/h/${token}`;

  useEffect(() => {
    if (!review || current?.handoff.status !== 'open') return;
    const expiry = Date.parse(current.handoff.expires_at);
    if (expiry <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = expiry - Date.now();
      if (remaining <= 0) void inspect(review, false, current.listing);
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [review, current, inspect]);

  useEffect(() => {
    if (!buyerId || current?.handoff.status !== 'consumed' || !current.inspection.access()) return;
    const { handoff } = current;
    if (receiptKind(handoff) !== 'processing') {
      current.review.retireAcceptance();
      clearCheckoutReplay(checkoutReplayKey(buyerId, handoff.listing_id, handoff.version_id, token));
    }
  }, [buyerId, current, access, token]);

  let content;
  const status = (failure as { response?: { status?: number } } | null)?.response?.status;
  const guidance = failure ? handoffGateGuidance(failure) : null;
  const detail = failure instanceof AxiosError ? parseCheckoutRefusal(failure, enabled, path) : null;
  const refusalPath = detail?.webPath ?? guidance?.webPath;
  const reconciliationPath = checkoutWebPath(detail?.reconciliationUrl);
  const available = !!current && !!access;
  const keepFormMounted = pending && !refusal && current?.handoff.status === 'open' && !!current.listing;
  const uncertainPurchase = review?.hasPurchaseClaim() || review?.hasRecoverableClaim();
  const orders = <Link href="/dashboard/orders" prefetch={false}>Check your orders</Link>;

  if (!enabled || !valid) content = <><h1>Checkout link unavailable</h1><p>Return to the listing to review checkout.</p></>;
  else if (!hydrated || isLoading) content = <p role="status">Loading checkout…</p>;
  else if (!buyerId || !accessToken || status === 401) content = <><h1>Review checkout</h1><Link href={`/login?redirect=${encodeURIComponent(path)}`} prefetch={false}>Sign in to review checkout</Link></>;
  else if (!available && !pending && expired?.review === review && expired.inspection.isCurrent()) {
    content = <><h1>Checkout link expired or replaced</h1>
      {expired.uncertain ? <><p>Check your orders for this purchase before starting a new checkout.</p>
        {orders}<button onClick={checkStatus}>Check checkout status</button></>
        : <p>Return to the listing to start a new checkout.</p>}</>;
  } else if (!available && !keepFormMounted && (refusal || (!pending && current))) {
    const unavailable = refusal === 'terminal' || refusal === 'gate' || refusal === 'purchase-gate' || status === 403;
    content = <><h1>{unavailable ? 'Checkout link unavailable' : 'Checkout status needs checking'}</h1>
      <p role="alert">{guidance?.message ?? (detail && (detail.blocked || refusal === 'purchase-gate') ? detail.message : undefined)
        ?? (refusal === 'terminal' ? 'This checkout can no longer continue.' : 'Check checkout status before continuing.')}</p>
      {refusalPath && <Link href={refusalPath} prefetch={false}>
        {detail?.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : detail?.linkLabel ?? 'Review listing'}
      </Link>}
      {reconciliationPath && <Link href={reconciliationPath} prefetch={false}>Reconcile legal identity</Link>}
      {uncertainPurchase && <><p>Your purchase may have started. Check your orders before starting a new checkout.</p>{orders}</>}
      <button onClick={checkStatus}>Check checkout status</button></>;
  } else if (!current || !review) content = <p role="status">Loading checkout…</p>;
  else {
    const { handoff, listing, inspection } = current;
    const canStart = () => inspection.canUseResult()
      && (handoff.status !== 'open' || Date.parse(handoff.expires_at) > Date.now());
    const guardOrder = (event: MouseEvent) => { if (!inspection.access()) event.preventDefault(); };
    const guardPayment = (event: MouseEvent) => { if (!inspection.canUseResult()) event.preventDefault(); };
    const replayKey = checkoutReplayKey(buyerId, handoff.listing_id, handoff.version_id, token);
    const saved = review.getAcceptance(replayKey) ?? readCheckoutReplay(replayKey, true)?.acceptance;
    const matchingReplay = saved && saved.accept_license_sha256 === handoff.license_sha256
      && saved.accept_covenant_sha256 === handoff.covenant_sha256
      && (saved.accept_rider_sha256 ?? null) === handoff.rider_sha256 ? saved : undefined;
    const handoffReview: NonNullable<ComponentProps<typeof BuyButton>['handoffReview']> = {
      blocked: !access,
      canStart,
      acceptance: handoff.status === 'consumed' ? matchingReplay : undefined,
      async purchase(acceptance, navigate) {
        if (!canStart() || (handoff.status === 'consumed' && acceptance !== matchingReplay)) return;
        const purchase = review.beginPurchase(acceptance);
        saveCheckoutReplay(replayKey, { acceptance });
        let destination: string | null = null;
        let outcome: Parameters<typeof purchase.finish>[0] = { refusal: 'transient' };
        try {
          const result = await createCheckout(handoff.listing_id, handoff.version_id, acceptance, { handoffToken: token });
          destination = checkoutDestination(result);
          // Keep the response in this operation's caller. The shared tracker sees IDs only.
          if (destination) outcome = { facts: { order_id: result.order_id, transaction_id: result.transaction_id } };
        } catch (cause) {
          outcome = { refusal: handoffRefusal(cause, 'purchase') };
          if (review.isActive()) setError({ review, cause });
          return;
        } finally {
          purchase.finish(outcome);
          if (review.getRefusal() === 'terminal' || review.hasClosedReceipt()) clearHandoffCheckoutReplay(buyerId, token);
        }
        await review.waitForIdle();
        if (destination && purchase.canUseResult() && navigate(destination)) {
          review.retireAcceptance();
          clearCheckoutReplay(replayKey);
        }
      },
    };
    if (handoff.status === 'consumed') {
      const finalised = handoff.checkout_status === 'finalised';
      const processing = handoff.checkout_status === 'reserved' || handoff.checkout_status === 'provider_unknown';
      content = <><h1>Checkout {finalised ? 'started' : handoff.checkout_status === 'failed' ? 'failed' : handoff.checkout_status === 'refunded' ? 'refunded' : handoff.checkout_status === 'payment_conflict' ? 'needs review' : 'processing'}</h1>
        {pending && !processing && <p role="status">Checking checkout status…</p>}
        {processing && <><p role="status">Checkout is processing. Check its status before continuing.</p><button onClick={checkStatus}>Check checkout status</button></>}
        {processing && matchingReplay && <div hidden={!access}>
          <BuyButton key={identity} listingId={handoff.listing_id} versionId={handoff.version_id}
            slug="" price={handoff.price_cents / 100} pricingType="one_time"
            checkoutContext={{ handoffToken: token }} handoffReview={handoffReview} recoveryOnly />
        </div>}
        {handoff.checkout_status === 'payment_conflict' && <p role="alert">A payment is being reconciled. This cancelled order will not be fulfilled.</p>}
        {access === 'checkout' && finalised && paymentUrl(handoff.checkout_url) && <a href={handoff.checkout_url} onClick={guardPayment} onAuxClick={guardPayment} rel="noreferrer" referrerPolicy="no-referrer">Continue to payment</a>}
        {access && handoff.order_id && <Link href={`/dashboard/orders/${encodeURIComponent(handoff.order_id)}`} onClick={guardOrder} onAuxClick={guardOrder}>View order</Link>}</>;
    } else if (handoff.status !== 'open' || Date.parse(handoff.expires_at) <= Date.now()) {
      content = pending ? <p role="status">Checking checkout status…</p>
        : <><h1>Checkout link expired or replaced</h1><p>Return to the listing to start a new checkout.</p></>;
    } else if (!listing) {
      content = <><h1>Checkout link unavailable</h1><p role="alert">Could not load the listing to review checkout.</p>
        <button onClick={checkStatus}>Check checkout status</button></>;
    } else if (saved && !matchingReplay) {
      content = <><h1>Checkout status needs checking</h1><button onClick={checkStatus}>Check checkout status</button></>;
    } else {
      const license = isListingLicenseDetails(listing.license) ? listing.license : undefined;
      if (!license || listing.id !== handoff.listing_id || license.sha256 !== handoff.license_sha256
        || license.covenant_sha256 !== handoff.covenant_sha256 || license.rider_sha256 !== handoff.rider_sha256
        || Math.round(listing.pricing.price * 100) !== handoff.price_cents) {
        content = <><h1>The terms changed</h1><Link href={`/listings/${encodeURIComponent(listing.slug)}`} prefetch={false}>Review the current listing</Link></>;
      } else content = <><h1 className="text-2xl font-semibold">Review checkout for {listing.title}</h1>
        <p>{handoff.currency} {(handoff.price_cents / 100).toFixed(2)}</p>
        <p>Review the licence and confirm your authority before continuing to payment.</p>
        <BuyButton key={identity} listingId={listing.id} slug={listing.slug} price={listing.pricing.price}
          pricingType={listing.pricing.pricing_type} versionId={handoff.version_id} licenseDetails={license}
          checkoutContext={{ handoffToken: token }} handoffReview={handoffReview}
          disabledReason={(pending ? 'Checking checkout status before starting a purchase.' : undefined) || listing.purchase_hold_reason || (!listing.purchasable ? 'This listing is currently unavailable for purchase.' : undefined)} /></>;
    }
  }
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12">{content}</main>;
}
