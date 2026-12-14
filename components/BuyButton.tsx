'use client';
import { customerRefusal, customerActionError } from '@/lib/customerMessages';
import { ACTION_AUTH_REFRESH, isLegacyActionAuthError } from '@/lib/action-auth-error';

import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { createCheckout, type DomainCheckoutOptions } from '@/api/checkout';
import {
  checkoutBlock, checkoutDestination, checkoutDomainEnabled, checkoutErrorCode, checkoutOutcome, checkoutWebPath,
  directCheckoutRefusalCode, directCheckoutRefusalMessages,
  paymentUrl,
} from '@/lib/checkout-domain';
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
import { ListingReviewNotice, useListingReturnGuard } from '@/components/listings/ListingReturnOwner';
import {
  checkoutReplayKey, readCheckoutReplay, saveCheckoutReplay, clearCheckoutReplay,
  type CheckoutReplay,
  beginDirectCheckoutClaim, completeDirectCheckoutClaim, readDirectCheckoutRefusal, clearDirectCheckoutRefusal,
  retireDirectCheckoutReplay, subscribeToDirectCheckoutRefusals, type DirectCheckoutGuidanceCode,
  hasDirectCheckoutOperatorHold, holdDirectCheckoutForOperator, subscribeToDirectCheckoutOperatorHolds,
} from '@/lib/checkout-replay';
import { useListingOwnership } from '@/hooks/useListingOwnership';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { createScopedPurchaseLookup } from '@/lib/scoped-purchase-lookup';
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
  recoveryOnly?: boolean;
}

type PurchaseLookup = ReturnType<typeof createScopedPurchaseLookup>;
type PurchaseResult = ReturnType<PurchaseLookup['getResult']>;

interface DirectCheckoutGuidance {
  listingKey: string;
  code: DirectCheckoutGuidanceCode;
  purchasesRechecked?: boolean;
}

const activeOrderMessage = 'You already have an order for this listing. View it in My Purchases.';
const legacyActiveOrderPattern = /^You already have an active order for this listing \(#([A-Za-z0-9-]+)\)$/;
const operatorRefusal: CheckoutRefusal = {
  code: 'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED', blocked: true,
  message: 'This purchase requires operator reconciliation. Keep this checkout for recovery.',
};

function isRejectedActiveOrder(error: unknown, domainEnabled: boolean): boolean {
  if (checkoutErrorCode(error) === 'ACTIVE_ORDER' && checkoutOutcome(error) === 'rejected') return true;
  if (domainEnabled || !(error instanceof AxiosError) || error.response?.status !== 400) return false;
  const detail = error.response.data?.detail;
  return typeof detail === 'string' && legacyActiveOrderPattern.test(detail);
}

function lookupAllowsReview(result?: PurchaseResult) {
  return result?.kind === 'absent' || result?.kind === 'created';
}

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
  recoveryOnly = false,
}: BuyButtonProps) {
  const termsVersion = useServedTermsVersion();
  const listingReturnGuard = useListingReturnGuard();
  const isReturnRequired = listingReturnGuard?.isReturnRequired;
  const requireReturn = listingReturnGuard?.requireReturn;
  const { user, token, isAuthenticated, hydrated, isLoading } = useAuthStore();
  const { isOwner, checkingOwnership } = useListingOwnership(listingId, isAuthenticated ? user?.id : undefined, sellerId, isAuthenticated, !hydrated || isLoading);
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [purchasedOrder, setPurchasedOrder] = useState<BuyerOrder | null>(null);
  const [checkingHandoffPurchase, setCheckingHandoffPurchase] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [businessLegalName, setBusinessLegalName] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);
  const [licenseVerified, setLicenseVerified] = useState(false);
  const [checkoutRefusal, setCheckoutRefusal] = useState<CheckoutRefusal | null>(null);
  const [listingRefusal, setDirectRefusal] = useState<DirectCheckoutGuidance | null>(null);
  const domainEnabled = checkoutDomainEnabled();
  const buyerId = user?.id || '';
  const handoffToken = checkoutContext?.handoffToken;
  const directBuyer = !handoffToken;
  const directConsentBuyer = directBuyer && isAuthenticated ? buyerId : '';
  const sessionGeneration = useSessionGeneration(token);
  const scopeBuyerId = directBuyer && isAuthenticated && !isOwner && !checkingOwnership ? buyerId : '';
  const purchaseScope = useMemo(() => scopeBuyerId ? { buyerId: scopeBuyerId, listingId, sessionGeneration } : null,
    [scopeBuyerId, listingId, sessionGeneration]);
  const lookup = useMemo(() => purchaseScope ? createScopedPurchaseLookup() : null, [purchaseScope]);
  const [scopedResult, setScopedResult] = useState<{ lookup: PurchaseLookup; result: PurchaseResult } | null>(null);
  const purchaseResult = scopedResult?.lookup === lookup ? scopedResult.result : undefined;
  const requestIdentity = checkoutReplayKey(buyerId, listingId, versionId, handoffToken);
  // The earlier order can still affect checkout when the listing selects a newer version.
  const listingRefusalKey = checkoutReplayKey(buyerId, listingId);
  const needsListingReturn = !!scopeBuyerId && !!isReturnRequired?.(buyerId, listingId);
  const directRefusal = lookup && listingRefusal?.listingKey === listingRefusalKey ? listingRefusal : null;
  const refusalCode = needsListingReturn ? 'CHECKOUT_REVIEW_REQUIRED' : directRefusal?.code;
  const missingReviewLicence = refusalCode === 'CHECKOUT_REVIEW_REQUIRED' && !licenseDetails;
  const reviewReady = !needsListingReturn && lookupAllowsReview(purchaseResult)
    && !missingReviewLicence && (refusalCode === 'CHECKOUT_REVIEW_REQUIRED' || directRefusal?.purchasesRechecked);
  const checkingPurchase = directBuyer ? purchaseResult?.kind === 'pending' : checkingHandoffPurchase;
  const termsParty = JSON.stringify(getTermsPartyContext(user));
  // Only committed context changes retire work; object/token refresh and field edits do not.
  const visitContext = JSON.stringify([requestIdentity, isAuthenticated, isOwner, domainEnabled, termsParty]);
  const checkoutVisit = useRef<{ context: string; consentRevision: number } | null>(null);
  const activeLookup = useRef<PurchaseLookup | null>(null);
  const purchaseCheck = useRef<symbol | null>(null);
  const acceptedRequest = useRef<{ identity: string; acceptance: LicenseAcceptanceFields; options: DomainCheckoutOptions } | null>(null);
  const [processingIdentity, setProcessingIdentity] = useState<string | null>(null);
  const isOperatorHeld = () => domainEnabled && directBuyer && isAuthenticated && hasDirectCheckoutOperatorHold(
    requestIdentity, acceptedRequest.current?.identity === requestIdentity ? acceptedRequest.current.options.checkoutRequestId : undefined,
  );
  const operatorHeld = useSyncExternalStore(subscribeToDirectCheckoutOperatorHolds, isOperatorHeld, () => false);
  const inflightRef = useRef<symbol | null>(null);
  const reviewFacts = refusalCode ? JSON.stringify([
    requestIdentity, price, pricingType, termsVersion, disabledReason, recoveryOnly, licenseDetails?.sha256,
    licenseDetails?.covenant_sha256, licenseDetails?.rider_sha256,
  ]) : undefined;
  // Invalidate pending direct confirmation on an eligibility change without retiring submitted work.
  const termsActionContext = directBuyer
    ? JSON.stringify([visitContext, disabledReason, recoveryOnly, checkingOwnership, reviewFacts, refusalCode, refusalCode && reviewReady])
    : visitContext;
  const { ensureTermsAccepted, TermsGatePrompt, checkingTerms } = useTermsGate('buyer', {
    actionContextKey: termsActionContext,
  });

  useLayoutEffect(() => {
    // A fresh object on every setup prevents StrictMode cleanup/setup from reviving work.
    const visit = { context: visitContext, consentRevision: 0 };
    checkoutVisit.current = visit;
    inflightRef.current = null;
    setLoading(false);
    setCheckoutRefusal(null);
    return () => { checkoutVisit.current = null; };
  }, [visitContext]);
  const handleVerificationChange = useCallback((verified: boolean) => setLicenseVerified(verified), []);
  const resetDirectConsent = useCallback(() => {
    if (checkoutVisit.current) checkoutVisit.current.consentRevision += 1;
    setTypedName('');
    setSignerTitle('');
    setBusinessLegalName('');
    setJurisdiction('');
    setAuthorityConfirmed(false);
    setLicenseVerified(false);
  }, []);

  useLayoutEffect(() => {
    if (directBuyer) resetDirectConsent();
  }, [directBuyer, directConsentBuyer, resetDirectConsent]);

  const checkPurchase = useCallback(async (current: PurchaseLookup) => {
    if (activeLookup.current !== current || current.getResult().kind === 'pending') return;
    const check = Symbol();
    purchaseCheck.current = check;
    const completion = current.check();
    setScopedResult({ lookup: current, result: current.getResult() });
    await completion;
    if (activeLookup.current !== current || purchaseCheck.current !== check) return;
    const result = current.getResult();
    if (result.kind === 'protected' && readDirectCheckoutRefusal(listingRefusalKey)) {
      clearDirectCheckoutRefusal(listingRefusalKey);
      setDirectRefusal(null);
    }
    setScopedResult({ lookup: current, result });
  }, [listingRefusalKey]);

  useLayoutEffect(() => {
    if (!lookup || !purchaseScope) return;
    activeLookup.current = lookup;
    lookup.setScope(purchaseScope);
    const code = readDirectCheckoutRefusal(listingRefusalKey);
    setDirectRefusal(code ? { listingKey: listingRefusalKey, code } : null);
    void checkPurchase(lookup);
    return () => {
      activeLookup.current = null;
      purchaseCheck.current = null;
      lookup.setScope(null);
    };
  }, [lookup, purchaseScope, listingRefusalKey, checkPurchase]);

  useLayoutEffect(() => {
    if (directRefusal) resetDirectConsent();
  }, [directRefusal, reviewFacts, resetDirectConsent]);

  useLayoutEffect(() => {
    if (!lookup || !purchaseScope) return;
    return subscribeToDirectCheckoutRefusals(({ replayKey, listingKey, requestId }, guidance) => {
      if (listingKey !== listingRefusalKey) return;
      const request = acceptedRequest.current;
      const matchesReplay = !!requestId && request?.identity === replayKey && request.options.checkoutRequestId === requestId;
      if (matchesReplay) {
        acceptedRequest.current = null;
        if (replayKey === requestIdentity) {
          inflightRef.current = null;
          setLoading(false);
        }
        setProcessingIdentity(null);
        setCheckoutRefusal(null);
      }

      if (guidance) {
        purchaseCheck.current = null;
        lookup.setScope(null);
        lookup.setScope(purchaseScope);
        setScopedResult({ lookup, result: lookup.getResult() });
        resetDirectConsent();
        setDirectRefusal({ listingKey, code: guidance });
        if (guidance === 'CHECKOUT_REVIEW_REQUIRED' && !isReturnRequired?.(buyerId, listingId)) {
          void checkPurchase(lookup);
        }
      } else if (matchesReplay && replayKey === requestIdentity) {
        resetDirectConsent();
      }
    });
  }, [lookup, purchaseScope, listingRefusalKey, requestIdentity, resetDirectConsent, isReturnRequired, buyerId, listingId, checkPurchase]);

  useEffect(() => {
    setAuthorityConfirmed(false);
    setLicenseVerified(false);
    setCheckoutRefusal(previous => domainEnabled && previous?.blocked ? previous : null);
  }, [domainEnabled, licenseDetails?.sha256, licenseDetails?.covenant_sha256, licenseDetails?.rider_sha256]);

  useEffect(() => {
    // Session renewal must not discard an in-memory claim when storage is unavailable.
    if (domainEnabled && acceptedRequest.current?.identity === requestIdentity) {
      setProcessingIdentity(requestIdentity);
      return;
    }
    acceptedRequest.current = null;
    setProcessingIdentity(null);
    setCheckoutRefusal(null);
    if (!domainEnabled || !isAuthenticated || !user?.id) return;
    const replay = readCheckoutReplay(requestIdentity, !!checkoutContext?.handoffToken);
    if (replay) {
      acceptedRequest.current = { identity: requestIdentity, acceptance: replay.acceptance,
        options: checkoutContext?.handoffToken ? { handoffToken: checkoutContext.handoffToken } : { checkoutRequestId: replay.checkoutRequestId! } };
      setProcessingIdentity(requestIdentity);
    }
  }, [domainEnabled, isAuthenticated, user?.id, requestIdentity, checkoutContext?.handoffToken]);

  // The handoff keeps its existing purchase and recovery behavior.
  useEffect(() => {
    if (directBuyer || !isAuthenticated || !user || isOwner || checkingOwnership) return;
    let cancelled = false;
    setCheckingHandoffPurchase(true);
    getMyOrders()
      .then(orders => {
        if (cancelled) return;
        const match = orders.find(order => order.listing_id === listingId && isExistingPurchaseStatus(order.status));
        if (match) setPurchasedOrder(match);
      })
      .catch(() => { /* Keep handoff recovery available. */ })
      .finally(() => { if (!cancelled) setCheckingHandoffPurchase(false); });
    return () => { cancelled = true; };
  }, [directBuyer, isAuthenticated, user, isOwner, checkingOwnership, listingId]);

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

  const recheckPurchase = () => {
    if (!lookup || isReturnRequired?.(buyerId, listingId) || activeLookup.current !== lookup || lookup.getResult().kind === 'pending') return;
    if (directRefusal && refusalCode !== 'CHECKOUT_REVIEW_REQUIRED') setDirectRefusal({ ...directRefusal, purchasesRechecked: true });
    void checkPurchase(lookup);
  };

  const startCheckout = async () => {
    const visit = checkoutVisit.current;
    const isCurrent = () => visit !== null && checkoutVisit.current === visit;
    if (!isCurrent() || visit?.context !== visitContext) return;
    const request = acceptedRequest.current;
    const hasAcceptedRequest = request?.identity === requestIdentity;
    if (isOperatorHeld() || (hasAcceptedRequest && checkoutRefusal?.blocked)) return;
    if (recoveryOnly && !hasAcceptedRequest) return;
    if (disabledReason && !(domainEnabled && hasAcceptedRequest)) return;
    if (directBuyer && !hasAcceptedRequest) {
      const result = activeLookup.current?.getResult();
      if (isReturnRequired?.(buyerId, listingId) || !acceptanceComplete
        || (refusalCode ? !reviewReady || !lookupAllowsReview(result) : result?.kind !== 'absent')) return;
    }
    if (inflightRef.current) return;
    const inflight = Symbol();
    const isCurrentAttempt = () => isCurrent() && inflightRef.current === inflight;
    setLoading(true);
    inflightRef.current = inflight;
    let submittedClaim: ReturnType<typeof beginDirectCheckoutClaim> | undefined;
    let submittedReplay: CheckoutReplay | undefined;
    const submittedClaimIsHeld = () => submittedClaim?.requestId
      && hasDirectCheckoutOperatorHold(submittedClaim.replayKey, submittedClaim.requestId);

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
        if (acceptedRequest.current?.identity !== requestIdentity) {
          if (!acceptance) { toast('Review the current licence before purchasing.', 'error'); return; }
          acceptedRequest.current = { identity: requestIdentity, acceptance: { ...acceptance },
            options: checkoutContext && !refusalCode ? { ...checkoutContext } : { checkoutRequestId: crypto.randomUUID() } };
        }
        const request = acceptedRequest.current;
        // Write before POST: a lost response or reload must reuse the accepted claim.
        submittedReplay = { acceptance: request.acceptance,
          ...(request.options.checkoutRequestId ? { checkoutRequestId: request.options.checkoutRequestId } : {}) };
        saveCheckoutReplay(requestIdentity, submittedReplay);
        onCheckoutStarted?.();
        if (!isCurrentAttempt()) return;
        if (directBuyer && request.options.checkoutRequestId) {
          submittedClaim = beginDirectCheckoutClaim(listingRefusalKey, requestIdentity, request.options.checkoutRequestId);
        }
        const result = await createCheckout(listingId, versionId, request.acceptance, request.options);
        if (!isCurrentAttempt()) return;
        if (submittedClaimIsHeld()) { setProcessingIdentity(requestIdentity); return; }
        const destination = checkoutDestination(result);
        if (!destination) { setProcessingIdentity(requestIdentity); toast('Invalid checkout URL received. Retry to check the same purchase.', 'error'); return; }
        clearCheckoutReplay(requestIdentity, submittedClaim?.requestId);
        if (submittedClaim) completeDirectCheckoutClaim(submittedClaim);
        acceptedRequest.current = null;
        window.location.href = destination;
        return;
      }
      if (directBuyer) submittedClaim = beginDirectCheckoutClaim(listingRefusalKey, requestIdentity);
      const { checkout_url } = await createCheckout(listingId, versionId, acceptance);

      if (!isCurrentAttempt()) return;

      // Validate Stripe URL before redirect (AG-G2-M4)
      if (!paymentUrl(checkout_url)) {
        toast('Invalid checkout URL received. Please try again.', 'error');
        return;
      }

      if (submittedClaim) completeDirectCheckoutClaim(submittedClaim);
      window.location.href = checkout_url;
    } catch (err) {
      const currentAttempt = isCurrentAttempt();
      const outcome = domainEnabled ? checkoutOutcome(err) : null;
      if (outcome === 'operator' && submittedClaim && submittedReplay) {
        // The response can arrive after this purchase child has been replaced.
        holdDirectCheckoutForOperator(submittedClaim.replayKey, submittedReplay);
      }
      if (submittedClaimIsHeld()) {
        if (currentAttempt) setProcessingIdentity(requestIdentity);
        return;
      }
      const directCode = directBuyer && !isLegacyActionAuthError(err) ? directCheckoutRefusalCode(err) : undefined;
      if (directCode && submittedClaim) {
        retireDirectCheckoutReplay(submittedClaim, directCode, directCode === 'CHECKOUT_REVIEW_REQUIRED'
          ? () => requireReturn?.(buyerId, listingId) : undefined);
        return;
      }
      if (refusalCode && submittedClaim && isRejectedActiveOrder(err, domainEnabled)) {
        retireDirectCheckoutReplay(submittedClaim, 'ACTIVE_ORDER');
        return;
      }
      if (!currentAttempt) return;
      if (outcome === 'retry' || outcome === 'auth' || outcome === 'operator') setProcessingIdentity(requestIdentity);
      if (outcome === 'retry') { setCheckoutRefusal(null); return; }
      if (err instanceof AxiosError) {
        const refusal = parseCheckoutRefusal(err, domainEnabled, window.location.pathname);
        setCheckoutRefusal(refusal);
        if (outcome === 'terminal' || outcome === 'rejected') {
          clearCheckoutReplay(requestIdentity, submittedClaim?.requestId);
          acceptedRequest.current = null;
          if (!refusal.blocked) setProcessingIdentity(null);
        }
        if (!directBuyer || outcome !== 'operator') toast(refusal.message, 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrentAttempt()) {
        setLoading(false);
        inflightRef.current = null;
      }
    }
  };

  const handleBuy = async () => {
    const visit = checkoutVisit.current;
    if (!visit || visit.context !== visitContext) return;
    const revision = visit.consentRevision;
    setCheckoutRefusal(null);
    await ensureTermsAccepted(() => {
      if (checkoutVisit.current === visit && visit.consentRevision === revision) return startCheckout();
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

  const canRecover = operatorHeld || (domainEnabled && processingIdentity === requestIdentity);
  const order = directBuyer
    ? (purchaseResult?.kind === 'protected' || (!refusalCode && purchaseResult?.kind === 'created') ? purchaseResult.order : null)
    : purchasedOrder;
  const canReviewAfterRefusal = !order && !recoveryOnly && !disabledReason && !missingReviewLicence && (!domainEnabled || !!licenseDetails);
  const purchaseCheckPending = purchaseResult?.kind === 'pending';
  const purchaseCheckUnavailable = purchaseResult?.kind === 'unavailable';
  const purchaseCheckFailed = 'We couldn’t check your purchases. Please try again.';
  const recheck = refusalCode && canReviewAfterRefusal && !canRecover && !needsListingReturn && !reviewReady && (
    <>
      {purchaseCheckUnavailable && <p className="mt-2">{purchaseCheckFailed}</p>}
      {purchaseCheckPending && <p role="status" className="mt-2">Checking purchases…</p>}
      <button type="button" disabled={purchaseCheckPending} className="mt-2 block font-medium underline disabled:opacity-50" onClick={recheckPurchase}>
        {refusalCode === 'CHECKOUT_REVIEW_REQUIRED' ? 'Check purchases again' : 'I checked My Purchases. Review the current terms'}
      </button>
    </>
  );
  const refusalNotice = refusalCode === 'CHECKOUT_REVIEW_REQUIRED' ? (
    <ListingReviewNotice slug={slug}>
      {!needsListingReturn && !order && disabledReason && <p className="mt-2">{disabledReason}</p>}
      {!needsListingReturn && !order && !disabledReason && missingReviewLicence && <p className="mt-2">The current licence is unavailable for review.</p>}
      {recheck}
    </ListingReviewNotice>
  ) : refusalCode && (
    <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      <p>{refusalCode === 'ACTIVE_ORDER' ? activeOrderMessage : directCheckoutRefusalMessages[refusalCode]}</p>
      <Link href="/dashboard/orders" className="mt-2 inline-block font-medium underline">My Purchases</Link>
      {recheck}
    </div>
  );

  if (canRecover) {
    const recoveryRefusal = operatorHeld ? operatorRefusal : checkoutRefusal;
    const recoveryNotice = recoveryRefusal && <>
      <p>{recoveryRefusal.message}</p>
      {recoveryRefusal.webPath && <Link href={recoveryRefusal.webPath} prefetch={recoveryRefusal.webPath.startsWith('/listings/') ? false : undefined}>
        {recoveryRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : recoveryRefusal.linkLabel ?? 'Review listing'}
      </Link>}
    </>;
    return <>
      {needsListingReturn ? <ListingReviewNotice slug={slug}>{recoveryNotice}</ListingReviewNotice>
        : recoveryRefusal?.code !== operatorRefusal.code && refusalNotice}
      <div className="space-y-4">
        {!recoveryRefusal?.blocked && <p role="status">Checkout is processing. Retry to check the same purchase.</p>}
        {!needsListingReturn && recoveryNotice && <div role="alert">{recoveryNotice}</div>}
        <button type="button" disabled={loading || !!recoveryRefusal?.blocked} onClick={startCheckout} className="rounded-lg bg-[#3F51B5] px-5 py-2.5 text-white disabled:opacity-50">
          {loading ? 'Checking checkout…' : 'Retry checkout'}
        </button>
      </div>
    </>;
  }

  // Existing-order navigation follows recovery of the current accepted claim.
  if (order) {
    return (
      <>
      {refusalNotice}
      {licenseDetails && <ListingLicenseDisclosure license={licenseDetails} />}
      <Link
        href={`/dashboard/orders/${directBuyer ? encodeURIComponent(order.id) : order.id}`}
        className="block w-full rounded-lg bg-green-600 px-4 py-2.5 text-sm font-medium text-white text-center hover:bg-green-700"
      >
        {hasDeliveredOrderNavigation(order.status) && !order.access_expired ? 'Access Data' : 'View purchase'}
      </Link>
      </>
    );
  }

  if (refusalCode && (!reviewReady || !canReviewAfterRefusal)) return <>{refusalNotice}</>;
  if (purchaseCheckUnavailable && !recoveryOnly && !disabledReason) return (
    <div role="alert">
      <p>{purchaseCheckFailed}</p>
      <button type="button" onClick={recheckPurchase}>Check purchases again</button>
    </div>
  );
  if (recoveryOnly) return null;

  if (licenseDetails) {
    return (
      <>
      {refusalNotice}
      <div className="space-y-5">
        <TermsGatePrompt />
        {usesCardProceedsTerms(termsVersion) && <p className="text-sm text-gray-600">{CARD_BUYER_TOTAL}</p>}
        <ListingLicenseDisclosure key={reviewFacts ?? directConsentBuyer} license={licenseDetails} compact onVerificationChange={handleVerificationChange} />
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
        {!licenseVerified && <p className="text-xs text-gray-600">You can continue to payment once the licence documents are verified.</p>}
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
          {checkingTerms ? 'Checking terms...' : refusalCode
            ? (loading ? 'Checking checkout…' : 'Accept and check checkout')
            : (loading ? 'Opening Stripe…' : 'Accept and continue to payment')}
        </button>
        {disabledReason && <p className="text-xs text-gray-500 text-center">{disabledReason}</p>}
      </div>
      </>
    );
  }

  return (
    <>
    {refusalNotice}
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
            {checkingTerms ? 'Checking terms...' : refusalCode ? 'Checking checkout…' : 'Opening Stripe…'}
          </>
        ) : (
          refusalCode ? 'Check checkout' : `Buy Now - ${formatPrice(price)}`
        )}
      </button>
      {disabledReason && (
        <p className="text-xs text-gray-500 mt-2 text-center">{disabledReason}</p>
      )}
      <p className="text-xs text-gray-500 mt-2 text-center">
        {pricingType === 'subscription' ? 'Subscription' : 'One-time purchase'}
      </p>
    </div>
    </>
  );
}

export interface CheckoutRefusal {
  code: string;
  message: string;
  reconciliationUrl?: string;
  webPath?: string;
  blocked?: boolean;
  linkLabel?: string;
}

/** No authoritative rejection: preserve the original claim and frozen acceptance. */
export function checkoutOutcomeUnknown(error: unknown): boolean {
  return checkoutOutcome(error) === 'retry';
}

const PURCHASE_REFUSALS = {
  activeOrder: (detail: string) => {
    const match = legacyActiveOrderPattern.exec(detail);
    return match ? `You already have an order for this listing (#${match[1]}). View it in My Purchases.` : undefined;
  },
  ACTIVE_ORDER: activeOrderMessage,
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

export function parseCheckoutRefusal(error: AxiosError, domainEnabled = checkoutDomainEnabled(), currentPath?: string): CheckoutRefusal {
  const data = error.response?.data as { detail?: unknown } | undefined;
  const detail = data?.detail;
  if (isLegacyActionAuthError(error)) return { code: checkoutErrorCode(error) || 'REAUTH_REQUIRED', message: ACTION_AUTH_REFRESH };
  if (domainEnabled) {
    const outcome = checkoutOutcome(error);
    if (outcome === 'auth') return { code: checkoutErrorCode(error) || 'FIRST_PARTY_SESSION_REQUIRED',
      message: 'Please refresh the page and try again.' };
    if (outcome === 'operator') return operatorRefusal;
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
