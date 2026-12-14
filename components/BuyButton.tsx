'use client';
import { customerRefusal, customerActionError } from '@/lib/customerMessages';
import { ACTION_AUTH_REFRESH, isLegacyActionAuthError } from '@/lib/action-auth-error';

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { createCheckout, type DomainCheckoutOptions } from '@/api/checkout';
import { checkoutBlock, checkoutDestination, checkoutDomainEnabled, checkoutErrorCode, checkoutOrderRefusalCode, checkoutOutcome, checkoutWebPath, isCheckoutOrderBlock, paymentUrl } from '@/lib/checkout-domain';
import { getMyOrders } from '@/api/orders';
import { formatPrice } from '@/lib/format';
import { validateRedirect } from '@/lib/redirect';
import { useTermsGate } from '@/components/legal/TermsGate';
import { getTermsPartyContext } from '@/components/legal/termsContext';
import { useServedTermsVersion } from '@/components/legal/VersionedTermsCopy';
import { CARD_BUYER_TOTAL } from '@/components/legal/terms12Copy';
import { usesCardProceedsTerms } from '@/lib/termsVersion';
import CountrySelect from '@/components/CountrySelect';
import type { BuyerOrder, LicenseAcceptanceFields, ListingLicenseDetails } from '@/types';
import { AxiosError } from 'axios';
import ListingLicenseDisclosure from '@/components/ListingLicenseDisclosure';
import { checkoutReplayKey, readCheckoutReplay, saveCheckoutReplay, clearCheckoutReplay, retireCheckoutAcceptance, subscribeToCheckoutRefusals, type CheckoutReplayBlock } from '@/lib/checkout-replay';
import { useListingOwnership } from '@/hooks/useListingOwnership';
import { hasDeliveredOrderNavigation, isExistingPurchaseStatus } from '@/lib/order-status';

interface BuyButtonProps {
  listingId: string;
  sellerId?: string;
  slug: string;
  price: number;
  pricingType: string;
  versionId?: string;
  versionLabel?: string;
  accessWindowDays?: number | null;
  license?: string | null;
  licenseDetails?: ListingLicenseDetails;
  dataFormat?: string | null;
  fulfillmentType?: string | null;
  downloadDescription?: string;
  disabledReason?: string;
  checkoutContext?: DomainCheckoutOptions;
  onCheckoutStarted?: () => void;
  onCheckoutOrderRefused?: (refusal: CheckoutRefusal) => void;
  recoveryOnly?: boolean;
}

type AcceptedCheckout = {
  identity: string;
  acceptance: LicenseAcceptanceFields;
  options: DomainCheckoutOptions;
  priorBlock?: CheckoutReplayBlock;
};

export default function BuyButton({
  listingId,
  sellerId,
  slug,
  price,
  pricingType,
  versionId,
  versionLabel,
  accessWindowDays,
  license,
  licenseDetails,
  dataFormat,
  fulfillmentType,
  downloadDescription,
  disabledReason,
  checkoutContext,
  onCheckoutStarted,
  onCheckoutOrderRefused,
  recoveryOnly = false,
}: BuyButtonProps) {
  const termsVersion = useServedTermsVersion();
  const { user, isAuthenticated, hydrated, isLoading } = useAuthStore();
  const { isOwner, checkingOwnership } = useListingOwnership(listingId, isAuthenticated ? user?.id : undefined, sellerId, isAuthenticated, !hydrated || isLoading);
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [purchase, setPurchase] = useState<{ buyerId: string; order: BuyerOrder } | null>(null);
  const purchasedOrder = purchase?.buyerId === user?.id && purchase?.order.listing_id === listingId ? purchase.order : null;
  const [checkingPurchase, setCheckingPurchase] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [businessLegalName, setBusinessLegalName] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);
  const [licenseVerified, setLicenseVerified] = useState(false);
  const [checkoutRefusal, setCheckoutRefusal] = useState<CheckoutRefusal | null>(null);
  const domainEnabled = checkoutDomainEnabled();
  const requestIdentity = checkoutReplayKey(user?.id || '', listingId, versionId, checkoutContext?.handoffToken);
  // Only committed context changes retire work; object/token refresh and field edits do not.
  const visitContext = JSON.stringify([requestIdentity, isAuthenticated, isOwner, domainEnabled, getTermsPartyContext(user)]);
  const checkoutVisit = useRef<{ context: string; orderRefused: boolean } | null>(null);
  const acceptedRequest = useRef<AcceptedCheckout | null>(null);
  const [processingIdentity, setProcessingIdentity] = useState<string | null>(null);
  const [blockedReplay, setBlockedReplay] = useState<{ identity: string; block: CheckoutReplayBlock } | null>(null);
  const [reviewingRefusal, setReviewingRefusal] = useState(false);
  const restoredBlock = domainEnabled && blockedReplay?.identity === requestIdentity ? blockedReplay.block : null;
  const restoredRefusal = restoredBlock && orderCheckoutRefusal(restoredBlock.blockedCode);
  const inflightRef = useRef<symbol | null>(null);
  const { ensureTermsAccepted, TermsGatePrompt, checkingTerms } = useTermsGate('buyer', { actionContextKey: visitContext });

  useLayoutEffect(() => {
    // A fresh object on every setup prevents StrictMode cleanup/setup from reviving work.
    const visit = { context: visitContext, orderRefused: false };
    checkoutVisit.current = visit;
    inflightRef.current = null;
    setLoading(false);
    setAuthorityConfirmed(false);
    setCheckoutRefusal(null);
    setReviewingRefusal(false);
    return () => { checkoutVisit.current = null; };
  }, [visitContext]);
  const handleVerificationChange = useCallback((verified: boolean) => setLicenseVerified(verified), []);

  useEffect(() => {
    setAuthorityConfirmed(false);
    setLicenseVerified(false);
    setCheckoutRefusal(previous => previous?.orderAction || (domainEnabled && previous?.blocked) ? previous : null);
  }, [domainEnabled, licenseDetails?.sha256, licenseDetails?.covenant_sha256, licenseDetails?.rider_sha256]);

  useLayoutEffect(() => {
    // Session renewal must not discard an in-memory claim when storage is unavailable.
    if (domainEnabled && acceptedRequest.current?.identity === requestIdentity) {
      setProcessingIdentity(requestIdentity);
      return;
    }
    acceptedRequest.current = null;
    setProcessingIdentity(null);
    setCheckoutRefusal(null);
    setBlockedReplay(null);
    if (!domainEnabled || !isAuthenticated || !user?.id) return;
    const replay = readCheckoutReplay(requestIdentity, !!checkoutContext?.handoffToken);
    const block = replay && ('blockedCode' in replay ? replay : replay.priorBlock);
    if (block) setBlockedReplay({ identity: requestIdentity, block });
    if (replay && 'acceptance' in replay) {
      acceptedRequest.current = { identity: requestIdentity, acceptance: replay.acceptance,
        options: checkoutContext?.handoffToken ? { handoffToken: checkoutContext.handoffToken } : { checkoutRequestId: replay.checkoutRequestId! },
        priorBlock: replay.priorBlock };
      setProcessingIdentity(requestIdentity);
    }
  }, [domainEnabled, isAuthenticated, user?.id, requestIdentity, checkoutContext?.handoffToken]);

  useLayoutEffect(() => {
    if (!domainEnabled || !isAuthenticated || isOwner) return;
    return subscribeToCheckoutRefusals((identity, checkoutRequestId, code) => {
      const request = acceptedRequest.current;
      if (identity !== requestIdentity || request?.identity !== identity || request.options.checkoutRequestId !== checkoutRequestId) return;
      acceptedRequest.current = null;
      inflightRef.current = null;
      if (checkoutVisit.current) checkoutVisit.current.orderRefused = true;
      setLoading(false);
      setProcessingIdentity(null);
      setAuthorityConfirmed(false);
      setReviewingRefusal(false);
      const block = isCheckoutOrderBlock(code) ? { blockedCode: code, checkoutRequestId } : request.priorBlock;
      setBlockedReplay(block ? { identity, block } : null);
      const refusal = code ? orderCheckoutRefusal(code) : null;
      setCheckoutRefusal(refusal);
      if (refusal) onCheckoutOrderRefused?.(refusal);
    });
  }, [domainEnabled, isAuthenticated, isOwner, requestIdentity, onCheckoutOrderRefused]);

  // Check if user already purchased this listing
  useEffect(() => {
    if (!isAuthenticated || !user || isOwner || checkingOwnership) return;

    let cancelled = false;
    setCheckingPurchase(true);

    getMyOrders()
      .then((orders) => {
        if (cancelled) return;
        const matches = orders.filter(o => o.listing_id === listingId && isExistingPurchaseStatus(o.status));
        const match = matches.find(o => o.status !== 'created') ?? matches[0];
        setPurchase(match ? { buyerId: user.id, order: match } : null);
      })
      .catch(() => {
        // Silently fail - not critical
      })
      .finally(() => {
        if (!cancelled) setCheckingPurchase(false);
      });

    return () => { cancelled = true; };
  }, [isAuthenticated, user, isOwner, checkingOwnership, listingId]);

  // Hide purchase and licence controls from the first render, including auth hydration.
  if (checkingOwnership) return null;

  // Unauthenticated: redirect to login
  if (!isAuthenticated) {
    if (disabledReason) {
      return <>{licenseDetails && <ListingLicenseDisclosure license={licenseDetails} />}<DisabledBuyButton price={price} reason={disabledReason} /></>;
    }

    return (
      <>
      {licenseDetails && <ListingLicenseDisclosure license={licenseDetails} />}
      <SignedOutPurchase
        slug={slug}
        price={price}
        pricingType={pricingType}
        versionLabel={versionLabel}
        accessWindowDays={accessWindowDays}
        license={license}
        dataFormat={dataFormat}
        fulfillmentType={fulfillmentType}
        downloadDescription={downloadDescription}
      />
      </>
    );
  }

  if (isOwner) {
    return (
      <div className="rounded-lg bg-[#E8EAF6] border border-[#C5CAE9] px-4 py-3">
        <div className="flex items-center gap-2">
          <svg className="h-5 w-5 text-[#3F51B5] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <p className="text-sm font-medium text-[#303F9F]">This is your listing</p>
        </div>
      </div>
    );
  }

  // The orders list can still show an eligible attempt as created. Checkout
  // admission checks the durable resolution when the buyer confirms new terms.
  const canReviewRefusal = !!restoredBlock && !!licenseDetails && !recoveryOnly && !checkoutContext?.handoffToken
    && !disabledReason && (!purchasedOrder || purchasedOrder.status === 'created');

  const startCheckout = async (retry = false) => {
    const visit = checkoutVisit.current;
    const isCurrent = () => visit !== null && checkoutVisit.current === visit;
    const existing = domainEnabled && acceptedRequest.current?.identity === requestIdentity ? acceptedRequest.current : null;
    if (!isCurrent() || visit?.context !== visitContext || visit.orderRefused || inflightRef.current) return;
    if ((retry || recoveryOnly || disabledReason) && !existing) return;
    if (restoredBlock && !existing && !(canReviewRefusal && reviewingRefusal && acceptanceComplete && !checkingPurchase)) return;

    const inflight = Symbol();
    setLoading(true);
    inflightRef.current = inflight;
    let submitted: AcceptedCheckout | null = null;

    try {
      const acceptance: LicenseAcceptanceFields | undefined = licenseDetails ? {
        accept_license_sha256: licenseDetails.sha256,
        accept_covenant_sha256: licenseDetails.covenant_sha256,
        accept_rider_sha256: licenseDetails.rider_sha256,
        authority_confirmed: true,
        typed_name: typedName.trim(),
        signer_title: signerTitle.trim(),
        business_legal_name: businessLegalName.trim(),
        jurisdiction: jurisdiction.trim().toUpperCase(),
      } : undefined;
      if (domainEnabled) {
        const request = existing ?? (acceptance && { identity: requestIdentity, acceptance,
          options: !restoredBlock && checkoutContext ? { ...checkoutContext } : { checkoutRequestId: crypto.randomUUID() },
          priorBlock: restoredBlock ?? undefined });
        if (!request) { toast('Review the current licence before purchasing.', 'error'); return; }
        acceptedRequest.current = submitted = request;
        // Write before POST: a lost response or reload must reuse the accepted claim.
        saveCheckoutReplay(requestIdentity, { acceptance: request.acceptance,
          checkoutRequestId: request.options.checkoutRequestId, priorBlock: request.priorBlock });
        onCheckoutStarted?.();
        if (!isCurrent()) return;
        const result = await createCheckout(listingId, versionId, request.acceptance, request.options);
        if (!isCurrent() || acceptedRequest.current !== request) return;
        const destination = checkoutDestination(result);
        if (!destination) { setProcessingIdentity(requestIdentity); toast('Invalid checkout URL received. Retry to check the same purchase.', 'error'); return; }
        clearCheckoutReplay(requestIdentity);
        acceptedRequest.current = null;
        setBlockedReplay(null);
        if (request.priorBlock) setAuthorityConfirmed(false);
        window.location.href = destination;
        return;
      }
      const { checkout_url } = await createCheckout(listingId, versionId, acceptance);

      if (!isCurrent()) return;

      // Validate Stripe URL before redirect (AG-G2-M4)
      if (!paymentUrl(checkout_url)) {
        toast('Invalid checkout URL received. Please try again.', 'error');
        return;
      }

      window.location.href = checkout_url;
    } catch (err) {
      const orderCode = checkoutOrderRefusalCode(err);
      if (submitted && orderCode) {
        const shouldNotify = isCurrent() && acceptedRequest.current === submitted;
        retireCheckoutAcceptance(requestIdentity, submitted.options.checkoutRequestId, orderCode);
        if (shouldNotify) toast(orderCheckoutRefusal(orderCode).message, 'error');
        return;
      }
      const outcome = domainEnabled ? checkoutOutcome(err) : null;
      if (!isCurrent()) {
        if (submitted?.priorBlock && (outcome === 'terminal' || outcome === 'rejected')) {
          retireCheckoutAcceptance(requestIdentity, submitted.options.checkoutRequestId);
        }
        return;
      }
      if (submitted && acceptedRequest.current !== submitted) return;
      if (outcome === 'retry' || outcome === 'auth' || outcome === 'operator') setProcessingIdentity(requestIdentity);
      if (outcome === 'retry') { setCheckoutRefusal(null); return; }
      if (err instanceof AxiosError) {
        const refusal = parseCheckoutRefusal(err, domainEnabled, window.location.pathname);
        setCheckoutRefusal(refusal);
        if (refusal.orderAction) {
          visit.orderRefused = true;
          setAuthorityConfirmed(false);
        }
        if (outcome === 'terminal' || outcome === 'rejected') {
          if (submitted?.priorBlock) saveCheckoutReplay(requestIdentity, submitted.priorBlock);
          else clearCheckoutReplay(requestIdentity);
          acceptedRequest.current = null;
          if (!refusal.blocked || refusal.orderAction === 'review' || submitted?.priorBlock) setProcessingIdentity(null);
          if (submitted?.priorBlock) setAuthorityConfirmed(false);
        }
        toast(refusal.message, 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrent() && inflightRef.current === inflight) {
        setLoading(false);
        inflightRef.current = null;
      }
    }
  };

  const handleBuy = async () => {
    const visit = checkoutVisit.current;
    if (!visit || visit.context !== visitContext || visit.orderRefused || (restoredBlock && !(canReviewRefusal && reviewingRefusal))) return;
    setCheckoutRefusal(null);
    await ensureTermsAccepted(() => {
      if (checkoutVisit.current === visit) return startCheckout();
    }, licenseDetails ? {
      signerFullName: typedName,
      signerTitle,
      businessLegalName,
      jurisdiction,
    } : undefined);
  };

  const acceptanceComplete = !licenseDetails || (
    licenseVerified && typedName.trim() && signerTitle.trim() && businessLegalName.trim() &&
    /^[A-Za-z]{2}$/.test(jurisdiction.trim()) && authorityConfirmed
  );

  const orderRefusal = checkoutRefusal?.orderAction === 'review' ? checkoutRefusal : restoredRefusal ?? checkoutRefusal;
  const orderNotice = orderRefusal?.orderAction && (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      <p>{orderRefusal.message}</p>
      {orderRefusal.orderAction === 'review' ? (
        // A full navigation also refreshes the listing when its URL has not changed.
        <a href={`/listings/${encodeURIComponent(slug || listingId)}`} className="mt-2 inline-block font-medium underline">Review the current listing</a>
      ) : orderRefusal.webPath && (
        <Link href={orderRefusal.webPath} className="mt-2 inline-block font-medium underline">{orderRefusal.linkLabel}</Link>
      )}
      {canReviewRefusal && !reviewingRefusal && processingIdentity !== requestIdentity && orderRefusal.orderAction === 'purchases' && (
        <button type="button" disabled={checkingPurchase} className="mt-2 block font-medium underline disabled:opacity-50" onClick={() => {
          if (checkoutVisit.current) checkoutVisit.current.orderRefused = false;
          setAuthorityConfirmed(false);
          setLicenseVerified(false);
          setTypedName('');
          setSignerTitle('');
          setBusinessLegalName('');
          setJurisdiction('');
          setCheckoutRefusal(null);
          setReviewingRefusal(true);
        }}>I checked My Purchases. Review the current terms</button>
      )}
      {restoredBlock && checkoutContext?.handoffToken && slug && !recoveryOnly && (
        <a href={`/listings/${encodeURIComponent(slug)}`} className="mt-2 block font-medium underline">Review the current listing after checking My Purchases</a>
      )}
    </div>
  );
  const recoveringCheckout = domainEnabled && processingIdentity === requestIdentity;
  const reviewingCurrentTerms = canReviewRefusal && reviewingRefusal;
  const showPurchasedOrder = purchasedOrder && !(purchasedOrder.status === 'created' && (orderNotice || reviewingCurrentTerms));
  if (orderNotice && (orderRefusal?.orderAction === 'review' || (!recoveringCheckout && !reviewingCurrentTerms && !showPurchasedOrder))) return orderNotice;

  if (recoveringCheckout) return <div className="space-y-4">
    {orderNotice}
    {!checkoutRefusal?.blocked && <p role="status">Checkout is processing. Retry to check the same purchase.</p>}
    {checkoutRefusal && <div role="alert"><p>{checkoutRefusal.message}</p>{checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined}>{checkoutRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}</div>}
    <button type="button" disabled={loading || !!checkoutRefusal?.blocked} onClick={() => startCheckout(true)} className="rounded-lg bg-[#3F51B5] px-5 py-2.5 text-white disabled:opacity-50">
      {loading ? 'Checking checkout…' : 'Retry checkout'}
    </button>
  </div>;

  // Existing-order navigation follows recovery of the current accepted claim.
  if (showPurchasedOrder) {
    return (
      <>
      {orderNotice}
      {licenseDetails && <ListingLicenseDisclosure license={licenseDetails} />}
      <Link
        href={`/dashboard/orders/${purchasedOrder.id}`}
        className="block w-full rounded-lg bg-green-600 px-4 py-2.5 text-sm font-medium text-white text-center hover:bg-green-700"
      >
        {hasDeliveredOrderNavigation(purchasedOrder.status) && !purchasedOrder.access_expired ? 'Access Data' : 'View purchase'}
      </Link>
      </>
    );
  }

  if (recoveryOnly) return null;

  if (licenseDetails) {
    return (
      <div className="space-y-5">
        <TermsGatePrompt />
        {orderNotice}
        {usesCardProceedsTerms(termsVersion) && <p className="text-sm text-gray-600">{CARD_BUYER_TOTAL}</p>}
        <ListingLicenseDisclosure license={licenseDetails} compact onVerificationChange={handleVerificationChange} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium text-gray-900">Typed full name
            <input value={typedName} onChange={(event) => { setTypedName(event.target.value); setAuthorityConfirmed(false); }} maxLength={255} autoComplete="name" className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm font-medium text-gray-900">Signer title
            <input value={signerTitle} onChange={(event) => { setSignerTitle(event.target.value); setAuthorityConfirmed(false); }} maxLength={255} autoComplete="organization-title" className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm font-medium text-gray-900">Business legal name
            <input value={businessLegalName} onChange={(event) => { setBusinessLegalName(event.target.value); setAuthorityConfirmed(false); }} maxLength={255} autoComplete="organization" className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm font-medium text-gray-900">Country
            <CountrySelect value={jurisdiction} onChange={(code) => { setJurisdiction(code); setAuthorityConfirmed(false); }} autoComplete="country" className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
        </div>
        <label className="flex items-start gap-3 text-sm leading-6 text-gray-700">
          <input
            aria-label="Confirm licence authority"
            disabled={!licenseVerified}
            type="checkbox"
            checked={authorityConfirmed}
            onChange={(event) => setAuthorityConfirmed(event.target.checked)}
            className="mt-1 h-4 w-4 accent-indigo-700"
          />
          <span>I am authorised to accept for {businessLegalName.trim() || 'the named legal business'}.</span>
        </label>
        {!licenseVerified && <p className="text-xs text-gray-600">Acceptance unlocks after every displayed licence component is fetched and its bytes match the server hash.</p>}
        {checkoutRefusal && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <p>{checkoutRefusal.message}</p>
            {checkoutRefusal.reconciliationUrl && <Link href={checkoutRefusal.reconciliationUrl} className="mt-2 inline-block font-medium underline">Reconcile legal identity</Link>}
            {checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined} className="mt-2 inline-block font-medium underline">{checkoutRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}
          </div>
        )}
        <button
          onClick={handleBuy}
          disabled={loading || checkingPurchase || checkingTerms || !!disabledReason || !acceptanceComplete || (domainEnabled && !!checkoutRefusal?.blocked)}
          className="w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading || checkingTerms ? (checkingTerms ? 'Checking terms...' : reviewingCurrentTerms ? 'Checking checkout…' : 'Opening Stripe…')
            : reviewingCurrentTerms ? 'Accept and check checkout' : 'Accept and continue to payment'}
        </button>
        {disabledReason && <p className="text-xs text-gray-500 text-center">{disabledReason}</p>}
      </div>
    );
  }

  return (
    <div>
      <TermsGatePrompt />
      {usesCardProceedsTerms(termsVersion) && <p className="text-sm text-gray-600">{CARD_BUYER_TOTAL}</p>}
      {checkoutRefusal && <div role="alert"><p>{checkoutRefusal.message}</p>{checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined}>{checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}</div>}
      <button
        onClick={handleBuy}
        disabled={loading || checkingPurchase || checkingTerms || !!disabledReason || domainEnabled}
        className="w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
      >
        {loading || checkingTerms ? (
          <>
            <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            {checkingTerms ? 'Checking terms...' : 'Opening Stripe…'}
          </>
        ) : (
          `Buy Now - ${formatPrice(price)}`
        )}
      </button>
      {disabledReason && (
        <p className="text-xs text-gray-500 mt-2 text-center">{disabledReason}</p>
      )}
      <p className="text-xs text-gray-500 mt-2 text-center">
        {pricingType === 'subscription' ? 'Subscription' : 'One-time purchase'}
      </p>
    </div>
  );
}

export interface CheckoutRefusal {
  code: string;
  message: string;
  reconciliationUrl?: string;
  webPath?: string;
  blocked?: boolean;
  linkLabel?: string;
  orderAction?: 'review' | 'purchases';
}

/** No authoritative rejection: preserve the original claim and frozen acceptance. */
export function checkoutOutcomeUnknown(error: unknown): boolean {
  return checkoutOutcome(error) === 'retry';
}

const PURCHASE_REFUSALS = {
  activeOrder: (detail: string) => {
    const match = /^You already have an active order for this listing \(#([A-Za-z0-9-]+)\)$/.exec(detail);
    return match ? `You already have an order for this listing (#${match[1]}). View it in My Purchases.` : undefined;
  },
  ACTIVE_ORDER: 'You already have an order for this listing. View it in My Purchases.',
  'Cannot purchase your own listing': 'You cannot purchase your own listing.',
  OWN_LISTING: 'You cannot purchase your own listing.',
  listing_not_available: 'This listing is no longer for sale.',
  LISTING_UNAVAILABLE: 'This listing is no longer for sale.',
  'Listing not found': 'This listing is no longer for sale.',
};

function legalIdentityConflictMessage(sources: unknown): string {
  const values = Array.isArray(sources) ? sources : [];
  const typed = values.find(value => value?.source === 'typed');
  const billing = values.find(value => value?.source === 'billing_entity');
  const valid = (value: typeof typed) => value && typeof value.legal_name === 'string' && typeof value.jurisdiction === 'string';
  return valid(typed) && valid(billing)
    ? `The legal name you entered (${typed.legal_name}, ${typed.jurisdiction}) differs from your billing details (${billing.legal_name}, ${billing.jurisdiction}). Use the same name, or update your legal details.`
    : 'Your legal name or country differs between your account records. Use the same name, or update your legal details.';
}

export function orderCheckoutRefusal(code: NonNullable<ReturnType<typeof checkoutOrderRefusalCode>>): CheckoutRefusal {
  const messages = {
    STALE_ORDER_NEEDS_RECONCILIATION: 'An earlier order needs to be checked before checkout can continue. Check its status in My Purchases.',
    CHECKOUT_REVIEW_REQUIRED: 'Return to the current listing to review the latest terms and accept them again before continuing.',
    CHECKOUT_ALREADY_IN_PROGRESS: 'A checkout is already in progress for this listing. Check its status in My Purchases.',
  };
  return code === 'CHECKOUT_REVIEW_REQUIRED'
    ? { code, message: messages[code], blocked: true, orderAction: 'review' }
    : { code, message: messages[code], blocked: true, orderAction: 'purchases', webPath: '/dashboard/orders', linkLabel: 'My Purchases' };
}

export function parseCheckoutRefusal(error: AxiosError, domainEnabled = checkoutDomainEnabled(), currentPath?: string): CheckoutRefusal {
  const data = error.response?.data as { detail?: unknown } | undefined;
  const detail = data?.detail;
  if (isLegacyActionAuthError(error)) return { code: checkoutErrorCode(error) || 'REAUTH_REQUIRED', message: ACTION_AUTH_REFRESH };
  const orderCode = checkoutOrderRefusalCode(error);
  if (orderCode) return orderCheckoutRefusal(orderCode);
  if (domainEnabled) {
    const outcome = checkoutOutcome(error);
    if (outcome === 'auth') return { code: checkoutErrorCode(error) || 'FIRST_PARTY_SESSION_REQUIRED',
      message: 'Please refresh the page and try again.' };
    if (outcome === 'operator') return { code: 'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED', blocked: true,
      message: 'This purchase requires operator reconciliation. Keep this checkout for recovery.' };
    if (checkoutOutcomeUnknown(error)) return { code: 'CHECKOUT_OUTCOME_UNKNOWN', blocked: false, message: 'Checkout outcome is unknown. Retry to check the same purchase.' };
    const code = checkoutErrorCode(error) || 'CHECKOUT_FAILED';
    const value = detail && typeof detail === 'object' ? detail as Record<string, unknown> : {};
    if (code === 'TERMS_ACCEPTANCE_REQUIRED') {
      const redirect = validateRedirect(currentPath, '');
      return { code, blocked: true,
        message: 'Accept the current ai.market platform terms before purchasing.',
        webPath: `/legal/terms/accept?context=buyer${redirect ? `&redirect=${encodeURIComponent(redirect)}` : ''}`,
      };
    }
    const block = checkoutBlock(code, value.web_path);
    if (block) return { ...block, blocked: true };
    const messages: Record<string, string> = {
      CHECKOUT_FAILED: 'Checkout failed. Review its status before starting again.',
      CHECKOUT_PAYMENT_CONFLICT: 'A payment is being reconciled. This cancelled order will not be fulfilled.',
      CHECKOUT_REFUNDED: 'This checkout was refunded. This cancelled order will not be fulfilled.',
      CHECKOUT_TERMINAL: 'This checkout has ended. Review its order status.',
    };
    if (Object.hasOwn(messages, code)) return { code, blocked: true,
      message: messages[code],
      ...(checkoutWebPath(value.web_path) ? { webPath: checkoutWebPath(value.web_path) } : {}),
    };
  }
  const purchaseMessage = customerRefusal(error, PURCHASE_REFUSALS, '');
  if (purchaseMessage) {
    const unavailable = /no longer for sale/.test(purchaseMessage);
    const active = /already have an order/.test(purchaseMessage);
    return { code: checkoutErrorCode(error) || 'CHECKOUT_FAILED', message: purchaseMessage,
      ...(domainEnabled ? { blocked: true } : {}),
      ...(unavailable ? { webPath: '/find-data', linkLabel: 'Browse similar data' } : active ? { webPath: '/dashboard/orders', linkLabel: 'My Purchases' } : {}) };
  }
  if (typeof detail === 'string') return { code: 'CHECKOUT_FAILED', message: customerActionError('start your purchase') };
  const value = detail && typeof detail === 'object' ? detail as Record<string, unknown> : {};
  const code = typeof value.code === 'string' ? value.code : 'CHECKOUT_FAILED';
  const messages: Record<string, string> = {
    TERMS_ACCEPTANCE_REQUIRED: 'Accept the current ai.market platform terms before purchasing.',
    LICENSE_ACCEPTANCE_STALE: 'The licence or covenant changed. Review the current documents and accept again.',
    LICENSE_RIDER_ACCEPTANCE_STALE: 'The AI-Training Rider changed. Review the current rider and accept again.',
    LICENSE_ACCEPTANCE_INVALID: 'The licence acceptance details are invalid. Review every field and try again.',
    LICENSE_AUTHORITY_REQUIRED: 'Confirm that you are authorised to accept for the named legal business.',
    BUYER_LEGAL_IDENTITY_REQUIRED: 'A verified business legal name and jurisdiction are required before purchase.',
    SELLER_TERMS_ACCEPTANCE_PENDING: 'This listing cannot be purchased until the seller accepts the current terms. Choose another listing, or ask the seller when it will be ready.',
  };
  if (code === 'LEGAL_IDENTITY_CONFLICT') {
    return {
      code,
      message: legalIdentityConflictMessage(value.sources),
      reconciliationUrl: typeof value.reconciliation_url === 'string'
        ? value.reconciliation_url
        : '/settings/organization/legal-identity',
    };
  }
  return {
    code,
    message: messages[code] ?? (domainEnabled && checkoutWebPath(value.web_path)
      ? "Checkout is blocked for this listing. Review the listing for details."
      : customerActionError("start your purchase")),
    ...(domainEnabled && checkoutWebPath(value.web_path) ? { blocked: true, webPath: checkoutWebPath(value.web_path) } : {}),
  };
}

export function SignedOutPurchase({
  slug,
  price,
  pricingType,
  versionLabel,
  accessWindowDays,
  license,
  dataFormat,
  fulfillmentType,
  downloadDescription,
}: Pick<
  BuyButtonProps,
  | 'slug'
  | 'price'
  | 'pricingType'
  | 'versionLabel'
  | 'accessWindowDays'
  | 'license'
  | 'dataFormat'
  | 'fulfillmentType'
  | 'downloadDescription'
>) {
  const returnPath = `/listings/${encodeURIComponent(slug)}`;
  const encodedReturnPath = encodeURIComponent(returnPath);
  const purchaseType = pricingType === 'subscription'
    ? 'Subscription'
    : pricingType === 'both'
      ? 'One-time or subscription'
      : 'One-time purchase';
  const licenseLabel = license?.trim() || null;
  const dataFormatLabel = dataFormat?.trim().replace(/_/g, ' ').toUpperCase();
  const fulfillmentTypeLabel = formatPurchaseFact(fulfillmentType);
  const isFileDownload = fulfillmentTypeLabel === 'File download' || (!fulfillmentTypeLabel && !!downloadDescription);

  return (
    <div>
      <Link
        href={`/login?redirect=${returnPath}`}
        className="block w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white text-center hover:bg-[#3545a0]"
      >
        Buy Now - {formatPrice(price)}
      </Link>
      <div className="mt-3 rounded-lg bg-gray-50 px-3 py-3 text-xs text-gray-600">
        <p>
          Sign in or{' '}
          <Link
            href={`/register?redirect=${encodedReturnPath}`}
            className="font-medium text-[#3F51B5] underline underline-offset-2"
          >
            create an account
          </Link>{' '}
          to continue.
        </p>
        <p className="mt-2">
          After signing in, continue from the listing to review the checkout details and choose whether to confirm. Following the sign-in link does not charge you.
        </p>
        <dl className="mt-3 space-y-1 border-t border-gray-200 pt-3" aria-label="Purchase preview">
          <div className="flex justify-between gap-3">
            <dt>Listing price</dt>
            <dd className="font-medium text-gray-900">{formatPrice(price)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt>Purchase type</dt>
            <dd className="font-medium text-gray-900">{purchaseType}</dd>
          </div>
          {versionLabel && (
            <div className="flex justify-between gap-3">
              <dt>Selected version</dt>
              <dd className="font-medium text-gray-900">{versionLabel}</dd>
            </div>
          )}
          {accessWindowDays != null && (
            <div className="flex justify-between gap-3">
              <dt>Download window</dt>
              <dd className="font-medium text-gray-900">
                {accessWindowDays} day{accessWindowDays === 1 ? '' : 's'} after purchase
              </dd>
            </div>
          )}
          {licenseLabel && (
            <div className="flex justify-between gap-3">
              <dt>License</dt>
              <dd className="font-medium text-gray-900">{licenseLabel}</dd>
            </div>
          )}
          {dataFormatLabel && (
            <div className="flex justify-between gap-3">
              <dt>Data format (as described by the seller)</dt>
              <dd className="font-medium text-gray-900">{dataFormatLabel}</dd>
            </div>
          )}
          {(isFileDownload || fulfillmentTypeLabel) && (
            <div className="flex justify-between gap-3">
              <dt className={isFileDownload && !downloadDescription ? 'sr-only' : undefined}>
                {isFileDownload ? 'Download' : 'Fulfillment type'}
              </dt>
              <dd className="font-medium text-gray-900">
                {isFileDownload ? downloadDescription ?? 'Download link after purchase' : fulfillmentTypeLabel}
              </dd>
            </div>
          )}
        </dl>
      </div>
    </div>
  );
}

function formatPurchaseFact(value?: string | null): string | null {
  const normalized = value?.trim().replace(/_/g, ' ').replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1).toLowerCase();
}

function DisabledBuyButton({ price, reason }: { price: number; reason: string }) {
  return (
    <div>
      <button
        type="button"
        disabled
        className="w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white opacity-50"
      >
        Buy Now - {formatPrice(price)}
      </button>
      <p className="text-xs text-gray-500 mt-2 text-center">{reason}</p>
    </div>
  );
}
