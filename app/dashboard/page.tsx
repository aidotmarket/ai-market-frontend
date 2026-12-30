'use client';

import { customerRefusal, TWO_FACTOR_REFUSALS, customerActionError, customerLoadError } from '@/lib/customerMessages';
import { setupRestriction, setupRefusal, sellerSecuritySatisfied } from '@/lib/two-factor-policy';
import { companyEnrollmentOffered } from '@/components/CompanyAuthenticator';

import { useEffect, useLayoutEffect, useState, useCallback, useContext, useRef } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import {
  getConnectStatus,
  getConnectOnboarding,
  isConnectOnboardingTwoFactorRequired,
  redirectToConnectOnboarding,
} from '@/api/connect';
import { setup2FA, SSO_MANAGED_2FA_MESSAGE, verify2FASetup } from '@/api/auth';
import { getSellerStats } from '@/api/seller';
import { getMyListings } from '@/api/listings';
import { getMyOrders } from '@/api/orders';
import {
  getCapabilities,
  requestSellerCapability,
  type CapabilitySetResponse,
} from '@/api/capabilities';
import { notifyCapabilitiesChanged } from '@/components/onboarding/SellerSetupProgressBar';
import { RespondSettingsDeparture } from '@/components/onboarding/RespondSetupReturn';
import { useToast } from '@/components/Toast';
import { formatDate, formatPrice } from '@/lib/format';
import type { BuyerOrder, SellerStats } from '@/types';
import { formatBuyerOrderRef, orderStatusPresentation } from '@/lib/order-status';
import { AxiosError } from 'axios';
import TotpQrCode from '@/components/TotpQrCode';
import InternationalPayoutRequest from './InternationalPayoutRequest';
import InstructYourAiPanel from '@/components/seller/InstructYourAiPanel';

type TwoFactorFlow = 'idle' | 'showing_qr' | 'verifying' | 'showing_backup_codes';

type PayoutStatusFailure = { kind: 'test-account' } | { kind: 'retryable'; request: number };

// Credentials never enter the key; ordinary token/details refresh keeps the visit.
const overviewIdentity = (state: ReturnType<typeof useAuthStore.getState>) =>
  JSON.stringify([state.isAuthenticated && state.token ? state.user?.id ?? null : null, authSessionOwner()]);

export default function DashboardOverview() {
  const identity = useAuthStore(overviewIdentity);
  const [visit, setVisit] = useState(0);
  const retireVisit = useCallback(() => setVisit(value => value + 1), []);
  return <OverviewVisit key={JSON.stringify([identity, visit])} identity={identity} retireVisit={retireVisit} />;
}

function OverviewVisit({ identity, retireVisit }: {
  identity: string;
  retireVisit: () => void;
}) {
  const openSettings = useContext(RespondSettingsDeparture);
  const lifetime = useRef<{ active: boolean } | null>(null);
  const [owner, setOwner] = useState<{ active: boolean } | null>(null);
  useLayoutEffect(() => {
    // Replay creates a new lifetime; retired callbacks are never reactivated.
    const current = { active: true };
    lifetime.current = current;
    setOwner(current);
    const retireIfIdentityChanged = () => {
      if (current.active && overviewIdentity(useAuthStore.getState()) !== identity) {
        current.active = false;
        retireVisit();
      }
    };
    const unsubscribe = useAuthStore.subscribe(retireIfIdentityChanged);
    const unsubscribeOwner = subscribeAuthSessionOwner(retireIfIdentityChanged);
    return () => {
      current.active = false;
      unsubscribe();
      unsubscribeOwner();
    };
  }, [identity, retireVisit]);
  const isOwner = useCallback(() => {
    const state = useAuthStore.getState();
    return !!owner?.active && lifetime.current === owner && !!state.user?.id &&
      state.isAuthenticated && !!state.token && overviewIdentity(state) === identity;
  }, [identity, owner]);
  const { user, refreshAuth } = useAuthStore();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [payoutStatusFailure, setPayoutStatusFailure] = useState<PayoutStatusFailure | null>(null);
  const [stripeRetrying, setStripeRetrying] = useState(false);
  const [statsError, setStatsError] = useState(false);
  const [listingsError, setListingsError] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [stripeStatus, setStripeStatus] = useState<{ details_submitted?: boolean; payouts_enabled?: boolean } | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilitySetResponse | null>(null);
  const [stats, setStats] = useState<SellerStats | null>(null);
  const [heldPublishedCount, setHeldPublishedCount] = useState(0);
  const [buyerOrders, setBuyerOrders] = useState<BuyerOrder[]>([]);
  const [purchaseError, setPurchaseError] = useState(false);
  const [purchaseRecoveryVisible, setPurchaseRecoveryVisible] = useState(false);
  const [purchasesLoading, setPurchasesLoading] = useState(true);
  const purchaseRequest = useRef(0);
  const dataRequest = useRef(0);
  const [requestingSeller, setRequestingSeller] = useState(false);
  const [twoFactorFlow, setTwoFactorFlow] = useState<TwoFactorFlow>('idle');
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityError, setSecurityError] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQrUri, setTotpQrUri] = useState('');
  const [setupExpiresIn, setSetupExpiresIn] = useState<number | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const dashboardHeadingRef = useRef<HTMLHeadingElement>(null);
  const twoFactorDoneInFlight = useRef(false);

  const loadPurchases = useCallback(async () => {
    if (!isOwner()) return;
    // New reads and effect cleanup invalidate older completions without changing the GET contract.
    const request = ++purchaseRequest.current;
    const isCurrent = () => isOwner() && request === purchaseRequest.current;
    setPurchasesLoading(true);
    try {
      const orders = await getMyOrders();
      if (isCurrent()) {
        setBuyerOrders(orders);
        setPurchaseError(false);
      }
    } catch (err) {
      if (isCurrent()) {
        console.error('Failed to fetch dashboard purchase data', err);
        setPurchaseError(true);
        setPurchaseRecoveryVisible(true);
      }
    } finally {
      if (isCurrent()) setPurchasesLoading(false);
    }
  }, [isOwner]);

  const loadPayoutStatus = useCallback(async (request: number, isCurrent: () => boolean) => {
    try {
      const { data } = await getConnectStatus();
      if (!isCurrent()) return;
      setStripeStatus(data);
      setPayoutStatusFailure(null);
    } catch (err) {
      if (!isCurrent()) return;
      if (
        err instanceof AxiosError &&
        err.response?.status === 403 &&
        err.response.data?.detail?.code === 'SYNTHETIC_SELLER_CONNECT_UNAVAILABLE'
      ) {
        setPayoutStatusFailure({ kind: 'test-account' });
        return;
      }
      console.error('Payout status failed', err);
      setPayoutStatusFailure({ kind: 'retryable', request });
    }
  }, []);

  const retryPayoutStatus = async () => {
    // Retry only the failure that still belongs to the current dashboard read.
    if (!isOwner() || payoutStatusFailure?.kind !== 'retryable' || payoutStatusFailure.request !== dataRequest.current) return;
    const request = ++dataRequest.current;
    const isCurrent = () => isOwner() && request === dataRequest.current;
    setStripeRetrying(true);
    await loadPayoutStatus(request, isCurrent);
    if (isCurrent()) setStripeRetrying(false);
  };

  const fetchData = useCallback(async () => {
    if (!isOwner()) return;
    const request = ++dataRequest.current;
    const isCurrent = () => isOwner() && request === dataRequest.current;
    setLoading(true);
    setError(false);
    setStripeRetrying(false);
    setPayoutStatusFailure(null);
    setStatsError(false); setListingsError(false);
    try {
      void loadPurchases();
      const capabilityRes = await getCapabilities();
      if (!isCurrent()) return;
      setCapabilities(capabilityRes);

      const sellerIsActive = capabilityRes.seller.effective_status === 'active';

      setStripeStatus(null);
      setStats(null);
      setHeldPublishedCount(0);

      if (sellerIsActive) {
        const [, statsRes, listingsRes] = await Promise.allSettled([
          loadPayoutStatus(request, isCurrent),
          getSellerStats(),
          getMyListings(),
        ]);
        if (!isCurrent()) return;
        if (statsRes.status === 'fulfilled') setStats(statsRes.value.data);
        else { console.error('Seller stats failed', statsRes.reason); setStatsError(true); }
        if (listingsRes.status === 'fulfilled') {
          const listings = Array.isArray(listingsRes.value.data) ? listingsRes.value.data : [];
          setHeldPublishedCount(listings.filter((listing: any) => listing.status === 'published').length);
        } else { console.error('Seller listings failed', listingsRes.reason); setListingsError(true); }
      }
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to fetch dashboard data', err);
      setError(true);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [isOwner, loadPayoutStatus, loadPurchases]);

  useEffect(() => {
    void fetchData();
    return () => {
      purchaseRequest.current += 1;
      dataRequest.current += 1;
    };
  }, [fetchData]);

  const handleConnectStripe = async () => {
    if (!isOwner()) return;
    setConnecting(true);
    try {
      const res = await getConnectOnboarding();
      if (!isOwner()) return;
      redirectToConnectOnboarding(res.data);
    } catch (err) {
      if (!isOwner()) return;
      if (isConnectOnboardingTwoFactorRequired(err)) {
        toast('Complete the sign-in security step before connecting payouts. Refresh seller setup if you already completed it.', 'info');
        notifyCapabilitiesChanged();
      } else {
        toast(customerActionError("connect your payout account"), 'error');
      }
      setConnecting(false);
    }
  };

  const handleStartSelling = async () => {
    if (!isOwner()) return;
    setRequestingSeller(true);
    try {
      const capabilityRes = await requestSellerCapability();
      if (!isOwner()) return;
      setCapabilities(capabilityRes);
      notifyCapabilitiesChanged();
      toast('Seller setup started', 'success');
      await fetchData();
    } catch (err) {
      if (!isOwner()) return;
      toast(customerActionError("start seller setup"), 'error');
    } finally {
      if (!isOwner()) return;
      setRequestingSeller(false);
    }
  };

  const resetTwoFactorState = () => {
    if (!isOwner()) return;
    setTwoFactorFlow('idle');
    setSecurityError('');
    setSecurityLoading(false);
    setTotpSecret('');
    setTotpQrUri('');
    setSetupExpiresIn(null);
    setTotpCode('');
    setBackupCodes([]);
  };

  const handleSetup2FA = async () => {
    if (!isOwner()) return;
    if (setupRestriction(user)) { setSecurityError(setupRestriction(user)!); return; }
    setSecurityLoading(true);
    setSecurityError('');
    try {
      const res = await setup2FA();
      if (!isOwner()) return;
      setTotpSecret(res.secret);
      setTotpQrUri(res.qr_uri);
      setSetupExpiresIn(res.expires_in);
      setTotpCode('');
      setBackupCodes([]);
      setTwoFactorFlow('showing_qr');
    } catch (err) {
      if (!isOwner()) return;
      if (setupRefusal(err, user)) {
        setSecurityError(setupRefusal(err, user)!);
        setTwoFactorFlow('idle');
      } else if (err instanceof AxiosError) {
        setSecurityError(customerActionError("set up two-factor authentication"));
      } else {
        setSecurityError(customerActionError("set up two-factor authentication"));
      }
    } finally {
      if (!isOwner()) return;
      setSecurityLoading(false);
    }
  };

  const handleVerify2FASetup = async () => {
    if (!isOwner()) return;
    if (setupRestriction(user)) { setSecurityError(setupRestriction(user)!); setTwoFactorFlow('idle'); return; }
    setSecurityLoading(true);
    setSecurityError('');
    setTwoFactorFlow('verifying');
    try {
      const res = await verify2FASetup(totpCode.trim());
      if (!isOwner()) return;
      setBackupCodes(res.backup_codes);
      setTwoFactorFlow('showing_backup_codes');
      toast('Two-factor authentication enabled', 'success');
    } catch (err) {
      if (!isOwner()) return;
      setTwoFactorFlow('showing_qr');
      if (setupRefusal(err, user)) {
        setSecurityError(setupRefusal(err, user)!);
        setTwoFactorFlow('idle');
      } else if (err instanceof AxiosError) {
        setSecurityError(customerRefusal(err, TWO_FACTOR_REFUSALS, customerActionError("verify the code")));
      } else {
        setSecurityError(customerRefusal(err, TWO_FACTOR_REFUSALS, customerActionError("verify the code")));
      }
    } finally {
      if (!isOwner()) return;
      setSecurityLoading(false);
    }
  };

  const handleTwoFactorDone = async () => {
    if (!isOwner()) return;
    if (twoFactorDoneInFlight.current) return;
    twoFactorDoneInFlight.current = true;
    setSecurityLoading(true);
    try {
      await refreshAuth();
      if (!isOwner()) return;
      await fetchData();
    } catch {
      if (!isOwner()) return;
      toast(customerActionError("refresh your account"), 'error');
    } finally {
      if (!isOwner()) return;
      resetTwoFactorState();
      twoFactorDoneInFlight.current = false;
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 p-6 text-center">
        <p className="text-sm text-red-700 mb-4">{customerLoadError("dashboard")}</p>
        <button
          onClick={fetchData}
          className="inline-flex items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
        >
          Retry
        </button>
      </div>
    );
  }

  const sellerStatus = capabilities?.seller.effective_status;
  const isSellerActive = sellerStatus === 'active';
  const isSellerProvisioning = sellerStatus === 'provisioning';
  const isBuyerView = !isSellerActive && !isSellerProvisioning;
  const sellerMissingSteps = capabilities?.seller.missing_steps ?? [];
  const isStripeConnected = !!stripeStatus?.details_submitted;
  const payoutsEnabled = isSellerActive
    ? !!stripeStatus?.payouts_enabled
    : !!capabilities && !sellerMissingSteps.includes('stripe_payouts_live');
  const canStartSelling = sellerStatus === 'not_requested';
  const twoFactorEnabled = !!user?.totp_enabled;
  const sellerSecurityReady = sellerSecuritySatisfied(user, capabilities?.seller.missing_steps);
  const showSetupFlow =
    isSellerProvisioning &&
    !(sellerSecurityReady && payoutsEnabled);
  const showHeldPublishedNotice = isSellerActive && !payoutStatusFailure && heldPublishedCount > 0 && !payoutsEnabled;
  const managedSetupMessage = user?.totp_enabled ? null : setupRestriction(user) ?? (securityError === SSO_MANAGED_2FA_MESSAGE || securityError.startsWith('Sign-in security is managed by your ') ? securityError : null);
  const ssoManaged2FA = !!managedSetupMessage;

  return (
    <div className="space-y-8">
      <div>
        <h1 ref={dashboardHeadingRef} tabIndex={-1} className="text-2xl font-bold text-gray-900">Welcome back{user?.first_name ? `, ${user.first_name}` : ''}</h1>
        <p className="mt-1 text-sm text-gray-500">
          {isSellerActive
            ? "Here's what's happening with your store today."
            : isBuyerView
              ? 'Review your purchases here and manage your buyer requests under My Requests.'
              : 'Manage your marketplace account.'}
        </p>
      </div>

      {(isBuyerView || buyerOrders.length > 0 || purchaseRecoveryVisible || purchasesLoading) && (
        <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm" aria-labelledby="purchases-heading">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 id="purchases-heading" className="text-lg font-semibold text-gray-900">Your purchases</h2>
              <p className="mt-1 text-sm text-gray-600">Track orders and access delivered datasets.</p>
            </div>
            {buyerOrders.length > 0 && (
              <Link href="/dashboard/orders" className="text-sm font-semibold text-[#3F51B5] hover:underline">
                View all orders
              </Link>
            )}
          </div>

          {purchaseError && (
            <div role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <p>Unable to load your purchase history. Please try again.</p>
              {buyerOrders.length > 0 && <p className="mt-1">Showing your last loaded purchases.</p>}
              <button
                type="button"
                onClick={loadPurchases}
                disabled={purchasesLoading}
                className="mt-3 rounded-lg border border-red-300 px-4 py-2 font-medium disabled:opacity-50"
              >
                {purchasesLoading ? 'Retrying purchases...' : 'Retry purchases'}
              </button>
            </div>
          )}
          {purchasesLoading && !purchaseError && <p role="status" className="mt-6 text-sm text-gray-600">Loading purchases...</p>}
          {buyerOrders.length === 0 ? (!purchaseError && !purchasesLoading && (
            <div className="mt-6 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-6 py-8 text-center">
              <h3 className="text-base font-semibold text-gray-900">You haven&apos;t bought anything yet</h3>
              <p className="mt-1 text-sm text-gray-600">Browse available datasets to make your first purchase.</p>
              <Link
                href="/find-data"
                className="mt-4 inline-flex rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3545a0]"
              >
                Browse data
              </Link>
            </div>
          )) : (
            <div className="mt-6 space-y-3">
              {buyerOrders.slice(0, 3).map((order) => (
                <Link
                  key={order.id}
                  href={`/dashboard/orders/${order.id}`}
                  className="flex flex-col gap-2 rounded-lg border border-gray-200 p-4 transition-colors hover:bg-gray-50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-gray-900">{order.listing_title}</p>
                    <p className="mt-1 text-xs text-gray-500">
                      <span className="font-mono">{formatBuyerOrderRef(order)}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Ordered {formatDate(order.created_at)}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <span className="text-gray-600">{orderStatusPresentation(order.status).label}</span>
                    <span className="font-semibold text-gray-900">{formatPrice(order.amount)}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      {canStartSelling && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-gray-900">Interested in selling on AI Market?</h2>
              <p className="mt-1 text-sm text-gray-600">
                Set up your seller profile, security, and Stripe payouts before publishing paid listings.
              </p>
            </div>
            <button
              type="button"
              onClick={handleStartSelling}
              disabled={requestingSeller}
              className="rounded-lg border border-[#3F51B5] bg-white px-4 py-2 text-sm font-semibold text-[#3F51B5] transition-colors hover:bg-[#F8F9FF] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {requestingSeller ? 'Starting...' : 'Start selling'}
            </button>
          </div>
        </div>
      )}

      {showSetupFlow && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
          <div className="mb-5">
            <h2 className="text-lg font-medium text-gray-900">Finish seller setup</h2>
            <p className="mt-1 text-sm text-gray-500">
              Secure your account first, then connect payouts to make published listings purchasable.
            </p>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className={`rounded-lg border p-4 ${sellerSecurityReady ? 'border-green-200 bg-green-50' : 'border-[#C5CAE9] bg-[#F8F9FF]'}`}>
              <div className="flex items-start gap-3">
                <div className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${sellerSecurityReady ? 'bg-green-100 text-green-700' : 'bg-[#E8EAF6] text-[#3F51B5]'}`}>
                  {sellerSecurityReady ? (
                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    <span className="text-sm font-semibold">1</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-gray-900">Sign-in security</p>
                  <p className="mt-1 text-sm text-gray-600">
                    {ssoManaged2FA ? managedSetupMessage : twoFactorEnabled ? 'Two-factor authentication is enabled.' : sellerSecurityReady ? 'The sign-in security step is complete.' : 'Enable authenticator-app verification before connecting payouts.'}
                  </p>
                  {!sellerSecurityReady && !ssoManaged2FA && twoFactorFlow === 'idle' && (
                    <button
                      onClick={() => {
                        if (!isOwner()) return;
                        if (companyEnrollmentOffered(user)) {
                          openSettings('/dashboard/settings#security', href => window.location.assign(href));
                        } else {
                          void handleSetup2FA();
                        }
                      }}
                      disabled={securityLoading}
                      className="mt-3 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      {securityLoading ? 'Starting...' : 'Enable 2FA'}
                    </button>
                  )}
                </div>
              </div>

              {securityError && !ssoManaged2FA && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {securityError}
                </div>
              )}

              {!twoFactorEnabled && !ssoManaged2FA && twoFactorFlow === 'showing_qr' && (
                <div className="mt-4 rounded-lg border border-gray-200 bg-white p-4">
                  <h3 className="text-sm font-semibold text-gray-900 mb-3">Set up your authenticator app</h3>
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <TotpQrCode
                      uri={totpQrUri}
                      className="h-36 w-36 rounded-lg border border-gray-200 bg-white p-2"
                    />
                    <div className="flex-1 space-y-3">
                      <p className="text-sm text-gray-600">
                        Scan the QR code in your authenticator app, or enter the secret manually.
                      </p>
                      <div>
                        <p className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-1">Manual entry secret</p>
                        <code className="block rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-900 break-all">{totpSecret}</code>
                      </div>
                      {setupExpiresIn !== null && (
                        <p className="text-xs text-gray-500">Setup expires in {setupExpiresIn} seconds.</p>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="flex-1">
                      <label htmlFor="dashboardTotpCode" className="block text-sm font-medium text-gray-700 mb-1">
                        6-digit code
                      </label>
                      <input
                        id="dashboardTotpCode"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={totpCode}
                        onChange={(e) => { if (isOwner()) setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6)); }}
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
                        placeholder="123456"
                      />
                    </div>
                    <div className="flex gap-3">
                      <button
                        onClick={() => handleVerify2FASetup()}
                        disabled={securityLoading || totpCode.trim().length !== 6}
                        className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        {securityLoading ? 'Verifying...' : 'Verify and enable'}
                      </button>
                      <button
                        onClick={resetTwoFactorState}
                        disabled={securityLoading}
                        className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {twoFactorFlow === 'showing_backup_codes' && backupCodes.length > 0 && (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
                  <h3 className="text-sm font-semibold text-amber-900">Backup codes</h3>
                  <p className="mt-1 text-sm text-amber-800">
                    Save these backup codes now. You will need them if you lose access to your authenticator app.
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {backupCodes.map((code) => (
                      <div key={code} className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm font-medium text-gray-900">
                        {code}
                      </div>
                    ))}
                  </div>
                  <button
                    onClick={async () => {
                      if (!isOwner()) return;
                      try {
                        await navigator.clipboard.writeText(backupCodes.join('\n'));
                        if (!isOwner()) return;
                        toast('Backup codes copied', 'success');
                      } catch {
                        if (!isOwner()) return;
                        toast(customerActionError("copy backup codes"), 'error');
                      }
                    }}
                    className="mt-4 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100"
                  >
                    Copy all
                  </button>
                  <button
                    onClick={handleTwoFactorDone}
                    disabled={securityLoading}
                    className="mt-4 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50"
                  >
                    Done
                  </button>
                </div>
              )}
            </div>

            <div className={`rounded-lg border p-4 ${payoutsEnabled ? 'border-green-200 bg-green-50' : sellerSecurityReady ? 'border-[#C5CAE9] bg-[#F8F9FF]' : 'border-gray-200 bg-gray-50'}`}>
              <div className="flex items-start gap-3">
                <div className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${payoutsEnabled ? 'bg-green-100 text-green-700' : sellerSecurityReady ? 'bg-[#E8EAF6] text-[#3F51B5]' : 'bg-gray-100 text-gray-500'}`}>
                  {payoutsEnabled ? (
                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    <span className="text-sm font-semibold">2</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-gray-900">Connect payouts (Stripe)</p>
                  <p className="mt-1 text-sm text-gray-600">
                    {payoutsEnabled
                      ? 'Stripe payouts are live.'
                      : sellerSecurityReady
                        ? 'Connect Stripe payouts to enable purchases on published listings.'
                        : 'Complete the sign-in security step before connecting payouts.'}
                  </p>
                  {!payoutsEnabled && (
                    <button
                      onClick={handleConnectStripe}
                      disabled={connecting || !sellerSecurityReady}
                      className="mt-3 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      {connecting ? 'Connecting...' : isStripeConnected ? 'Resume Stripe setup' : 'Connect Stripe'}
                    </button>
                  )}
                  {sellerSecurityReady && !payoutsEnabled && (
                    <section aria-labelledby="where-stripe-pays" className="mt-4 border-t border-indigo-200 pt-4 text-sm">
                      <h3 id="where-stripe-pays" className="font-semibold text-gray-900">Where Stripe can pay you</h3>
                      <InternationalPayoutRequest isOwner={isOwner} className="mt-1" />
                      <p className="mt-2 text-gray-600">You can publish now from your own cloud storage and set up payouts later. Published listings appear in search and can receive buyer inquiries. Checkout opens once payouts are set up.</p>
                      <Link href="/dashboard/seller-workspace" className="mt-1 inline-flex min-h-11 items-center text-indigo-700 underline">Connect cloud storage</Link>
                    </section>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {(isSellerActive || (isSellerProvisioning && !showSetupFlow)) && (
        <InternationalPayoutRequest isOwner={isOwner} variant="notice" className="rounded-xl border border-amber-200 bg-white p-5 text-sm" />
      )}

      {(isSellerActive || isSellerProvisioning) && <InstructYourAiPanel isOwner={isOwner} />}

      {isSellerActive && !listingsError && (
        <section aria-label="Your listings" className="rounded-xl border border-gray-200 bg-white p-5">
          <p>Your published listings</p>
          <Link href="/dashboard/listings" className="inline-flex min-h-11 items-center text-indigo-700 underline">View listings</Link>
        </section>
      )}
      {isSellerActive && payoutStatusFailure?.kind === 'test-account' && (
        <section aria-label="Payout account" className="rounded-xl border border-gray-200 bg-white p-5">
          <p role="status">Payouts unavailable for test accounts.</p>
        </section>
      )}
      {isSellerActive && payoutStatusFailure?.kind === 'retryable' && (
        <section aria-label="Payout account" className="rounded-xl border border-red-200 bg-red-50 p-5">
          <p role="alert">We couldn't check your payout account just now.</p>
          <p>Try again, or <Link href="/support" className="underline">contact support</Link> if it keeps happening.</p>
          <button type="button" onClick={retryPayoutStatus} disabled={stripeRetrying} className="mt-3 min-h-11 rounded-lg border px-4">
            {stripeRetrying ? 'Retrying...' : 'Retry'}
          </button>
        </section>
      )}
      {isSellerActive && (statsError || listingsError) && (
        <section aria-label="Sales summary and listings" className="min-w-0 space-y-2 rounded-xl border border-red-200 bg-red-50 p-5 whitespace-normal wrap-anywhere">
          {statsError && <p role="alert">{customerLoadError('sales summary')}</p>}
          {listingsError && <p role="alert">{customerLoadError('listings')}</p>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/support" className="inline-flex min-h-11 min-w-0 items-center rounded text-indigo-700 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700">Contact support</Link>
            <button type="button" onClick={fetchData} className="min-h-11 min-w-0 rounded-lg border px-4 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700">Retry</button>
          </div>
        </section>
      )}

      {showHeldPublishedNotice && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Published listings are not yet purchasable. Finish payout setup to enable sales.
        </div>
      )}

      {isSellerActive && !statsError && (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="bg-white overflow-hidden shadow-sm rounded-xl border border-gray-200">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <svg className="h-6 w-6 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 leading-snug">Total Views</dt>
                    <dd className="flex items-baseline">
                      <div className="text-2xl font-semibold text-gray-900">{stats?.total_views ?? 0}</div>
                    </dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white overflow-hidden shadow-sm rounded-xl border border-gray-200">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <svg className="h-6 w-6 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                  </svg>
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 leading-snug">Published Listing Purchases</dt>
                    <dd>
                      <div className="text-2xl font-semibold text-gray-900">{stats?.total_sales ?? 0}</div>
                      <p className="text-sm text-gray-600">Purchases on currently published listings, across all time</p>
                      <Link href="/dashboard/sales?status=all" className="text-sm text-indigo-700 underline">
                        View sales by status
                      </Link>
                    </dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white overflow-hidden shadow-sm rounded-xl border border-gray-200">
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <svg className="h-6 w-6 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 leading-snug">Revenue (30 days)</dt>
                    <dd>
                      <div className="text-2xl font-semibold text-gray-900">{stats?.period_revenue_display ?? '$0.00'}</div>
                      <p className="text-sm text-gray-600">Your share of orders completed in the last 30 days</p>
                    </dd>
                  </dl>
                </div>
              </div>
            </div>
          </div>

          <Link
            href="/dashboard/sales?status=pending_delivery"
            aria-label="Sales awaiting delivery"
            className="bg-white overflow-hidden shadow-sm rounded-xl border border-gray-200"
          >
            <div className="p-5">
              <div className="flex items-center">
                <div className="flex-shrink-0">
                  <svg className="h-6 w-6 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5l5 5v11a2 2 0 01-2 2z" />
                  </svg>
                </div>
                <div className="ml-5 w-0 flex-1">
                  <dl>
                    <dt className="text-sm font-medium text-gray-500 leading-snug">Sales awaiting delivery</dt>
                    <dd className="flex items-baseline">
                      <div className="text-2xl font-semibold text-gray-900">{stats?.pending_fulfillments ?? 0}</div>
                    </dd>
                  </dl>
                </div>
              </div>
            </div>
          </Link>
        </div>
      )}
    </div>
  );
}
