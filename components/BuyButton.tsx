'use client';
import { customerRefusal, customerActionError } from '@/lib/customerMessages';
import { ACTION_AUTH_REFRESH, isLegacyActionAuthError } from '@/lib/action-auth-error';

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { createCheckout, type CheckoutHandoff, type DomainCheckoutOptions } from '@/api/checkout';
import { checkoutBlock, checkoutDestination, checkoutDomainEnabled, checkoutErrorCode, checkoutOutcome, checkoutWebPath, paymentUrl } from '@/lib/checkout-domain';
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
import {hasEvaluationOnlyBinding, isListingLicenseDetails} from '@/lib/listingLicense';
import {LICENSE_HASHES_EVALUATION_ONLY} from '@/lib/licenseStock';
import { checkoutReplayKey, readCheckoutReplay, saveCheckoutReplay, clearCheckoutReplay, replayMatchesHeldAgreement, type CheckoutReplay } from '@/lib/checkout-replay';
import { checkoutTextHash, heldAgreementRefusal, readHeldAgreement, type HeldAgreement } from '@/lib/checkout-held-agreement';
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
  // Null marks a structured binding that failed validation on the listing page.
  licenseDetails?: ListingLicenseDetails | null;
  dataFormat?: string | null;
  fulfillmentType?: string | null;
  downloadDescription?: string;
  disabledReason?: string;
  checkoutContext?: DomainCheckoutOptions;
  onCheckoutStarted?: () => void;
  recoveryOnly?: boolean;
  handoffReview?: { agreement: unknown; refresh: () => void; checking?: boolean; openInspection?: CheckoutHandoff };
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
  disabledReason: purchaseDisabledReason,
  checkoutContext,
  onCheckoutStarted,
  recoveryOnly = false,
  handoffReview,
}: BuyButtonProps) {
  const termsVersion = useServedTermsVersion();
  const { user, isAuthenticated, hydrated, isLoading } = useAuthStore();
  const { isOwner, checkingOwnership } = useListingOwnership(listingId, isAuthenticated ? user?.id : undefined, sellerId, isAuthenticated, !hydrated || isLoading);
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [purchasedOrder, setPurchasedOrder] = useState<BuyerOrder | null>(null);
  const [checkingPurchase, setCheckingPurchase] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [signerTitle, setSignerTitle] = useState('');
  const [businessLegalName, setBusinessLegalName] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);
  const invalidLicense = licenseDetails !== undefined && !isListingLicenseDetails(licenseDetails);
  const disabledReason = purchaseDisabledReason || (invalidLicense ? 'The current licence could not be verified.' : undefined);
  const evaluationOnly = !invalidLicense && hasEvaluationOnlyBinding(licenseDetails ?? undefined);
  const componentHashes = [licenseDetails?.sha256, licenseDetails?.covenant_sha256, licenseDetails?.rider_sha256];
  const licenceScope = JSON.stringify(evaluationOnly ? [listingId, versionId, licenseDetails?.code, licenseDetails?.version,
    licenseDetails?.variant, licenseDetails?.params, licenseDetails?.covenant_code, licenseDetails?.covenant_version,
    licenseDetails?.full_text_url, licenseDetails?.download_url, ...componentHashes] : componentHashes);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  const licenseVerified = verifiedScope === licenceScope;
  const [checkoutRefusal, setCheckoutRefusal] = useState<CheckoutRefusal | null>(null);
  const domainEnabled = checkoutDomainEnabled();
  const openInspection = handoffReview?.openInspection;
  const requestIdentity = checkoutReplayKey(user?.id || '', listingId, versionId, checkoutContext?.handoffToken);
  const inspectedAgreement = readHeldAgreement(handoffReview?.agreement);
  const inspectionKey = inspectedAgreement
    ? JSON.stringify([inspectedAgreement.version, inspectedAgreement.sha256, inspectedAgreement.checkbox])
    : handoffReview && handoffReview.agreement !== null ? 'invalid' : null;
  // Only committed context changes retire work; object/token refresh and field edits do not.
  const visitContext = JSON.stringify([requestIdentity, isAuthenticated, isOwner, domainEnabled, getTermsPartyContext(user), inspectionKey,
    recoveryOnly, invalidLicense, evaluationOnly ? licenceScope : null]);
  const checkoutVisit = useRef<{ context: string } | null>(null);
  const acceptedRequest = useRef<(CheckoutReplay & { identity: string; options: DomainCheckoutOptions }) | null>(null);
  const [processingIdentity, setProcessingIdentity] = useState<string | null>(null);
  const [heldRefusal, setHeldRefusal] = useState<{ agreement: HeldAgreement | null; outcomeUnknown?: true } | null>(null);
  const [heldConfirmed, setHeldConfirmed] = useState(false);
  const inflightRef = useRef<string | null>(null);
  const { ensureTermsAccepted, TermsGatePrompt, checkingTerms } = useTermsGate('buyer_checkout', { actionContextKey: visitContext });
  const agreement = heldRefusal ? heldRefusal.agreement : inspectedAgreement;
  const legacyOutcomeUnknown = heldRefusal?.outcomeUnknown === true;
  const heldUnavailable = !agreement && (!!heldRefusal || inspectionKey === 'invalid');
  const heldScope = JSON.stringify([visitContext, price, licenseDetails?.sha256, licenseDetails?.covenant_sha256, licenseDetails?.rider_sha256,
    agreement?.version, agreement?.sha256, agreement?.checkbox]);
  const reviewAction = agreement || handoffReview || evaluationOnly ? JSON.stringify([heldScope, heldConfirmed, authorityConfirmed, licenseVerified, disabledReason,
    typedName, signerTitle, businessLegalName, jurisdiction]) : null;
  const currentReviewAction = useRef<string | null>(null);

  useLayoutEffect(() => { setHeldConfirmed(false); }, [heldScope, typedName, signerTitle, businessLegalName, jurisdiction]);
  useLayoutEffect(() => { currentReviewAction.current = reviewAction; }, [reviewAction]);
  useLayoutEffect(() => { setVerifiedScope(null); }, [licenceScope, recoveryOnly]);

  useLayoutEffect(() => {
    // A fresh object on every setup prevents StrictMode cleanup/setup from reviving work.
    const visit = { context: visitContext };
    checkoutVisit.current = visit;
    inflightRef.current = null;
    setLoading(false);
    setCheckoutRefusal(null);
    setHeldRefusal(null);
    return () => { checkoutVisit.current = null; };
  }, [visitContext]);
  const handleVerificationChange = useCallback((verified: boolean) => setVerifiedScope(verified ? licenceScope : null), [licenceScope]);

  useEffect(() => {
    setAuthorityConfirmed(false);
    setCheckoutRefusal(previous => domainEnabled && previous?.blocked ? previous : null);
  }, [domainEnabled, licenceScope]);

  useEffect(() => {
    const handoffToken = checkoutContext?.handoffToken;
    // Keep an in-memory claim when storage is unavailable, including during a status check.
    const retained = domainEnabled && acceptedRequest.current?.identity === requestIdentity ? acceptedRequest.current : null;
    const replay = retained ?? (domainEnabled && isAuthenticated && user?.id ? readCheckoutReplay(requestIdentity, !!handoffToken) : null);
    if (replay && !replay.handoffClaimChanged && handoffToken && openInspection?.status === 'open' && !inflightRef.current
      && openInspection.listing_id === listingId && openInspection.version_id === versionId
      && Date.parse(openInspection.expires_at) > Date.now()) {
      const current = readHeldAgreement(openInspection.held_agreement);
      if ((current || openInspection.held_agreement === null) && (replay.heldReviewBlocked || (current
        ? !replayMatchesHeldAgreement(replay, current)
        : !!replay.acceptance.held_agreement_accepted))) {
        // The handoff still has no reservation. Fresh consent will use the same token and backend claim ID.
        clearCheckoutReplay(requestIdentity);
        acceptedRequest.current = null;
        setProcessingIdentity(null);
        setCheckoutRefusal(null);
        setHeldRefusal(null);
        setAuthorityConfirmed(false);
        setHeldConfirmed(false);
        return;
      }
    }
    acceptedRequest.current = retained ?? (replay ? { ...replay, identity: requestIdentity,
      options: handoffToken ? { handoffToken } : { checkoutRequestId: replay.checkoutRequestId! } } : null);
    setProcessingIdentity(replay ? requestIdentity : null);
    if (!retained) setCheckoutRefusal(null);
  }, [domainEnabled, isAuthenticated, user?.id, requestIdentity, checkoutContext?.handoffToken, openInspection, listingId, versionId]);

  // Check if user already purchased this listing
  useEffect(() => {
    if (!isAuthenticated || !user || isOwner || checkingOwnership) return;

    let cancelled = false;
    setCheckingPurchase(true);

    getMyOrders()
      .then((orders) => {
        if (cancelled) return;
        const match = orders.find(
          (o) => o.listing_id === listingId && isExistingPurchaseStatus(o.status)
        );
        if (match) setPurchasedOrder(match);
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
      return <>{licenseDetails && <ListingLicenseDisclosure key={licenceScope} license={licenseDetails} listingId={listingId} />}<DisabledBuyButton price={price} reason={disabledReason} /></>;
    }

    return (
      <>
      {licenseDetails && <ListingLicenseDisclosure key={licenceScope} license={licenseDetails} listingId={listingId} />}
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

  const replay = acceptedRequest.current?.identity === requestIdentity ? acceptedRequest.current : null;
  const evaluationOnlyReplay = replay?.acceptance.accept_license_sha256 === LICENSE_HASHES_EVALUATION_ONLY.standard_1_1 ||
    replay?.acceptance.accept_rider_sha256 === LICENSE_HASHES_EVALUATION_ONLY.rider_1_0;
  // Evaluation-only retries can resume without the current binding after server confirmation of a reservation.
  const replayLicenseBlocked = !!replay && !recoveryOnly && (invalidLicense || ((evaluationOnly || evaluationOnlyReplay) && (
    !!disabledReason || !evaluationOnly || !licenseVerified || replay.acceptance.accept_license_sha256 !== licenseDetails?.sha256 ||
    replay.acceptance.accept_covenant_sha256 !== licenseDetails?.covenant_sha256 ||
    replay.acceptance.accept_rider_sha256 !== licenseDetails?.rider_sha256
  )));
  const replayBlocked = !!replay && (replayLicenseBlocked || replay.heldReviewBlocked || replay.handoffClaimChanged || handoffReview?.checking || (handoffReview && (
    handoffReview.agreement !== null
      ? !inspectedAgreement || !replayMatchesHeldAgreement(replay, inspectedAgreement)
      // Consumed but not yet admitted attempts can have no frozen instrument.
      : !recoveryOnly && !!replay.acceptance.held_agreement_accepted
  )));
  const acceptanceComplete = !licenseDetails || (
    licenseVerified && typedName.trim() && signerTitle.trim() && businessLegalName.trim() &&
    /^[A-Za-z]{2}$/.test(jurisdiction.trim()) && authorityConfirmed
  );
  const heldBlocked = legacyOutcomeUnknown || heldUnavailable || (!!agreement && (!licenseDetails || !heldConfirmed));
  const refreshHeldReview = () => handoffReview ? handoffReview.refresh() : window.location.reload();

  const startCheckout = async () => {
    const visit = checkoutVisit.current;
    const isCurrent = () => visit !== null && checkoutVisit.current === visit;
    if (!isCurrent() || visit?.context !== visitContext) return;
    if (domainEnabled && replay) {
      if (replayBlocked) return;
    } else if (recoveryOnly || disabledReason || !acceptanceComplete || heldBlocked ||
      (reviewAction !== null && reviewAction !== currentReviewAction.current)) return;
    // Dedupe guard: ignore if same listing checkout is in-flight
    const inflightKey = `${listingId}:${versionId ?? 'latest'}`;
    if (inflightRef.current === inflightKey) return;

    setLoading(true);
    inflightRef.current = inflightKey;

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
        ...(agreement && heldConfirmed ? {
          held_agreement_version: agreement.version,
          held_agreement_sha256: agreement.sha256,
          held_agreement_accepted: true,
        } : {}),
      } : undefined;
      if (domainEnabled) {
        if (acceptedRequest.current?.identity !== requestIdentity) {
          if (!acceptance) { toast('Review the current licence before purchasing.', 'error'); return; }
          acceptedRequest.current = { identity: requestIdentity, acceptance: { ...acceptance },
            ...(agreement ? { heldCheckboxSha256: checkoutTextHash(agreement.checkbox) } : {}),
            options: checkoutContext ? { ...checkoutContext } : { checkoutRequestId: crypto.randomUUID() } };
        }
        const request = acceptedRequest.current;
        // Write before POST: a lost response or reload must reuse the accepted claim.
        saveCheckoutReplay(requestIdentity, { acceptance: request.acceptance,
          ...(request.heldCheckboxSha256 ? { heldCheckboxSha256: request.heldCheckboxSha256 } : {}),
          ...(request.options.checkoutRequestId ? { checkoutRequestId: request.options.checkoutRequestId } : {}) });
        onCheckoutStarted?.();
        if (!isCurrent()) return;
        const result = await createCheckout(listingId, versionId, request.acceptance, request.options);
        if (!isCurrent()) return;
        const destination = checkoutDestination(result);
        if (!destination) { setProcessingIdentity(requestIdentity); toast('Invalid checkout URL received. Retry to check the same purchase.', 'error'); return; }
        clearCheckoutReplay(requestIdentity);
        acceptedRequest.current = null;
        window.location.href = destination;
        return;
      }
      const { checkout_url } = await createCheckout(listingId, versionId, acceptance);

      if (!isCurrent()) return;

      // Validate Stripe URL before redirect (AG-G2-M4)
      if (!paymentUrl(checkout_url)) {
        if (agreement) setHeldRefusal({ agreement, outcomeUnknown: true });
        else toast('Invalid checkout URL received. Please try again.', 'error');
        return;
      }

      window.location.href = checkout_url;
    } catch (err) {
      if (!isCurrent()) return;
      const heldError = heldAgreementRefusal(err);
      const handoffClaimChanged = !!checkoutContext?.handoffToken && err instanceof AxiosError
        && err.response?.status === 409 && checkoutErrorCode(err) === 'CHECKOUT_REQUEST_CHANGED';
      if (heldError || handoffClaimChanged) {
        setHeldConfirmed(false);
        setCheckoutRefusal(null);
        setHeldRefusal(heldError);
        const request = acceptedRequest.current;
        if (heldError?.agreement) {
          // Structured, valid refusals precede reservation. Review again before creating a claim.
          clearCheckoutReplay(requestIdentity);
          acceptedRequest.current = null;
          setProcessingIdentity(null);
        } else if (domainEnabled && request?.identity === requestIdentity) {
          // Admission or concurrent consumption can leave a reservation. Require a status check.
          if (handoffClaimChanged) request.handoffClaimChanged = true;
          else request.heldReviewBlocked = true;
          saveCheckoutReplay(requestIdentity, {
            acceptance: request.acceptance,
            checkoutRequestId: request.options.checkoutRequestId,
            heldCheckboxSha256: request.heldCheckboxSha256,
            heldReviewBlocked: request.heldReviewBlocked,
            handoffClaimChanged: request.handoffClaimChanged,
          });
          setProcessingIdentity(requestIdentity);
        }
        return;
      }
      const outcome = domainEnabled ? checkoutOutcome(err) : null;
      if (!domainEnabled && agreement && checkoutOutcome(err) === 'retry') {
        setHeldRefusal({ agreement, outcomeUnknown: true });
        return;
      }
      if (outcome === 'retry' || outcome === 'auth' || outcome === 'operator') setProcessingIdentity(requestIdentity);
      if (outcome === 'retry') { setCheckoutRefusal(null); return; }
      if (err instanceof AxiosError) {
        const refusal = parseCheckoutRefusal(err, domainEnabled, window.location.pathname);
        setCheckoutRefusal(refusal);
        if (outcome === 'terminal' || outcome === 'rejected') {
          clearCheckoutReplay(requestIdentity);
          acceptedRequest.current = null;
          if (!refusal.blocked) setProcessingIdentity(null);
        }
        toast(refusal.message, 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrent()) {
        setLoading(false);
        inflightRef.current = null;
      }
    }
  };

  const handleBuy = async () => {
    const visit = checkoutVisit.current;
    if (!visit || visit.context !== visitContext || heldBlocked || !acceptanceComplete) return;
    setCheckoutRefusal(null);
    let handlingBuy = true;
    await ensureTermsAccepted(() => {
      // A later click in the platform terms modal is not a held checkout confirmation.
      if (checkoutVisit.current === visit && (!agreement || handlingBuy)) return startCheckout();
    }, licenseDetails ? {
      signerFullName: typedName,
      signerTitle,
      businessLegalName,
      jurisdiction,
    } : undefined);
    handlingBuy = false;
  };

  const heldNotice = legacyOutcomeUnknown
    ? <div role="alert" className="space-y-2 text-sm"><p>Checkout outcome is unknown. Check your purchases for its status.</p>
        <Link href="/dashboard/orders" className="underline">View purchases</Link></div>
    : heldUnavailable
    ? <div role="alert" className="space-y-2 text-sm"><p>The held seller buyer agreement could not be verified. Checkout is blocked.</p>
        <button type="button" className="underline" onClick={refreshHeldReview}>Refresh checkout review</button></div>
    : agreement && <div className="space-y-3 rounded-lg border border-gray-200 p-4 text-sm">
        <p className="whitespace-pre-wrap break-words">{agreement.text}</p>
        <label className="flex items-start gap-3">
          <input type="checkbox" checked={heldConfirmed} disabled={!licenseDetails || loading || checkingTerms}
            onChange={event => setHeldConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-indigo-700" />
          <span className="whitespace-pre-wrap break-words">{agreement.checkbox}</span>
        </label>
        {!licenseDetails && <div role="alert"><p>The current licence must be available before you can continue.</p>
              <button type="button" className="underline" onClick={refreshHeldReview}>Refresh checkout review</button></div>}
      </div>;

  if (domainEnabled && processingIdentity === requestIdentity) return <div className="space-y-4">
    {(evaluationOnly || invalidLicense) && licenseDetails && !recoveryOnly && <ListingLicenseDisclosure key={licenceScope}
      license={licenseDetails} listingId={listingId} compact onVerificationChange={handleVerificationChange} />}
    {replayBlocked
      ? <div role="alert"><p>Checkout recovery is blocked. Check the status of the original purchase.</p>
        {handoffReview
          ? !handoffReview.checking && <button type="button" className="underline" onClick={refreshHeldReview}>Refresh checkout review</button>
          : <Link href="/dashboard/orders" className="underline">View purchases</Link>}</div>
      : !checkoutRefusal?.blocked && <p role="status">Checkout is processing. Retry to check the same purchase.</p>}
    {checkoutRefusal && <div role="alert"><p>{checkoutRefusal.message}</p>{checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined}>{checkoutRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}</div>}
    <button type="button" disabled={loading || !!checkoutRefusal?.blocked || !!replayBlocked} onClick={startCheckout} className="rounded-lg bg-[#3F51B5] px-5 py-2.5 text-white disabled:opacity-50">
      {loading ? 'Checking checkout…' : 'Retry checkout'}
    </button>
  </div>;

  // Existing-order navigation follows recovery of the current accepted claim.
  if (purchasedOrder) {
    return (
      <>
      {licenseDetails && <ListingLicenseDisclosure key={licenceScope} license={licenseDetails} listingId={listingId} />}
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
        {usesCardProceedsTerms(termsVersion) && <p className="text-sm text-gray-600">{CARD_BUYER_TOTAL}</p>}
        <ListingLicenseDisclosure key={licenceScope} license={licenseDetails} listingId={listingId} compact onVerificationChange={handleVerificationChange} />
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
        {heldNotice}
        {checkoutRefusal && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <p>{checkoutRefusal.message}</p>
            {checkoutRefusal.reconciliationUrl && <Link href={checkoutRefusal.reconciliationUrl} className="mt-2 inline-block font-medium underline">Reconcile legal identity</Link>}
            {checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined} className="mt-2 inline-block font-medium underline">{checkoutRefusal.code === 'TERMS_ACCEPTANCE_REQUIRED' ? 'Accept platform terms' : checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}
          </div>
        )}
        <button
          onClick={handleBuy}
          disabled={loading || checkingPurchase || checkingTerms || !!disabledReason || !acceptanceComplete || heldBlocked || (domainEnabled && !!checkoutRefusal?.blocked)}
          className="w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading || checkingTerms ? (checkingTerms ? 'Checking terms...' : 'Opening Stripe…') : 'Accept and continue to payment'}
        </button>
        {disabledReason && <p className="text-xs text-gray-500 text-center">{disabledReason}</p>}
      </div>
    );
  }

  return (
    <div>
      <TermsGatePrompt />
      {usesCardProceedsTerms(termsVersion) && <p className="text-sm text-gray-600">{CARD_BUYER_TOTAL}</p>}
      {heldNotice}
      {checkoutRefusal && <div role="alert"><p>{checkoutRefusal.message}</p>{checkoutRefusal.webPath && <Link href={checkoutRefusal.webPath} prefetch={checkoutRefusal.webPath.startsWith('/listings/') ? false : undefined}>{checkoutRefusal.linkLabel ?? 'Review listing'}</Link>}</div>}
      <button
        onClick={handleBuy}
        disabled={loading || checkingPurchase || checkingTerms || !!disabledReason || domainEnabled || heldBlocked}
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

export function parseCheckoutRefusal(error: AxiosError, domainEnabled = checkoutDomainEnabled(), currentPath?: string): CheckoutRefusal {
  const data = error.response?.data as { detail?: unknown } | undefined;
  const detail = data?.detail;
  if (isLegacyActionAuthError(error)) return { code: checkoutErrorCode(error) || 'REAUTH_REQUIRED', message: ACTION_AUTH_REFRESH };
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
