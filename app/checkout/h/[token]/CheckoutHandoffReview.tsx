'use client';

import { useLayoutEffect, useRef, useState, useEffect, type MouseEvent } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AxiosError } from 'axios';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { useAuthStore } from '@/store/auth';
import { createCheckout, getCheckoutHandoff, type CheckoutHandoff } from '@/api/checkout';
import { getListing } from '@/api/listings';
import BuyButton, { parseCheckoutRefusal, type CheckoutRefusal } from '@/components/BuyButton';
import { checkoutDomainEnabled, checkoutErrorCode, checkoutOutcome, paymentUrl, validHandoffToken } from '@/lib/checkout-domain';
import { checkoutReplayKey, clearCheckoutReplay, readCheckoutReplay, saveCheckoutReplay } from '@/lib/checkout-replay';
import { handoffOperationTracker, matchesHandoffAcceptance } from '@/lib/checkout-handoff-operation-tracker';
import { isListingLicenseDetails } from '@/lib/listingLicense';
import type { LicenseAcceptanceFields, ListingDetail } from '@/types';

type ReviewOwner = ReturnType<typeof handoffOperationTracker.openReview>;
type InspectionResult = NonNullable<ReturnType<ReviewOwner['beginInspection']>>['result'];
type Receipt = Pick<CheckoutHandoff, 'order_id' | 'transaction_id' | 'checkout_url' | 'checkout_status'>;
type Review = { handoff: CheckoutHandoff; listing: ListingDetail | null; result: InspectionResult };
type State =
  | { kind: 'loading' }
  | { kind: 'review'; review: Review }
  | { kind: 'receipt'; receipt: Receipt; check: InspectionResult['check']; refusal?: CheckoutRefusal }
  | { kind: 'failure'; cause: unknown }
  | { kind: 'check' };

const reviewMessage = 'Check the status of this same checkout before continuing.';
const reconciliationMessage = 'This checkout needs reconciliation. Keep this link and contact support to resolve its status.';
const openPurchaseMessage = 'The purchase outcome is unresolved and the link still shows open. Check the status of this same checkout again before continuing.';
const correctableCodes = new Set([
  'TERMS_ACCEPTANCE_REQUIRED', 'LICENSE_ACCEPTANCE_STALE', 'LICENSE_RIDER_ACCEPTANCE_STALE',
  'LICENSE_ACCEPTANCE_INVALID', 'LICENSE_AUTHORITY_REQUIRED', 'BUYER_LEGAL_IDENTITY_REQUIRED', 'LEGAL_IDENTITY_CONFLICT',
]);

export default function CheckoutHandoffReview() {
  const { token } = useParams<{ token: string }>();
  const { user, token: accessToken, hydrated, isLoading } = useAuthStore();
  const generation = useSessionGeneration(accessToken);
  if (!checkoutDomainEnabled() || !validHandoffToken(token)) {
    return <main className="mx-auto max-w-xl space-y-6 px-6 py-12"><h1>Checkout link unavailable</h1><p>Return to the listing to review checkout.</p></main>;
  }
  if (!hydrated || isLoading) return <p role="status">Loading checkout…</p>;
  if (!user || !accessToken) return <SignIn token={token} />;
  return <ActiveReview key={JSON.stringify([user.id, generation, token])} buyerId={user.id} token={token} accessToken={accessToken} />;
}

function SignIn({ token }: { token: string }) {
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12"><h1>Review checkout</h1>
    <Link href={`/login?redirect=${encodeURIComponent(`/checkout/h/${token}`)}`} prefetch={false}>Sign in to review checkout</Link></main>;
}

function ActiveReview({ buyerId, token, accessToken }: { buyerId: string; token: string; accessToken: string }) {
  const ownerRef = useRef<ReviewOwner | null>(null);
  const purchaseSource = useRef<Review | null>(null);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [, refresh] = useState(0);
  const [formRefusal, setFormRefusal] = useState<CheckoutRefusal | null>(null);

  function isCurrent(owner: ReviewOwner | null) {
    const auth = useAuthStore.getState();
    return !!owner?.isActive() && checkoutDomainEnabled() && auth.user?.id === buyerId
      && auth.token === accessToken && auth.hydrated && !auth.isLoading;
  }

  function replayKey(handoff: CheckoutHandoff) {
    return checkoutReplayKey(buyerId, handoff.listing_id, handoff.version_id, token);
  }

  function hasSavedClaim(handoff: CheckoutHandoff) {
    try {
      return sessionStorage.getItem(replayKey(handoff)) !== null;
    } catch {
      return true;
    }
  }

  async function inspect(owner: ReviewOwner, explicit = false, checkExpiry = true) {
    if (!isCurrent(owner)) return;
    const operation = owner.beginInspection(explicit);
    if (!operation) {
      if (owner.isActive()) setState({ kind: 'check' });
      return;
    }
    setState({ kind: 'loading' });
    let handoff: CheckoutHandoff;
    try {
      handoff = await getCheckoutHandoff(token);
    } catch (cause) {
      if (cause instanceof Error && cause.message === 'INVALID_RESPONSE') operation.markUnresolved();
      else operation.markUncertain();
      if (isCurrent(owner)) setState({ kind: 'failure', cause });
      return;
    }

    if (operation.observe(handoff, hasSavedClaim(handoff))) clearCheckoutReplay(replayKey(handoff));
    if (!isCurrent(owner)) return;
    const open = handoff.status === 'open';
    if (checkExpiry && open && Date.parse(handoff.expires_at) <= Date.now() && operation.result.check('retry') === 'none') {
      // The expiry response can race a server-side reservation. Inspect again through the owner.
      return inspect(owner, false, false);
    }
    let listing: ListingDetail | null = null;
    if (open && operation.result.check('retry') === 'none' && Date.parse(handoff.expires_at) > Date.now() && !hasSavedClaim(handoff)) {
      try {
        listing = await getListing(encodeURIComponent(handoff.listing_id));
      } catch (cause) {
        if (isCurrent(owner)) setState({ kind: 'failure', cause });
        return;
      }
    }
    if (isCurrent(owner)) setState({ kind: 'review', review: { handoff, listing, result: operation.result } });
  }

  useLayoutEffect(() => {
    const owner = handoffOperationTracker.openReview(buyerId, token, () => refresh(value => value + 1));
    ownerRef.current = owner;
    // StrictMode can retire the first setup before any request is sent.
    void Promise.resolve().then(() => inspect(owner));
    return () => {
      owner.release();
      ownerRef.current = null;
    };
    // The keyed review gives this lifetime a single buyer and token.
  }, [buyerId, token]);

  const review = state.kind === 'review' ? state.review : null;
  useEffect(() => {
    const owner = ownerRef.current;
    if (!owner || review?.handoff.status !== 'open' || !review.listing) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(expiry: number) {
      const remaining = expiry - Date.now();
      timer = setTimeout(() => {
        if (Date.now() < expiry) schedule(expiry);
        else if (owner?.isActive() && review?.result.check('retry') === 'none') void inspect(owner, false, false);
      }, Math.min(Math.max(0, remaining), 2_147_483_647));
    }
    schedule(Date.parse(review.handoff.expires_at));
    return () => clearTimeout(timer);
  }, [review]);

  function checkStatus() {
    const owner = ownerRef.current;
    if (owner && owner.status() !== 'busy') void inspect(owner, true);
  }

  async function purchase(source: Review, acceptance: LicenseAcceptanceFields) {
    const owner = ownerRef.current;
    const { handoff, listing, result } = source;
    const key = replayKey(handoff);
    const open = handoff.status === 'open';
    if (!owner || !isCurrent(owner)) return;
    if (result.check('retry') !== 'none') {
      setState({ kind: 'check' });
      return;
    }
    if (open && (!listing?.purchasable || listing.purchase_hold_reason || hasSavedClaim(handoff))) {
      setState({ kind: 'check' });
      return;
    }
    const operation = owner.beginPurchase(result, acceptance);
    if (!operation) {
      setState({ kind: 'check' });
      return;
    }
    purchaseSource.current = source;
    setFormRefusal(null);
    const replay = { acceptance };
    saveCheckoutReplay(key, replay);
    try {
      if (sessionStorage.getItem(key) !== JSON.stringify(replay)) throw new Error('Checkout recovery storage unavailable');
    } catch {
      purchaseSource.current = null;
      operation.markUnresolved();
      if (isCurrent(owner)) setState({ kind: 'check' });
      return;
    }
    if (!isCurrent(owner)) {
      operation.markUncertain();
      purchaseSource.current = null;
      return;
    }

    try {
      const receipt = await createCheckout(handoff.listing_id, handoff.version_id, acceptance, { handoffToken: token });
      if (operation.observe(receipt)) clearCheckoutReplay(key);
      if (isCurrent(owner)) setState({ kind: 'receipt', receipt, check: operation.check });
    } catch (cause) {
      const outcome = checkoutOutcome(cause);
      const code = checkoutErrorCode(cause);
      const refusal = cause instanceof AxiosError ? parseCheckoutRefusal(cause, true, window.location.pathname) : undefined;
      const detail = (cause as { response?: { data?: { detail?: Receipt } } })?.response?.data?.detail;
      if (outcome === 'terminal' && detail?.order_id && detail.transaction_id) {
        const receipt = { ...detail, checkout_url: null };
        if (operation.observe(receipt)) clearCheckoutReplay(key);
        if (isCurrent(owner)) setState({ kind: 'receipt', receipt, check: operation.check, refusal });
      } else if (outcome === 'terminal' || outcome === 'operator' || code === 'HANDOFF_PURCHASE_BINDING_CHANGED' || code === 'CHECKOUT_REQUEST_CHANGED') {
        operation.markUnresolved();
        if (isCurrent(owner)) setState({ kind: 'failure', cause });
      } else if (open && outcome === 'rejected' && code && correctableCodes.has(code)) {
        const restored = operation.rejectOpenPurchase();
        clearCheckoutReplay(key);
        if (isCurrent(owner) && restored) {
          setFormRefusal(refusal ?? null);
          setState({ kind: 'review', review: { ...source, result: restored } });
        }
      } else {
        operation.markUncertain();
        if (isCurrent(owner)) setState({ kind: 'failure', cause });
      }
    } finally {
      purchaseSource.current = null;
    }
  }

  const ownerStatus = ownerRef.current?.status();
  const busy = ownerStatus === 'busy';
  const keepingForm = busy && review?.handoff.status === 'open' && purchaseSource.current === review;
  const reconcile = ownerStatus === 'reconcile';
  const statusButton = <button type="button" disabled={busy} onClick={checkStatus}>Check checkout status</button>;
  function guard(check: InspectionResult['check']): InspectionResult['check'] {
    return action => isCurrent(ownerRef.current) ? check(action) : 'blocked';
  }
  function showStatusCheck() {
    if (isCurrent(ownerRef.current)) setState({ kind: 'check' });
  }
  let content;

  if (state.kind === 'failure') {
    const cause = state.cause;
    const status = (cause as { response?: { status?: number } })?.response?.status;
    const refusal = cause instanceof AxiosError && checkoutOutcome(cause) !== 'retry'
      ? parseCheckoutRefusal(cause, true, window.location.pathname) : null;
    if (status === 401) return <SignIn token={token} />;
    content = <><h1>{status === 404 || status === 403 ? 'Checkout link unavailable' : 'Checkout status unavailable'}</h1>
      <p role="alert">{refusal?.message || (reconcile ? reconciliationMessage : reviewMessage)}</p>
      {refusal && reconcile && <p>{reconciliationMessage}</p>}
      {refusal?.webPath && <Link href={refusal.webPath} prefetch={false}>Review listing</Link>}
      {!reconcile && statusButton}</>;
  } else if (busy && !keepingForm) {
    content = <p role="status">Checking checkout status…</p>;
  } else if (state.kind === 'receipt' && state.check('order') !== 'blocked') {
    content = <><h1>Checkout {state.refusal ? 'needs review' : 'started'}</h1>
      {state.refusal && <p role="alert">{state.refusal.message}</p>}
      <ReceiptLinks receipt={state.receipt} check={guard(state.check)} onBlocked={showStatusCheck} /></>;
  } else if (review && (keepingForm || review.result.check('review') !== 'blocked')) {
    const { handoff, listing, result } = review;
    if (handoff.status === 'consumed') {
      const { checkout_status: status } = handoff;
      const orderOnly = result.check('order') === 'order-only';
      const processing = !orderOnly && (status === 'reserved' || status === 'provider_unknown');
      const acceptance = processing && result.check('retry') === 'none' ? readCheckoutReplay(replayKey(handoff), true)?.acceptance : undefined;
      const canRetry = acceptance && handoff.order_id && handoff.transaction_id && matchesHandoffAcceptance(handoff, acceptance);
      content = <><h1>Checkout {status === 'finalised' ? 'started' : status === 'failed' ? 'failed' : status === 'refunded' ? 'refunded' : status === 'payment_conflict' || orderOnly ? 'needs review' : 'processing'}</h1>
        {status === 'payment_conflict' && <p role="alert">A payment is being reconciled. This cancelled order will not be fulfilled.</p>}
        {processing && <><p role="status">Checkout is processing. {reviewMessage}</p>{statusButton}</>}
        {processing && !canRetry && result.check('retry') === 'none' && hasSavedClaim(handoff) && <p role="alert">{reconciliationMessage}</p>}
        {canRetry && <button type="button" onClick={() => {
          if (!isCurrent(ownerRef.current)) return;
          const saved = readCheckoutReplay(replayKey(handoff), true)?.acceptance;
          if (saved && JSON.stringify(saved) === JSON.stringify(acceptance)) void purchase(review, saved);
          else setState({ kind: 'check' });
        }}>Retry checkout</button>}
        <ReceiptLinks receipt={handoff} check={guard(result.check)} onBlocked={showStatusCheck} /></>;
    } else if (!keepingForm && (handoff.status !== 'open' || Date.parse(handoff.expires_at) <= Date.now())) {
      content = <><h1>Checkout link expired or replaced</h1><p>Return to the listing to start a new checkout.</p></>;
    } else if (listing && (keepingForm || (result.check('retry') === 'none' && !hasSavedClaim(handoff)))) {
      const license = isListingLicenseDetails(listing.license) ? listing.license : undefined;
      if (!license || listing.id !== handoff.listing_id || license.sha256 !== handoff.license_sha256
        || license.covenant_sha256 !== handoff.covenant_sha256 || license.rider_sha256 !== handoff.rider_sha256
        || Math.round(listing.pricing.price * 100) !== handoff.price_cents) {
        content = <><h1>The terms changed</h1><Link href={`/listings/${encodeURIComponent(listing.slug)}`} prefetch={false}>Review the current listing</Link></>;
      } else {
        content = <><h1 className="text-2xl font-semibold">Review checkout for {listing.title}</h1>
          <p>{handoff.currency} {(handoff.price_cents / 100).toFixed(2)}</p>
          <p>Review the licence and confirm your authority before continuing to payment.</p>
          {formRefusal && <div role="alert"><p>{formRefusal.message}</p>
            {formRefusal.reconciliationUrl && <Link href={formRefusal.reconciliationUrl}>Reconcile legal identity</Link>}
            {formRefusal.webPath && <Link href={formRefusal.webPath} prefetch={false}>
              {formRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : 'Review listing'}
            </Link>}
          </div>}
          <BuyButton listingId={listing.id} slug={listing.slug} price={listing.pricing.price}
            pricingType={listing.pricing.pricing_type} versionId={handoff.version_id} licenseDetails={license}
            checkoutContext={{ handoffToken: token }} handoffPurchase={{
              canSubmit: () => {
                if (!isCurrent(ownerRef.current) || formRefusal?.blocked) return false;
                const allowed = result.check('retry') === 'none' && Date.parse(handoff.expires_at) > Date.now() && !hasSavedClaim(handoff);
                if (!allowed && ownerRef.current?.status() !== 'busy') showStatusCheck();
                return allowed;
              },
              submit: acceptance => purchase(review, acceptance),
            }}
            disabledReason={keepingForm ? 'Checking checkout status…' : formRefusal?.blocked ? formRefusal.message : listing.purchase_hold_reason || (!listing.purchasable ? 'This listing is currently unavailable for purchase.' : undefined)} /></>;
      }
    }
  }

  if (!content) {
    const checking = state.kind === 'loading' && ownerStatus !== 'recheck' && ownerStatus !== 'purchase-recheck' && !reconcile;
    const open = review?.handoff.status === 'open' && (ownerStatus === 'purchase-recheck' || hasSavedClaim(review.handoff));
    content = checking ? <p role="status">Loading checkout…</p> : <><h1>Check checkout status</h1>
      <p role="alert">{reconcile ? reconciliationMessage : open ? openPurchaseMessage : reviewMessage}</p>
      {!reconcile && statusButton}</>;
  }
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12">{content}</main>;
}

function ReceiptLinks({ receipt, check, onBlocked }: { receipt: Receipt; check: InspectionResult['check']; onBlocked: () => void }) {
  function guard(action: 'order' | 'payment', event: MouseEvent<HTMLAnchorElement>) {
    if (action === 'payment' ? check(action) !== 'none' : check(action) === 'blocked') {
      event.preventDefault();
      onBlocked();
    }
  }
  return <>
    {paymentUrl(receipt.checkout_url) && check('payment') === 'none'
      && <a href={receipt.checkout_url} rel="noreferrer" referrerPolicy="no-referrer" draggable={false}
        onClick={event => guard('payment', event)} onAuxClick={event => guard('payment', event)}
        onContextMenu={event => guard('payment', event)}>Continue to payment</a>}
    {receipt.order_id && check('order') !== 'blocked'
      && <Link href={`/dashboard/orders/${encodeURIComponent(receipt.order_id)}`} prefetch={false} draggable={false}
        onClick={event => guard('order', event)} onAuxClick={event => guard('order', event)}
        onContextMenu={event => guard('order', event)}>View order</Link>}
  </>;
}
