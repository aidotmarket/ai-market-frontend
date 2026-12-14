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
import { hasDeliveredOrderNavigation } from '@/lib/order-status';
import { createScopedPurchaseLookup, type PurchaseLookupResult } from '@/lib/scoped-purchase-lookup';
import type { LicenseAcceptanceFields, ListingDetail } from '@/types';

type ReviewOwner = ReturnType<typeof handoffOperationTracker.openReview>;
type InspectionResult = NonNullable<ReturnType<ReviewOwner['beginInspection']>>['result'];
type Receipt = Pick<CheckoutHandoff, 'order_id' | 'transaction_id' | 'checkout_url' | 'checkout_status'>;
type Review = { handoff: CheckoutHandoff; listing: ListingDetail | null; result: InspectionResult; orders?: PurchaseLookupResult };
type State =
  | { kind: 'loading' }
  | { kind: 'review'; review: Review }
  | { kind: 'receipt'; receipt: Receipt; check: InspectionResult['check']; refusal?: CheckoutRefusal }
  | { kind: 'failure'; cause: unknown }
  | { kind: 'check' };

const reviewMessage = 'Check the status of this same checkout before continuing.';
const reconciliationMessage = 'This checkout needs reconciliation. Keep this link and contact support to resolve its status.';
const openPurchaseMessage = 'The purchase outcome is unresolved and the link still shows open. Check the status of this same checkout again before continuing.';
const bindingChangedMessage = 'The purchase binding changed.';
const bindingMessage = `${bindingChangedMessage} Check this checkout for a matching order and transaction.`;
const closedMessage = 'This checkout link is no longer available.';
const sellerSetupDetail = 'Seller is completing setup; this listing is not available for purchase yet.';
const sellerReadinessRefusal: CheckoutRefusal = {
  code: 'seller_completing_setup',
  message: 'This listing is temporarily unavailable because the seller is not ready to accept purchases. Check again later.',
};
const heldSellerReasons = ['seller_receivable_open', 'HELD_PAYOUTS_ADMISSION_DISABLED', 'HELD_AGREEMENT_REQUIRED', 'HELD_SELLER_SETUP_REQUIRED'];
const connectSellerReasons = ['seller_receivable_open', 'SELLER_PAYOUT_READINESS_UNKNOWN', 'SELLER_PAYOUT_NOT_READY'];
const connectPaymentRails = ['card', 'wallet', 'escrow', 'x402', 'aim'];
const correctableCodes = new Set([
  'TERMS_ACCEPTANCE_REQUIRED', 'LICENSE_ACCEPTANCE_STALE', 'LICENSE_RIDER_ACCEPTANCE_STALE',
  'LICENSE_ACCEPTANCE_INVALID', 'LICENSE_AUTHORITY_REQUIRED', 'BUYER_LEGAL_IDENTITY_REQUIRED', 'LEGAL_IDENTITY_CONFLICT',
]);
const handoffRefusalMessages: Record<string, string> = {
  HANDOFF_UNAVAILABLE: closedMessage,
  HANDOFF_TERMS_CHANGED: 'The checkout terms changed. Review the current listing.',
  CHECKOUT_FACTS_CHANGED: 'The checkout details changed. Review the current listing.',
  LISTING_VERSION_UNAVAILABLE: 'This listing version is no longer available. Review the current listing.',
  PRICE_INVALID: 'The listing price is invalid. Checkout is blocked.',
  CURRENCY_UNSUPPORTED: 'The listing currency is unsupported. Checkout is blocked.',
  WORKSPACE_DELIVERY_UNREADY: 'Workspace delivery is not ready. Checkout is blocked.',
  DELIVERY_READINESS_UNKNOWN: 'Delivery readiness could not be verified. Checkout is blocked.',
  SYNTHETIC_PURCHASE_REQUIRES_E2E_GUARD: 'Checkout is blocked for this test listing.',
};

export default function CheckoutHandoffReview() {
  const { token } = useParams<{ token: string }>();
  const { user, token: accessToken, hydrated, isLoading } = useAuthStore();
  const generation = useSessionGeneration(accessToken);
  if (!checkoutDomainEnabled() || !validHandoffToken(token)) {
    return <main className="mx-auto max-w-xl space-y-6 px-6 py-12"><h1>Checkout link unavailable</h1><p>Return to the listing to review checkout.</p></main>;
  }
  if (!hydrated || isLoading) return <p role="status">Loading checkout…</p>;
  if (!user || !accessToken) return <SignIn token={token} />;
  return <ActiveReview key={JSON.stringify([user.id, generation, token])} buyerId={user.id} token={token}
    accessToken={accessToken} sessionGeneration={generation} />;
}

function SignIn({ token }: { token: string }) {
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12"><h1>Review checkout</h1>
    <Link href={`/login?redirect=${encodeURIComponent(`/checkout/h/${token}`)}`} prefetch={false}>Sign in to review checkout</Link></main>;
}

function ActiveReview({ buyerId, token, accessToken, sessionGeneration }: {
  buyerId: string; token: string; accessToken: string; sessionGeneration: number;
}) {
  const ownerRef = useRef<ReviewOwner | null>(null);
  const purchaseSource = useRef<Review | null>(null);
  const freshSource = useRef<Review | null>(null);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [, refresh] = useState(0);
  const [formRefusal, setFormRefusal] = useState<CheckoutRefusal | null>(null);
  const [checkingOrders, setCheckingOrders] = useState(false);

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

  function presentReview(review: Review) {
    freshSource.current = review.orders?.kind === 'absent' ? review : null;
    setState({ kind: 'review', review });
  }

  function reviewIsCurrent(owner: ReviewOwner, source: Review) {
    return isCurrent(owner) && source.result.check('retry') === 'none';
  }

  async function lookupOrders(owner: ReviewOwner, source: Review) {
    const lookup = createScopedPurchaseLookup('handoff');
    lookup.setScope({ buyerId, listingId: source.handoff.listing_id, sessionGeneration });
    await lookup.check(() => reviewIsCurrent(owner, source)
      && Date.parse(source.handoff.expires_at) > Date.now() && !hasSavedClaim(source.handoff));
    return lookup.getResult();
  }

  async function inspect(owner: ReviewOwner, explicit = false, checkExpiry = true) {
    if (!isCurrent(owner)) return;
    freshSource.current = null;
    setCheckingOrders(false);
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
      if (checkoutErrorCode(cause) === 'HANDOFF_PURCHASE_BINDING_CHANGED') operation.markBindingRefused();
      else if (cause instanceof Error && cause.message === 'INVALID_RESPONSE') operation.markUnresolved();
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
    if (!isCurrent(owner)) return;
    const source = { handoff, listing, result: operation.result };
    if (listing && reviewIsCurrent(owner, source)) {
      if (Date.parse(handoff.expires_at) <= Date.now()) return inspect(owner, false, false);
      if (!hasSavedClaim(handoff)) {
        presentReview({ ...source, orders: { kind: 'pending' } });
        const orders = await lookupOrders(owner, source);
        if (!isCurrent(owner)) return;
        if (!reviewIsCurrent(owner, source)) {
          refresh(value => value + 1);
          return;
        }
        if (Date.parse(handoff.expires_at) <= Date.now()) return inspect(owner, false, false);
        if (explicit && orders.kind === 'absent' && !hasSavedClaim(handoff)
          && listing.id === handoff.listing_id && listing.purchasable === true && listing.purchase_hold_reason === null) {
          setFormRefusal(previous => previous === sellerReadinessRefusal ? null : previous);
        }
        presentReview({ ...source, orders });
        return;
      }
    }
    presentReview(source);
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
    if (open) {
      if (freshSource.current !== source || !listing?.purchasable || listing.purchase_hold_reason || hasSavedClaim(handoff)) return;
      freshSource.current = null;
      setCheckingOrders(true);
      // BuyButton calls submit after the terms gate. Check again before recording a purchase claim.
      const orders = await lookupOrders(owner, source);
      if (!isCurrent(owner)) return;
      setCheckingOrders(false);
      if (!reviewIsCurrent(owner, source)) return;
      if (Date.parse(handoff.expires_at) <= Date.now()) return inspect(owner, false, false);
      if (hasSavedClaim(handoff)) {
        setState({ kind: 'check' });
        return;
      }
      if (orders.kind !== 'absent') {
        presentReview({ ...source, orders });
        return;
      }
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
      const code = checkoutErrorCode(cause);
      const sellerResponse = code === sellerSetupDetail || isSellerEligibilityCode(code);
      const sellerRefused = open && sellerResponse && cause instanceof AxiosError
        && isPreReservationSellerRefusal(cause, handoff.listing_id);
      const outcome = sellerResponse ? (sellerRefused ? 'rejected' : 'retry') : checkoutOutcome(cause);
      const refusal = sellerResponse ? (sellerRefused ? sellerReadinessRefusal : undefined)
        : cause instanceof AxiosError ? handoffRefusal(cause, listing) : undefined;
      const detail = (cause as { response?: { data?: { detail?: Receipt } } })?.response?.data?.detail;
      if (outcome === 'terminal' && detail?.order_id && detail.transaction_id) {
        const receipt = { ...detail, checkout_url: null };
        if (operation.observe(receipt)) clearCheckoutReplay(key);
        if (isCurrent(owner)) setState({ kind: 'receipt', receipt, check: operation.check, refusal });
      } else if (outcome === 'terminal' || outcome === 'operator' || code === 'HANDOFF_PURCHASE_BINDING_CHANGED' || code === 'CHECKOUT_REQUEST_CHANGED') {
        operation.markUnresolved();
        if (isCurrent(owner)) setState({ kind: 'failure', cause });
      } else if (open && outcome === 'rejected') {
        const restored = operation.rejectOpenPurchase();
        if (restored) clearCheckoutReplay(key);
        if (isCurrent(owner)) {
          if (restored) {
            setFormRefusal(refusal ?? { code: code ?? '', message: 'The server declined this purchase.' });
            presentReview({ ...source, result: restored });
          } else {
            setState({ kind: 'failure', cause });
          }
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
  const bindingRefused = ownerStatus === 'binding-recheck';
  const definitiveRefusal = formRefusal && !correctableCodes.has(formRefusal.code) ? formRefusal : null;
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
    const refusal = cause instanceof AxiosError
      && (ownerStatus === 'recheck' || !isSellerEligibilityCode(checkoutErrorCode(cause)))
      && (checkoutOutcome(cause) !== 'retry' || checkoutErrorCode(cause) === 'HANDOFF_PURCHASE_BINDING_CHANGED')
      ? handoffRefusal(cause) : reconcile || bindingRefused ? null : definitiveRefusal;
    if (status === 401) return <SignIn token={token} />;
    const guidance = reconcile ? reconciliationMessage : bindingRefused ? bindingMessage : reviewMessage;
    content = <><h1>{status === 404 || status === 403 ? 'Checkout link unavailable' : 'Checkout status unavailable'}</h1>
      <p role="alert">{bindingRefused ? guidance : refusal?.message || guidance}</p>
      {refusal && reconcile && <p>{guidance}</p>}
      {refusal?.webPath && <RefusalLink refusal={refusal} />}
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
    } else if (!keepingForm && isClosed(handoff)) {
      content = <><h1>Checkout link expired or replaced</h1><p>{closedHandoffMessage(handoff)}</p>
        {definitiveRefusal && <RefusalLink refusal={definitiveRefusal} />}</>;
    } else if (listing && (keepingForm || (result.check('retry') === 'none' && !hasSavedClaim(handoff)))) {
      const orders = review.orders;
      const license = isListingLicenseDetails(listing.license) ? listing.license : undefined;
      const listingHold = listing.purchase_hold_reason;
      const refusal = definitiveRefusal ?? (listingHold === sellerReadinessRefusal.code || isSellerEligibilityCode(listingHold)
        ? sellerReadinessRefusal : null);
      if (listing.id === handoff.listing_id && orders?.kind === 'protected') {
        const { order } = orders;
        const label = hasDeliveredOrderNavigation(order.status) && !order.access_expired ? 'Access Data' : 'View purchase';
        const guardOrder = (event: MouseEvent<HTMLAnchorElement>) => {
          if (guard(result.check)('review') === 'blocked') {
            event.preventDefault();
            showStatusCheck();
          }
        };
        content = <><h1>You already have an order for this listing</h1>
          {refusal && <p role="alert">{refusal.message}</p>}
          <Link href={`/dashboard/orders/${encodeURIComponent(order.id)}`} prefetch={false} draggable={false}
            onClick={guardOrder} onAuxClick={guardOrder} onContextMenu={guardOrder}>{label}</Link></>;
      } else if (refusal) {
        content = <><h1>Checkout declined</h1><p role="alert">{refusal.message}</p>
          <RefusalLink refusal={refusal} />{statusButton}</>;
      } else if (orders?.kind === 'pending') {
        content = <p role="status">Checking for an existing purchase…</p>;
      } else if (orders?.kind !== 'absent') {
        content = <><h1>Could not verify existing purchases</h1>
          <p role="alert">Check checkout status again before accepting this purchase.</p>{statusButton}</>;
      } else if (!license || listing.id !== handoff.listing_id || license.sha256 !== handoff.license_sha256
        || license.covenant_sha256 !== handoff.covenant_sha256 || license.rider_sha256 !== handoff.rider_sha256
        || Math.round(listing.pricing.price * 100) !== handoff.price_cents) {
        content = <><h1>The terms changed</h1><Link href={`/listings/${encodeURIComponent(listing.slug)}`} prefetch={false}>Review the current listing</Link></>;
      } else {
        content = <><h1 className="text-2xl font-semibold">Review checkout for {listing.title}</h1>
          <p>{handoff.currency} {(handoff.price_cents / 100).toFixed(2)}</p>
          <p>Review the licence and confirm your authority before continuing to payment.</p>
          {checkingOrders && <p role="status">Checking for an existing purchase…</p>}
          {formRefusal && <div role="alert"><p>{formRefusal.message}</p>
            {formRefusal.reconciliationUrl && <Link href={formRefusal.reconciliationUrl}>Reconcile legal identity</Link>}
            <RefusalLink refusal={formRefusal} />
          </div>}
          <BuyButton listingId={listing.id} slug={listing.slug} price={listing.pricing.price}
            pricingType={listing.pricing.pricing_type} versionId={handoff.version_id} licenseDetails={license}
            checkoutContext={{ handoffToken: token }} handoffPurchase={{
              canSubmit: () => {
                if (!isCurrent(ownerRef.current) || freshSource.current !== review || formRefusal?.blocked) return false;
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
    const checking = state.kind === 'loading' && ownerStatus !== 'recheck' && ownerStatus !== 'purchase-recheck' && !bindingRefused && !reconcile;
    const closed = review && isClosed(review.handoff);
    const open = !closed && review?.handoff.status === 'open' && (ownerStatus === 'purchase-recheck' || hasSavedClaim(review.handoff));
    content = checking ? <p role="status">Loading checkout…</p> : <><h1>{closed ? 'Checkout link expired or replaced' : 'Check checkout status'}</h1>
      {closed && <p>{closedHandoffMessage(review.handoff)}</p>}
      <p role="alert">{reconcile ? reconciliationMessage : bindingRefused ? bindingMessage : open ? openPurchaseMessage : reviewMessage}</p>
      {!reconcile && statusButton}</>;
  }
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12">{content}</main>;
}

function isClosed(handoff: CheckoutHandoff) {
  return handoff.status === 'expired' || handoff.status === 'superseded'
    || (handoff.status === 'open' && Date.parse(handoff.expires_at) <= Date.now());
}

function closedHandoffMessage(handoff: CheckoutHandoff) {
  return handoff.status === 'superseded' ? 'This checkout link was replaced.' : 'This checkout link expired.';
}

function isSellerEligibilityCode(code: unknown): code is string {
  return typeof code === 'string' && (heldSellerReasons.includes(code) || connectSellerReasons.includes(code));
}

function isPreReservationSellerRefusal(error: AxiosError, listingId: string): boolean {
  const { status, data } = error.response ?? {};
  if (!data || typeof data !== 'object' || !('detail' in data) || Object.keys(data).length !== 1) return false;
  const { detail } = data;
  if (status === 422) return detail === sellerSetupDetail;
  if (status !== 409 || !detail || typeof detail !== 'object' || Array.isArray(detail)) return false;
  const facts = detail as Record<string, unknown>;
  if (!isSellerEligibilityCode(facts.code)) return false;

  // Preflight's listing refusal and the full eligibility result both precede reservation.
  // Admission after reservation can return some of the same codes in a code-only response.
  const fields = Object.keys(facts).length;
  if (fields === 3 && facts.web_path === `/listings/${listingId}`
    && facts.message === 'This listing cannot be checked out. Review it on ai.market.') return true;
  if (fields !== 6 || facts.purchasable !== false || (facts.payout_method !== 'held' && facts.payout_method !== 'connect')) return false;
  const held = facts.payout_method === 'held';
  const rails = held ? ['card'] : connectPaymentRails;
  const allowedReasons = held ? heldSellerReasons : connectSellerReasons;
  const { allowed_payment_rails: paymentRails, reasons } = facts;
  return facts.held_agreement_required === held && Array.isArray(paymentRails)
    && paymentRails.length === rails.length && rails.every((rail, index) => paymentRails[index] === rail)
    && Array.isArray(reasons) && reasons[0] === facts.code
    && reasons.every((reason, index) => allowedReasons.indexOf(reason)
      > (index === 0 ? -1 : allowedReasons.indexOf(reasons[index - 1])))
    && (held || !(reasons.includes('SELLER_PAYOUT_READINESS_UNKNOWN') && reasons.includes('SELLER_PAYOUT_NOT_READY')));
}

function handoffRefusal(error: AxiosError, listing?: ListingDetail | null): CheckoutRefusal {
  const code = checkoutErrorCode(error);
  if (code === 'HANDOFF_PURCHASE_BINDING_CHANGED') return { code, message: bindingChangedMessage };
  const refusal = parseCheckoutRefusal(error, true, window.location.pathname);
  if (code && Object.hasOwn(handoffRefusalMessages, code)) {
    return {
      code,
      message: handoffRefusalMessages[code],
      webPath: refusal.webPath ?? (listing ? `/listings/${encodeURIComponent(listing.slug)}` : undefined),
    };
  }
  return refusal;
}

function RefusalLink({ refusal }: { refusal: CheckoutRefusal }) {
  if (!refusal.webPath) return null;
  const label = refusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : refusal.linkLabel ?? 'Review listing';
  return <Link href={refusal.webPath} prefetch={false}>{label}</Link>;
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
