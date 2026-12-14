'use client';

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { checkoutReplayKey, clearCheckoutReplay, handoffReplayEntries, saveCheckoutReplay } from '@/lib/checkout-replay';
import { handoffOperationTracker, matchesHandoffAcceptance, type HandoffAcceptance } from '@/lib/checkout-handoff-operation-tracker';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { useParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { createCheckout, getCheckoutHandoff, type CheckoutHandoff } from '@/api/checkout';
import { getListing } from '@/api/listings';
import BuyButton, { parseCheckoutRefusal, type CheckoutRefusal } from '@/components/BuyButton';
import { checkoutBlock, checkoutDestination, checkoutDomainEnabled, checkoutErrorCode, checkoutOutcome, checkoutWebPath, paymentUrl, validHandoffToken } from '@/lib/checkout-domain';
import { isListingLicenseDetails } from '@/lib/listingLicense';
import type { LicenseAcceptanceFields, ListingDetail } from '@/types';
import { AxiosError } from 'axios';

type Claim = ReturnType<typeof handoffOperationTracker.openReview>;
type Inspection = NonNullable<ReturnType<Claim['beginInspection']>>;
type Review = { handoff: CheckoutHandoff; listing: ListingDetail | null; inspection: Inspection };
type Visit = {
  identity: string;
  claim: Claim;
  check: () => void;
  purchase: (review: Review, acceptance?: LicenseAcceptanceFields) => Promise<void>;
};

const closedStatuses = ['finalised', 'failed', 'payment_conflict', 'refunded'];
const terminalCodes = [
  'CHECKOUT_TERMINAL', 'CHECKOUT_REVIEW_REQUIRED', 'CHECKOUT_FAILED', 'CHECKOUT_PAYMENT_CONFLICT',
  'CHECKOUT_REFUNDED', 'CHECKOUT_REQUEST_CHANGED', 'HANDOFF_UNAVAILABLE', 'HANDOFF_TERMS_CHANGED',
  'CHECKOUT_FACTS_CHANGED', 'CHECKOUT_PURCHASE_BINDING_CHANGED', 'CHECKOUT_PROVIDER_BINDING_CONFLICT',
];
const gateMessages: Record<string, string> = {
  BUYER_APPROVAL_REQUIRED: 'The seller must approve your access before you can purchase.',
  HELD_AGREEMENT_REQUIRED: 'Accept the buyer agreement before purchasing.',
  HELD_AGREEMENT_STALE: 'The buyer agreement changed. Review the current listing before continuing.',
};

function errorStatus(error: unknown) {
  return (error as { response?: { status?: number } })?.response?.status;
}

function classifyRefusal(error: unknown) {
  const code = checkoutErrorCode(error) ?? '';
  const status = errorStatus(error);
  if (status === 404 || terminalCodes.includes(code)) return 'terminal';
  if (code === 'HANDOFF_PURCHASE_BINDING_CHANGED') return 'binding-changed';
  if (Object.hasOwn(gateMessages, code) || checkoutOutcome(error) === 'rejected') return 'correctable';
  return 'transient';
}

function handoffGuidance(error: unknown, path: string): CheckoutRefusal | null {
  const code = checkoutErrorCode(error) ?? '';
  const detail = (error as { response?: { data?: { detail?: { web_path?: unknown } } } })?.response?.data?.detail;
  const block = checkoutBlock(code, detail?.web_path);
  if (block) return block;
  if (Object.hasOwn(gateMessages, code)) return { code, message: gateMessages[code], webPath: checkoutWebPath(detail?.web_path) };
  if (classifyRefusal(error) === 'transient' && checkoutOutcome(error) === 'retry') return null;
  return error instanceof AxiosError ? parseCheckoutRefusal(error, true, path) : null;
}

export default function CheckoutHandoffReview() {
  const { token } = useParams<{ token: string }>();
  const { user, token: accessToken, hydrated, isLoading } = useAuthStore();
  const enabled = checkoutDomainEnabled();
  const valid = validHandoffToken(token);
  const buyerId = user?.id;
  const sessionGeneration = useSessionGeneration(accessToken);
  const identity = JSON.stringify([buyerId, sessionGeneration, token]);
  const path = `/checkout/h/${token}`;
  const visit = useRef<Visit | null>(null);
  const [current, setCurrent] = useState<Visit | null>(null);
  const [review, setReview] = useState<{ visit: Visit; data: Review } | null>(null);
  const [failure, setFailure] = useState<{ visit: Visit; status?: number; guidance: CheckoutRefusal | null } | null>(null);
  const [, refresh] = useState(0);

  useLayoutEffect(() => {
    if (!enabled || !valid || !hydrated || isLoading || !accessToken || !buyerId) return;
    const claim = handoffOperationTracker.openReview(buyerId, token, () => refresh(value => value + 1));
    const active = () => visit.current === view;
    const clearReplay = () => {
      for (const entry of handoffReplayEntries(buyerId, token)) clearCheckoutReplay(entry.key);
    };
    const view: Visit = {
      identity,
      claim,
      async check() {
        if (!active()) return;
        const inspection = claim.beginInspection();
        if (!inspection) return;
        const entries = handoffReplayEntries(buyerId, token);
        const saved = entries[0];
        let handoff: CheckoutHandoff;
        try {
          handoff = await getCheckoutHandoff(token);
        } catch (error) {
          const refusal = classifyRefusal(error);
          inspection.finish({ refusal }, saved);
          if (claim.getRefusal() === 'terminal') clearReplay();
          if (active()) setFailure({ visit: view, status: errorStatus(error), guidance: handoffGuidance(error, path) });
          return;
        }

        let listing = null;
        if (handoff.status === 'open' && Date.parse(handoff.expires_at) > Date.now()) {
          try {
            listing = await getListing(encodeURIComponent(handoff.listing_id));
          } catch { /* The checkout receipt still constrains future status checks. */ }
        }
        const retained = claim.getAcceptance();
        const result = inspection.finish(entries.length > 1 ? { refusal: 'transient' } : { facts: handoff },
          saved, handoff.checkout_url === null);
        if ((handoff.status === 'consumed' && closedStatuses.includes(handoff.checkout_status ?? '')
          && (result === 'checkout' || result === 'order'))
          || (result === 'checkout' && retained && !claim.getAcceptance())) clearReplay();
        if (active()) {
          setReview({ visit: view, data: { handoff, listing, inspection } });
          setFailure(previous => result === 'checkout' && handoff.status === 'open' && retained
            && previous?.visit === view ? previous : null);
        }
      },
      async purchase({ handoff, inspection }, acceptance) {
        if (!active() || inspection.result() !== 'checkout') return;
        const open = handoff.status === 'open';
        if (open && (!acceptance || Date.parse(handoff.expires_at) <= Date.now())) return;
        const frozen: HandoffAcceptance | undefined = open && acceptance
          ? { listingId: handoff.listing_id, versionId: handoff.version_id, acceptance }
          : claim.getAcceptance();
        if (!frozen || !matchesHandoffAcceptance(frozen, handoff)) return;
        const operation = claim.beginPurchase(inspection, frozen);
        if (!operation) return;
        setFailure(null);
        const key = checkoutReplayKey(buyerId, frozen.listingId, frozen.versionId, token);
        saveCheckoutReplay(key, { acceptance: frozen.acceptance });
        let result;
        let destination: string | null;
        try {
          result = await createCheckout(frozen.listingId, frozen.versionId, frozen.acceptance, { handoffToken: token });
          destination = result ? checkoutDestination(result) : null;
        } catch (error) {
          operation.finish({ refusal: classifyRefusal(error) });
          if (claim.getRefusal() === 'terminal') clearReplay();
          if (active()) setFailure({ visit: view, guidance: handoffGuidance(error, path) });
          return;
        }
        operation.finish({ facts: result ?? {} }, !!destination);
        if (active() && destination && operation.result() === 'checkout') {
          clearCheckoutReplay(key);
          window.location.href = destination;
        }
      },
    };
    visit.current = view;
    setCurrent(view);
    if (!claim.needsExplicitCheck()) view.check();
    return () => {
      visit.current = null;
      claim.release();
    };
  }, [enabled, valid, hydrated, isLoading, accessToken, buyerId, token, identity, path]);

  const view = current?.identity === identity ? current : null;
  const data = review?.visit === view ? review.data : null;
  const issue = failure?.visit === view ? failure : null;
  const expiry = data?.handoff.status === 'open' ? Date.parse(data.handoff.expires_at) : undefined;
  useEffect(() => {
    if (expiry === undefined || !view || expiry <= Date.now()) return;
    const deadline = expiry;
    const check = view.check;
    let timer: ReturnType<typeof setTimeout>;
    function checkAtExpiry() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) check();
      else timer = setTimeout(checkAtExpiry, Math.min(remaining, 2_147_483_647));
    }
    checkAtExpiry();
    return () => clearTimeout(timer);
  }, [expiry, view]);

  const access = data?.inspection.result();
  const busy = view?.claim.isBusy();
  const revision = view?.claim.revision();
  const guard = (event: MouseEvent<HTMLAnchorElement>) => {
    const result = data?.inspection.result();
    if (visit.current !== view || !result || result !== access) event.preventDefault();
  };
  const guardIdle = (event: MouseEvent<HTMLAnchorElement>) => {
    if (visit.current !== view || view?.claim.isBusy() || view?.claim.revision() !== revision) event.preventDefault();
  };
  const checkButton = <button type="button" onClick={view?.check}>Check checkout status</button>;
  const saved = view?.claim.getAcceptance();
  const refusal = view?.claim.getRefusal();
  const guidance = issue?.guidance;
  const reconciliationPath = checkoutWebPath(guidance?.reconciliationUrl);
  const guidancePanel = guidance && <p role="alert">{guidance.message}{' '}
    {reconciliationPath && <Link href={reconciliationPath} onClick={guardIdle} onAuxClick={guardIdle}>Reconcile legal identity</Link>}
    {guidance.webPath && <Link href={guidance.webPath} onClick={guardIdle} onAuxClick={guardIdle} prefetch={false}>
      {guidance.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : 'Review listing'}
    </Link>}
  </p>;
  let content;
  if (!enabled || !valid) content = <><h1>Checkout link unavailable</h1><p>Return to the listing to review checkout.</p></>;
  else if (!hydrated || isLoading) content = <p role="status">Loading checkout…</p>;
  else if (busy) content = <p role="status">Checking checkout status…</p>;
  else if (!buyerId || !accessToken || issue?.status === 401) content = <><h1>Review checkout</h1><Link href={`/login?redirect=${encodeURIComponent(path)}`} prefetch={false}>Sign in to review checkout</Link></>;
  else if (!view) content = <p role="status">Checking checkout status…</p>;
  else if (access === 'expired') content = <><h1>Checkout link expired or replaced</h1>
    {saved ? <><Link href="/dashboard/orders" onClick={guard} onAuxClick={guard}>Check your orders</Link>{checkButton}</>
      : <p>Return to the listing to start a new checkout.</p>}</>;
  else if (!data || !access || access === 'unresolved') {
    const unresolved = (saved && refusal !== 'terminal') || access === 'unresolved';
    content = <><h1>{unresolved && !guidance ? 'Checkout status needs checking' : 'Checkout link unavailable'}</h1>
      {guidancePanel || <p role="alert">{unresolved ? 'Your purchase may have started. Keep checking the same checkout.' : 'Could not check checkout status. Retry the status check.'}</p>}
      {unresolved && <Link href="/dashboard/orders" onClick={guardIdle} onAuxClick={guardIdle}>Check your orders</Link>}
      {checkButton}</>;
  } else {
    const { handoff, listing } = data;
    const canPurchase = () => visit.current === view && data.inspection.result() === 'checkout'
      && (handoff.status === 'consumed' || Date.parse(handoff.expires_at) > Date.now());
    const handoffPurchase = { canPurchase, purchase: (acceptance?: LicenseAcceptanceFields) => view.purchase(data, acceptance) };
    if (handoff.status === 'consumed') {
      const finalised = handoff.checkout_status === 'finalised';
      const processing = handoff.checkout_status === 'reserved' || handoff.checkout_status === 'provider_unknown';
      content = <><h1>Checkout {finalised ? 'started' : handoff.checkout_status === 'failed' ? 'failed' : handoff.checkout_status === 'refunded' ? 'refunded' : handoff.checkout_status === 'payment_conflict' ? 'needs review' : 'processing'}</h1>
        {processing && <><p role="status">Checkout is processing. Check its status before continuing.</p>{checkButton}</>}
        {processing && access === 'checkout' && saved && <BuyButton key={identity} listingId={handoff.listing_id}
          versionId={handoff.version_id} slug="" price={handoff.price_cents / 100} pricingType="one_time"
          checkoutContext={{ handoffToken: token }} handoffPurchase={handoffPurchase} recoveryOnly />}
        {handoff.checkout_status === 'payment_conflict' && <p role="alert">A payment is being reconciled. This cancelled order will not be fulfilled.</p>}
        {access === 'checkout' && finalised && paymentUrl(handoff.checkout_url) && <a href={handoff.checkout_url} onClick={guard} onAuxClick={guard} rel="noreferrer" referrerPolicy="no-referrer">Continue to payment</a>}
        {handoff.order_id && <Link href={`/dashboard/orders/${encodeURIComponent(handoff.order_id)}`} onClick={guard} onAuxClick={guard} prefetch={false}>View order</Link>}</>;
    } else if (expiry !== undefined && expiry <= Date.now()) {
      content = <><h1>Checkout link expired or replaced</h1>{checkButton}</>;
    } else if (!listing) {
      content = <><h1>Checkout link unavailable</h1><p role="alert">Could not load the listing to review checkout.</p>{checkButton}</>;
    } else {
      const license = isListingLicenseDetails(listing.license) ? listing.license : undefined;
      if (!license || listing.id !== handoff.listing_id || license.sha256 !== handoff.license_sha256
        || license.covenant_sha256 !== handoff.covenant_sha256 || license.rider_sha256 !== handoff.rider_sha256
        || Math.round(listing.pricing.price * 100) !== handoff.price_cents) {
        content = <><h1>The terms changed</h1><Link href={`/listings/${encodeURIComponent(listing.slug)}`} onClick={guard} onAuxClick={guard} prefetch={false}>Review the current listing</Link></>;
      } else content = <><h1 className="text-2xl font-semibold">Review checkout for {listing.title}</h1>
        <p>{handoff.currency} {(handoff.price_cents / 100).toFixed(2)}</p>
        <p>Review the licence and confirm your authority before continuing to payment.</p>
        {guidancePanel}
        <BuyButton key={identity} listingId={listing.id} slug={listing.slug} price={listing.pricing.price}
          pricingType={listing.pricing.pricing_type} versionId={handoff.version_id} licenseDetails={license}
          checkoutContext={{ handoffToken: token }} handoffPurchase={handoffPurchase}
          disabledReason={listing.purchase_hold_reason || (!listing.purchasable ? 'This listing is currently unavailable for purchase.' : undefined)} /></>;
    }
  }
  return <main className="mx-auto max-w-xl space-y-6 px-6 py-12">{content}</main>;
}
