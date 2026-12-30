// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import { StrictMode } from 'react';
import axios from 'axios';
import DashboardOverview from './page';
import { api, refreshAccessToken } from '@/api/client';
import { getSellerPlaybook } from '@/api/sellerPlaybook';
import type { getSellerPayouts } from '@/api/seller';
import { installAuthSessionOwnerSignals } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

const connectApi = vi.hoisted(() => ({
  getConnectStatus: vi.fn(),
  getConnectOnboarding: vi.fn(),
  isConnectOnboardingTwoFactorRequired: vi.fn(),
  redirectToConnectOnboarding: vi.fn(),
}));

const authApi = vi.hoisted(() => ({
  logout: vi.fn(),
  login: vi.fn(),
  getMe: vi.fn(),
  setup2FA: vi.fn(),
  verifyReauthMagicLink: vi.fn(),
  verify2FASetup: vi.fn(),
}));

const sellerApi = vi.hoisted(() => ({
  getSellerStats: vi.fn(),
  getSellerPayouts: vi.fn(async (): Promise<Pick<Awaited<ReturnType<typeof getSellerPayouts>>, 'data'>> => ({
    data: { seller_payout_method: 'connect', request_enabled: false, requests: [] },
  })),
}));

const listingsApi = vi.hoisted(() => ({
  getMyListings: vi.fn(),
}));

const ordersApi = vi.hoisted(() => ({
  getMyOrders: vi.fn(),
}));

const capabilitiesApi = vi.hoisted(() => ({
  getCapabilities: vi.fn(),
  requestSellerCapability: vi.fn(),
}));

vi.mock('@/api/sellerPlaybook', () => ({ getSellerPlaybook: vi.fn(async () => ({ status: 'not_offered' })) }));
vi.mock('@/api/connect', () => connectApi);
vi.mock('@/api/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/auth')>(), ...authApi }));
vi.mock('@/api/seller', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/seller')>(), ...sellerApi }));
vi.mock('@/api/listings', () => listingsApi);
vi.mock('@/api/orders', () => ordersApi);
vi.mock('@/api/capabilities', () => capabilitiesApi);
vi.mock('@/components/onboarding/SellerSetupProgressBar', () => ({
  notifyCapabilitiesChanged: vi.fn(),
}));
vi.mock('@/components/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,cG5n') },
}));

const baseUser: User = {
  id: 'user-1',
  email: 'seller@example.com',
  first_name: 'Seller',
  last_name: null,
  company_name: 'Seller Co',
  role: 'buyer',
  status: 'active',
  created_at: '2026-06-17T00:00:00Z',
  email_verified_at: '2026-06-17T00:00:00Z',
  totp_enabled: false,
  auth_methods: ['password'],
  primary_auth: 'password',
};

const buyerOrder = {
  id: 'order-12345678',
  listing_id: 'listing-1',
  listing_title: 'Climate Dataset',
  seller_name: 'Data Seller',
  amount: 25,
  status: 'fulfilled' as const,
  created_at: '2026-08-14T00:00:00Z',
  updated_at: null,
};

const sellerStats = {
  period: '30d',
  total_listings: 2,
  total_views: 12,
  total_inquiries: 4,
  total_sales: 3,
  period_sales: 2,
  period_revenue_cents: 4550,
  period_revenue_display: '$45.50',
  pending_fulfillments: 2,
  conversion_rate: 75,
};

const syntheticPayoutCode = 'SYNTHETIC_SELLER_CONNECT_UNAVAILABLE';
const testAccountPayoutMessage = 'Payouts unavailable for test accounts.';
const payoutStatusError = (status: number, detail: unknown) =>
  Object.assign(new AxiosError('Payout status failed'), { response: { status, data: { detail } } });

describe('DashboardOverview seller setup 2FA state', () => {
  const realRefreshAuth = useAuthStore.getState().refreshAuth;
  const refreshAuth = vi.fn();

  beforeEach(() => {
    refreshAuth.mockResolvedValue(undefined);
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'provisioning',
        effective_status: 'provisioning',
        missing_steps: ['totp_enabled', 'stripe_payouts_live'],
        reason: null,
      },
      next_action: { capability: 'seller', step: 'totp_enabled' },
    });
    ordersApi.getMyOrders.mockResolvedValue([]);
    useAuthStore.setState({
      user: baseUser,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
      pendingTwoFactor: null,
      refreshAuth,
    });
  });

  it.each([null, '', 'Seller'])('greets the buyer with first name %j', async (first_name) => {
    useAuthStore.setState({ user: { ...baseUser, first_name } });
    render(<DashboardOverview />);
    expect(await screen.findByRole('heading', { name: first_name ? `Welcome back, ${first_name}` : 'Welcome back' })).toBeTruthy();
    expect(screen.queryByText('Welcome back, there')).toBeNull();
  });

  it.each(['google','github'] as const)('unlocks Stripe from server current-policy missing steps for %s, without native MFA',async provider=>{
    useAuthStore.setState({user:{...baseUser,two_factor_setup_eligible:false,two_factor_setup_reason:'two_factor_managed_by_provider',
      two_factor_provider:provider,seller_two_factor_satisfied:true}});
    capabilitiesApi.getCapabilities.mockResolvedValue({seller:{effective_status:'provisioning',missing_steps:['stripe_payouts_live']},next_action:{capability:'seller',step:'stripe_payouts_live'}});
    connectApi.getConnectStatus.mockResolvedValue({data:{details_submitted:false}});sellerApi.getSellerStats.mockResolvedValue({data:sellerStats});listingsApi.getMyListings.mockResolvedValue({data:[]});
    connectApi.getConnectOnboarding.mockResolvedValue({data:{url:'https://connect.stripe.com/synthetic'}});
    render(<DashboardOverview/>);
    const connect=await screen.findByRole('button',{name:'Connect Stripe'});expect((connect as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button',{name:'Enable 2FA'})).toBeNull();
    expect(screen.getByText(`Sign-in security is managed by your ${provider==='google'?'Google':'GitHub'} account.`)).toBeTruthy();
    fireEvent.click(connect);await waitFor(()=>expect(connectApi.getConnectOnboarding).toHaveBeenCalledOnce());
    expect(useAuthStore.getState().user?.totp_enabled).toBe(false);expect(authApi.setup2FA).not.toHaveBeenCalled();
  });

  it('keeps server missing-step refusal when /me assurance is stale',async()=>{
    useAuthStore.setState({user:{...baseUser,seller_two_factor_satisfied:true}});
    connectApi.getConnectStatus.mockResolvedValue({data:{details_submitted:false}});sellerApi.getSellerStats.mockResolvedValue({data:sellerStats});listingsApi.getMyListings.mockResolvedValue({data:[]});
    render(<DashboardOverview/>);const connect=await screen.findByRole('button',{name:'Connect Stripe'});
    expect((connect as HTMLButtonElement).disabled).toBe(true);fireEvent.click(connect);expect(connectApi.getConnectOnboarding).not.toHaveBeenCalled();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders provisioning seller setup from capability state alone', async () => {
    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByText('Enable authenticator-app verification before connecting payouts.')).not.toBeNull();
    });

    expect(screen.queryByText('Two-factor authentication is enabled.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enable 2FA' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Connect Stripe' }).hasAttribute('disabled')).toBe(true);
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
    expect(connectApi.getConnectStatus).not.toHaveBeenCalled();
    expect(sellerApi.getSellerStats).not.toHaveBeenCalled();
    expect(listingsApi.getMyListings).not.toHaveBeenCalled();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
  });

  const outsideStripe = 'Where Stripe can pay you';
  const publishCopy = 'You can publish now from your own cloud storage and set up payouts later. Published listings appear in search and can receive buyer inquiries. Checkout opens once payouts are set up.';
  const internationalCopy = "International payout is for sellers Stripe can't pay. It is paid in USDC on Solana, with a 30-day hold.";
  const requestButton = 'Request international payout';

  it.each([
    { missing_steps: ['totp_enabled', 'stripe_payouts_live'], payoutReads: 0 },
    // Setup is done: only the country notice reads payouts, and it stays hidden without the field.
    { missing_steps: [], payoutReads: 1 },
  ])(
    'hides the publish section when the missing steps are $missing_steps',
    async ({ missing_steps, payoutReads }) => {
      capabilitiesApi.getCapabilities.mockResolvedValue({
        seller: { effective_status: 'provisioning', missing_steps },
      });

      render(<DashboardOverview />);
      await screen.findByRole('heading', { name: 'Welcome back, Seller' });

      expect(screen.queryByRole('region', { name: outsideStripe })).toBeNull();
      await waitFor(() => expect(sellerApi.getSellerPayouts).toHaveBeenCalledTimes(payoutReads));
      expect(screen.queryByRole('region', { name: 'International payout' })).toBeNull();
      expect(screen.queryByText(/request an international payout/i)).toBeNull();
    },
  );

  it('keeps the approved publish copy and cloud storage link and retries a failed payout read', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'] },
    });
    sellerApi.getSellerPayouts
      .mockRejectedValueOnce(new Error('Payout lookup failed'))
      .mockResolvedValueOnce({ data: { seller_payout_method: 'connect', request_enabled: true, requests: [] } });

    render(<DashboardOverview />);
    const section = within(await screen.findByRole('region', { name: outsideStripe }));

    expect(section.getByText(publishCopy, { exact: true })).toBeTruthy();
    expect(section.getByRole('link', { name: 'Connect cloud storage' }).getAttribute('href')).toBe('/dashboard/seller-workspace');
    expect(section.queryByRole('link', { name: 'Use your own server (gateway)' })).toBeNull();
    expect(sellerApi.getSellerPayouts).toHaveBeenCalledOnce();
    expect(section.queryByText(internationalCopy)).toBeNull();
    expect(await section.findByText("Couldn't load international payout options.")).toBeTruthy();
    // No request is possible while the options are unknown, so the country line gives the support address.
    expect(section.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      'mailto:support@ai.market', '/dashboard/seller-workspace',
    ]);
    fireEvent.click(section.getByRole('button', { name: 'Reload payout options' }));
    expect(await section.findByRole('button', { name: requestButton })).toBeTruthy();
    expect(section.queryByText("Couldn't load international payout options.")).toBeNull();
    expect(section.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      '#international-payout-request', '/dashboard/seller-workspace',
    ]);
    expect(sellerApi.getSellerPayouts).toHaveBeenCalledTimes(2);
  });

  it.each([
    { enabled: true, method: 'connect', statuses: ['pending'], showButton: false },
    { enabled: true, method: 'connect', statuses: ['approved'], showButton: true },
    { enabled: true, method: 'connect', statuses: ['declined'], showButton: true },
    { enabled: true, method: 'connect', statuses: ['declined', 'approved'], showButton: true },
    { enabled: true, method: 'connect', statuses: ['declined', 'pending'], showButton: false },
    { enabled: true, method: 'held', statuses: [], showButton: false },
    { enabled: false, method: 'connect', statuses: ['pending'], showButton: false },
    { enabled: false, method: 'connect', statuses: [], showButton: false },
    { enabled: true, method: 'connect', statuses: [], showButton: true },
  ] as const)('gates payout requests by flag, current method, and pending history ($enabled, $method, $statuses)', async ({ enabled, method, statuses, showButton }) => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'] },
    });
    const response = Promise.resolve({
      data: { seller_payout_method: method, request_enabled: enabled, requests: statuses.map(status => ({ status })) },
    });
    sellerApi.getSellerPayouts.mockReturnValueOnce(response);

    render(<DashboardOverview />);
    const section = within(await screen.findByRole('region', { name: outsideStripe }));
    await act(async () => { await response; });

    expect(Boolean(section.queryByText(internationalCopy, { exact: true }))).toBe(enabled);
    expect(Boolean(section.queryByRole('button', { name: requestButton }))).toBe(showButton);
    expect(section.queryByRole('status')?.textContent).toBe(
      // An open request shows its status even while new requests are closed.
      (enabled || (statuses as readonly string[]).includes('pending')) && statuses.length ? `International payout request status ${statuses[0]}` : undefined,
    );
  });

  describe('international payout request', () => {
    const identity = {
      status: 'known', source: 'seller_typed', legal_name: 'Seller Legal Ltd', jurisdiction: 'GB',
      version: 3, identity_event_id: '67bf47fe-39a4-4b6c-a280-a6eed5f90595',
    };
    const addendumPath = '/api/v1/legal/terms/document?document_kind=held_seller';
    const terms = {
      terms_version: '1.0',
      terms_hash_sha256: 'addendum-hash',
      text_url: addendumPath,
      checkbox_snapshot: {
        ack_box1: 'I agree to the held seller addendum.',
        ack_box2: 'I understand the thirty-day hold.',
        ack_box3: 'I understand the addendum supplements the platform terms.',
      },
    };
    const acceptButton = 'Accept addendum and submit request';
    const retryButton = 'Retry payout request';
    const acceptanceId = 'c5bacc5c-17c8-4437-90e9-babd8d3ce6bd';
    const enabledPayouts = { seller_payout_method: 'connect' as const, request_enabled: true, requests: [] };

    beforeEach(() => {
      capabilitiesApi.getCapabilities.mockResolvedValue({
        seller: { effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'] },
      });
      sellerApi.getSellerPayouts.mockResolvedValueOnce({ data: enabledPayouts });
      vi.spyOn(api, 'get').mockImplementation(async path => {
        if (path === '/seller-workspace/legal-identity') return { data: identity };
        if (path === '/legal/terms/current') return { data: terms };
        throw new Error(`Unexpected GET ${path}`);
      });
      vi.spyOn(api, 'post');
    });

    afterEach(() => {
      vi.mocked(api.get).mockRestore();
      vi.mocked(api.post).mockRestore();
    });

    const openAddendum = async () => {
      render(<DashboardOverview />);
      fireEvent.click(await screen.findByRole('button', { name: requestButton }));
      const link = await screen.findByRole('link', { name: 'Open the international payout addendum' });
      expect(link.getAttribute('href')).toBe(`${new URL(api.defaults.baseURL!).origin}${addendumPath}`);
      expect(api.get).toHaveBeenCalledWith('/legal/terms/current', {
        adapter: 'fetch', fetchOptions: { cache: 'no-store' }, params: { document_kind: 'held_seller' },
      });
      const accept = screen.getByRole('button', { name: acceptButton });
      expect(accept.hasAttribute('disabled')).toBe(true);
      expect(api.post).not.toHaveBeenCalled();
      const business = screen.getByRole<HTMLInputElement>('textbox', { name: /business legal name/i });
      const country = screen.getByRole<HTMLInputElement>('textbox', { name: /country/i });
      expect(business.value).toBe(identity.legal_name);
      expect(business.readOnly).toBe(true);
      expect(country.value).toBe(identity.jurisdiction);
      expect(country.readOnly).toBe(true);
      fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'Director' } });
      for (const label of Object.values(terms.checkbox_snapshot)) {
        fireEvent.click(screen.getByRole('checkbox', { name: label }));
      }
      expect(accept.hasAttribute('disabled')).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', { name: 'I am authorized to bind this business' }));
      expect(accept.hasAttribute('disabled')).toBe(false);
      return accept;
    };

    it.each([
      { ...identity, status: 'required' },
      { ...identity, identity_event_id: undefined },
    ])('stops at the workspace link when identity is incomplete (%j)', async incompleteIdentity => {
      vi.mocked(api.get).mockResolvedValueOnce({ data: incompleteIdentity });
      render(<DashboardOverview />);
      fireEvent.click(await screen.findByRole('button', { name: requestButton }));
      const link = await screen.findByRole('link', { name: 'Add your legal identity in Seller Workspace first.' });
      expect(link.getAttribute('href')).toBe('/dashboard/seller-workspace');
      expect(api.get).toHaveBeenCalledExactlyOnceWith('/seller-workspace/legal-identity');
      expect(api.post).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: acceptButton })).toBeNull();
    });

    it('records explicit addendum acceptance before posting exactly the payout evidence and displays the returned status', async () => {
      let finishAcceptance!: (response: { data: { id: string } }) => void;
      vi.mocked(api.post)
        .mockReturnValueOnce(new Promise(resolve => { finishAcceptance = resolve; }))
        .mockResolvedValueOnce({ data: { status: 'pending' } });
      const accept = await openAddendum();
      fireEvent.click(accept);
      fireEvent.click(accept);
      await waitFor(() => expect(api.post).toHaveBeenCalledExactlyOnceWith('/legal/terms/accept', {
        scope: 'organization', party_id: baseUser.id, context: 'seller', document_kind: 'held_seller',
        terms_version: '1.0', terms_hash_sha256: 'addendum-hash', signer_full_name: 'Seller',
        signer_title: 'Director', business_legal_name: identity.legal_name, jurisdiction: identity.jurisdiction,
        authority_ack: true, ack_box1: true, ack_box2: true, ack_box3: true,
      }));

      finishAcceptance({ data: { id: acceptanceId } });
      expect(await screen.findByText('pending')).toBeTruthy();
      expect(screen.getByText('pending').parentElement?.textContent).toBe('International payout request status pending');
      expect(api.post).toHaveBeenNthCalledWith(2, '/seller/payout-requests', {
        id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i),
        reason: 'Seller outside Stripe-supported countries',
        terms_acceptance_id: acceptanceId,
        identity_event_id: identity.identity_event_id,
        identity_version: identity.version,
      }, { signal: expect.any(AbortSignal) });
      expect(api.post).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('button', { name: requestButton })).toBeNull();
    });

    it.each([
      { failure: new Error('Network failure') },
      { failure: payoutStatusError(500, 'Server error') },
      { failure: payoutStatusError(408, 'Request timed out') },
      { failure: payoutStatusError(425, 'Too early') },
      { failure: payoutStatusError(429, 'Rate limited') },
      { failure: payoutStatusError(401, 'Access token expired'), refresh: true },
    ])('retries the identical payout body with one acceptance after $failure.message', async ({ failure, refresh }) => {
      const sessionToken = (sessionId: string) =>
        `header.${btoa(JSON.stringify({ sub: baseUser.id, session_id: sessionId }))}.signature`;
      if (refresh) useAuthStore.setState({ token: sessionToken('original') });
      vi.mocked(api.post)
        .mockResolvedValueOnce({ data: { id: acceptanceId } })
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce({ data: { status: 'pending' } });
      fireEvent.click(await openAddendum());
      expect((await screen.findByRole('alert')).textContent).toBe('Could not complete your international payout request.');
      const originalBody = vi.mocked(api.post).mock.calls[1][1];

      if (refresh) {
        const refreshedToken = sessionToken('rotated');
        const refreshPost = vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { access_token: refreshedToken } });
        try {
          await act(async () => { expect(await refreshAccessToken()).toBe(refreshedToken); });
        } finally {
          refreshPost.mockRestore();
        }
      }

      const retry = screen.getByRole('button', { name: retryButton });
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(await screen.findByText('pending')).toBeTruthy();
      expect(vi.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([
        '/legal/terms/accept', '/seller/payout-requests', '/seller/payout-requests',
      ]);
      expect(JSON.stringify(vi.mocked(api.post).mock.calls[2][1])).toBe(JSON.stringify(originalBody));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('pending').parentElement?.textContent).toBe('International payout request status pending');
    });

    it.each(['unmount', 'sign-out', 'seller change', 'back/forward cache restore'] as const)(
      'requires a new request after %s',
      async boundary => {
        vi.mocked(api.post)
          .mockResolvedValueOnce({ data: { id: acceptanceId } })
          .mockRejectedValueOnce(new Error('Payout submission failed'));
        fireEvent.click(await openAddendum());
        await screen.findByRole('button', { name: retryButton });
        sellerApi.getSellerPayouts.mockResolvedValueOnce({ data: enabledPayouts });

        if (boundary === 'unmount') {
          cleanup();
          render(<DashboardOverview />);
        } else if (boundary === 'sign-out') {
          authApi.logout.mockResolvedValueOnce(undefined);
          authApi.login.mockResolvedValueOnce({ access_token: 'new-access-token' });
          authApi.getMe.mockResolvedValueOnce(baseUser);
          await act(async () => { await useAuthStore.getState().logout(); });
          await act(async () => { await useAuthStore.getState().login(baseUser.email, 'password'); });
        } else if (boundary === 'seller change') {
          act(() => useAuthStore.setState({ user: { ...baseUser, id: 'another-seller' } }));
        } else {
          const uninstall = installAuthSessionOwnerSignals();
          try {
            act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
          } finally {
            uninstall();
          }
        }

        expect(await screen.findByRole('button', { name: requestButton })).toBeTruthy();
        expect(screen.queryByRole('button', { name: retryButton })).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(api.post).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      { ...enabledPayouts, requests: [{ status: 'pending' }] },
      { ...enabledPayouts, seller_payout_method: 'held' },
      { ...enabledPayouts, request_enabled: false },
    ] as const)('drops the retry and failure after reloading ineligible payout options (%j)', async payouts => {
      vi.mocked(api.post)
        .mockResolvedValueOnce({ data: { id: acceptanceId } })
        .mockRejectedValueOnce(new Error('Response lost after commit'));
      fireEvent.click(await openAddendum());
      await screen.findByRole('button', { name: retryButton });

      sellerApi.getSellerPayouts.mockResolvedValueOnce({ data: { ...payouts, requests: [...payouts.requests] } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload payout options' })); });

      expect(sellerApi.getSellerPayouts).toHaveBeenCalledTimes(2);
      if (payouts.requests.length) expect(screen.getByText('pending')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: retryButton })).toBeNull();
      expect(api.post).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])('keeps the definitive rejection visible after reloading payout options (enabled=%s)', async enabled => {
      sellerApi.getSellerPayouts.mockResolvedValueOnce({ data: { ...enabledPayouts, request_enabled: enabled } });
      vi.mocked(api.post)
        .mockResolvedValueOnce({ data: { id: acceptanceId } })
        .mockRejectedValueOnce(payoutStatusError(409, { code: 'HELD_IDENTITY_CHANGED' }));
      const accept = await openAddendum();
      await act(async () => { fireEvent.click(accept); });

      expect(screen.getByRole('alert').textContent).toBe('Could not complete your international payout request.');
      expect(sellerApi.getSellerPayouts).toHaveBeenCalledTimes(2);
      expect(!!screen.queryByRole('button', { name: requestButton })).toBe(enabled);
      expect(screen.queryByRole('button', { name: retryButton })).toBeNull();
    });

    it('reloads a version change at acceptance and requires fresh acknowledgements', async () => {
      vi.mocked(api.post)
        .mockRejectedValueOnce(payoutStatusError(409, { code: 'TERMS_VERSION_CHANGED' }))
        .mockResolvedValueOnce({ data: { id: acceptanceId } })
        .mockResolvedValueOnce({ data: { status: 'pending' } });
      const accept = await openAddendum();
      const latest = {
        ...terms, terms_version: '1.1', terms_hash_sha256: 'latest-hash',
        checkbox_snapshot: { ...terms.checkbox_snapshot, ack_box1: 'I agree to the updated addendum.' },
      };
      vi.mocked(api.get)
        .mockResolvedValueOnce({ data: terms })
        .mockResolvedValue({ data: latest });
      fireEvent.click(accept);

      expect((await screen.findByRole('alert')).textContent).toBe('The terms were updated. Please review and accept the latest version.');
      expect(await screen.findByRole('checkbox', { name: latest.checkbox_snapshot.ack_box1 })).toBeTruthy();
      expect(accept.hasAttribute('disabled')).toBe(true);
      expect(api.post).toHaveBeenCalledTimes(1);
      for (const label of [...Object.values(latest.checkbox_snapshot), 'I am authorized to bind this business']) {
        const checkbox = screen.getByRole<HTMLInputElement>('checkbox', { name: label });
        expect(checkbox.checked).toBe(false);
        fireEvent.click(checkbox);
      }
      fireEvent.click(accept);
      expect(await screen.findByText('pending')).toBeTruthy();
      expect(api.post).toHaveBeenNthCalledWith(2, '/legal/terms/accept', expect.objectContaining({
        terms_version: latest.terms_version, terms_hash_sha256: latest.terms_hash_sha256,
      }));
    });
  });

  it('starts setup in one click and verifies only the newly scanned secret', async () => {
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    authApi.verify2FASetup.mockResolvedValue({ backup_codes: ['backup-one'] });
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    await screen.findByRole('textbox', { name: '6-digit code' });
    expect(authApi.setup2FA).toHaveBeenCalledWith();
    expect(await screen.findByText('setup-secret')).toBeTruthy();
    expect((await screen.findByRole('img', { name: 'QR code for two-factor authentication setup' })).getAttribute('src'))
      .toMatch(/^data:image\/png;base64,/);
    fireEvent.change(screen.getByRole('textbox', { name: '6-digit code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enable' }));
    await waitFor(() => expect(authApi.verify2FASetup).toHaveBeenCalledWith('123456'));
    expect(await screen.findByRole('heading', { name: 'Backup codes' })).toBeTruthy();
  });

  it('shows the SSO managed message without offering setup', async () => {
    useAuthStore.setState({ user: { ...baseUser, auth_methods: ['magic_link'], primary_auth: 'magic_link', sso_enforced: true } });
    render(<DashboardOverview />);
    expect(await screen.findByText("Two-factor authentication for your account is managed by your organization's single sign-on.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable 2FA' })).toBeNull();

  });

  it('shows the SSO managed message returned by setup', async () => {
    authApi.setup2FA.mockRejectedValueOnce(Object.assign(new AxiosError('SSO'), {
      response: { status: 409, data: { detail: 'two_factor_managed_by_sso' } },
    }));
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    expect(await screen.findByText("Two-factor authentication for your account is managed by your organization's single sign-on.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable 2FA' })).toBeNull();
  });

  it('keeps backup codes copyable until Done, then handles a real 401 refresh', async () => {
    const refreshRequest = vi.spyOn(axios, 'post').mockRejectedValueOnce(Object.assign(new AxiosError('Unauthorized'), {
      response: { status: 401, data: { detail: 'Unauthorized' } },
    }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    useAuthStore.setState({ refreshAuth: realRefreshAuth });
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    authApi.verify2FASetup.mockResolvedValue({ backup_codes: ['backup-one'] });
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    await screen.findByRole('textbox', { name: '6-digit code' });
    fireEvent.change(screen.getByRole('textbox', { name: '6-digit code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enable' }));
    expect(await screen.findByText('backup-one')).toBeTruthy();
    expect(refreshRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy all' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('backup-one'));
    expect(screen.getByText('backup-one')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(refreshRequest).toHaveBeenCalledOnce());
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
    refreshRequest.mockRestore();
  });

  it('keeps backup codes visible during Done and refreshes only once on a double click', async () => {
    let rejectRefresh!: (reason?: unknown) => void;
    refreshAuth.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectRefresh = reject;
    }));
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    authApi.verify2FASetup.mockResolvedValue({ backup_codes: ['backup-one'] });
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    await screen.findByRole('textbox', { name: '6-digit code' });
    fireEvent.change(screen.getByRole('textbox', { name: '6-digit code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enable' }));
    expect(await screen.findByText('backup-one')).toBeTruthy();

    const done = screen.getByRole('button', { name: 'Done' });
    fireEvent.click(done);
    fireEvent.click(done);
    expect(refreshAuth).toHaveBeenCalledOnce();
    expect(done.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('backup-one')).toBeTruthy();

    await act(async () => rejectRefresh(new Error('network unavailable')));
    await waitFor(() => expect(screen.queryByText('backup-one')).toBeNull());
    expect(refreshAuth).toHaveBeenCalledOnce();
  });

  it('cancels enrollment without enabling 2FA', async () => {
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    await screen.findByRole('textbox', { name: '6-digit code' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(authApi.setup2FA).toHaveBeenCalledWith();
    expect(authApi.verify2FASetup).not.toHaveBeenCalled();
    expect(screen.getByText('Enable authenticator-app verification before connecting payouts.')).toBeTruthy();
  });

  it('keeps enrollment visible after an invalid new-secret code without a reauthentication prompt', async () => {
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    authApi.verify2FASetup.mockRejectedValueOnce(Object.assign(new AxiosError('invalid'), {
      response: { status: 400, data: { detail: 'Invalid verification code' } },
    }));
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    fireEvent.change(await screen.findByRole('textbox', { name: '6-digit code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enable' }));
    expect(await screen.findByText("That code didn't match. Enter the newest code from your authenticator app.")).toBeTruthy();
    expect(screen.getByText('setup-secret')).toBeTruthy();
    expect(authApi.verify2FASetup).toHaveBeenCalledExactlyOnceWith('123456');

    expect(screen.queryByRole('dialog', { name: 'Re-authenticate' })).toBeNull();
  });

  it('enables 2FA for a passwordless account without an email challenge', async () => {
    useAuthStore.setState({ user: { ...baseUser, auth_methods: ['magic_link'], primary_auth: 'magic_link' } });
    authApi.setup2FA.mockResolvedValue({ secret: 'setup-secret', qr_uri: 'otpauth://example', expires_in: 600 });
    authApi.verify2FASetup.mockResolvedValue({ backup_codes: ['backup-one'] });
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    expect(screen.queryByRole('dialog', { name: 'Re-authenticate' })).toBeNull();

    expect(authApi.verifyReauthMagicLink).not.toHaveBeenCalled();
    expect(await screen.findByText('setup-secret')).toBeTruthy();
    expect(authApi.setup2FA).toHaveBeenCalledWith();
    fireEvent.change(screen.getByRole('textbox', { name: '6-digit code' }), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enable' }));
    await waitFor(() => expect(authApi.verify2FASetup).toHaveBeenCalledWith('123456'));
    expect(await screen.findByRole('heading', { name: 'Backup codes' })).toBeTruthy();
  });

  it('shows the test-account payout notice alongside listing, sales, and purchase actions', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    connectApi.getConnectStatus.mockRejectedValueOnce(payoutStatusError(403, { code: syntheticPayoutCode }));
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    ordersApi.getMyOrders.mockResolvedValue([buyerOrder]);
    render(<DashboardOverview />);

    const region = await screen.findByRole('region', { name: 'Payout account' });
    expect(within(region).getByRole('status').textContent).toBe(testAccountPayoutMessage);
    expect(screen.getByRole('link', { name: 'View listings' }).getAttribute('href')).toBe('/dashboard/listings');
    expect(screen.getByText('$45.50')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View sales by status' }).getAttribute('href')).toBe('/dashboard/sales?status=all');
    expect(screen.getByText('Climate Dataset')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View all orders' }).getAttribute('href')).toBe('/dashboard/orders');
    expect(screen.queryByText(/couldn't check your payout account|finish payout setup|connect stripe/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /retry|connect stripe/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'contact support' })).toBeNull();
    expect(connectApi.getConnectStatus).toHaveBeenCalledOnce();
    expect(connectApi.getConnectOnboarding).not.toHaveBeenCalled();
  });

  it.each([
    ['transport failure', new Error('private_stripe_error')],
    ['ordinary 403 with the code as text', payoutStatusError(403, syntheticPayoutCode)],
    ['403 with a different structured code', payoutStatusError(403, { code: 'OTHER_DENIAL' })],
    ['503 with the test-account code', payoutStatusError(503, { code: syntheticPayoutCode })],
  ])('keeps stats, listing navigation, and retry for %s', async (_case, failure) => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    connectApi.getConnectStatus.mockRejectedValueOnce(failure)
      .mockResolvedValue({ data: { details_submitted: true, payouts_enabled: false } });
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    render(<DashboardOverview />);
    await screen.findByText("We couldn't check your payout account just now.");
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    expect(screen.queryByText(testAccountPayoutMessage)).toBeNull();
    expect(screen.getByText('$45.50')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View listings' }).getAttribute('href')).toBe('/dashboard/listings');
    expect(screen.queryByText(/private_stripe_error/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    // The successful listings read still supplies the held-listing notice after recovery.
    await screen.findByText('Published listings are not yet purchasable. Finish payout setup to enable sales.');
    expect(screen.getByText('$45.50')).toBeTruthy();
    expect(connectApi.getConnectStatus).toHaveBeenCalledTimes(2);
  });

  it('retries payout status alone and distinguishes an upstream failure from an unconnected account', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    const unconnected = {
      data: { status: 'not_connected', account_id: null, details_submitted: false, payouts_enabled: false },
    };
    let resolveRetry!: (response: typeof unconnected) => void;
    const retry = new Promise<typeof unconnected>(resolve => { resolveRetry = resolve; });
    connectApi.getConnectStatus.mockRejectedValueOnce(new Error('fixture provider failure')).mockReturnValueOnce(retry);
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    ordersApi.getMyOrders.mockResolvedValue([buyerOrder]);
    render(<DashboardOverview />);

    const region = await screen.findByRole('region', { name: 'Payout account' });
    const revenue = screen.getByText('$45.50');
    const listings = screen.getByRole('link', { name: 'View listings' });
    const purchase = screen.getByText('Climate Dataset');
    expect(screen.queryByText(/Finish payout setup to enable sales/)).toBeNull();

    fireEvent.click(within(region).getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('$45.50')).toBe(revenue);
    expect(screen.getByRole('link', { name: 'View listings' })).toBe(listings);
    expect(screen.getByText('Climate Dataset')).toBe(purchase);
    expect(within(region).getByRole('alert')).toBeTruthy();
    const busy = within(region).getByRole<HTMLButtonElement>('button', { name: 'Retrying...' });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);

    await act(async () => resolveRetry(unconnected));
    expect(screen.queryByRole('region', { name: 'Payout account' })).toBeNull();
    expect(screen.getByText(/Finish payout setup to enable sales/)).toBeTruthy();
    expect(connectApi.getConnectStatus).toHaveBeenCalledTimes(2);
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
    expect(sellerApi.getSellerStats).toHaveBeenCalledOnce();
    expect(listingsApi.getMyListings).toHaveBeenCalledOnce();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
    expect(connectApi.getConnectOnboarding).not.toHaveBeenCalled();
  });

  it('clears the test-account notice when a dashboard restart reads unconnected payouts', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    connectApi.getConnectStatus
      .mockRejectedValueOnce(payoutStatusError(403, { code: syntheticPayoutCode }))
      .mockResolvedValueOnce({ data: { details_submitted: false, payouts_enabled: false } });
    sellerApi.getSellerStats.mockRejectedValueOnce(new Error('sales unavailable')).mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    render(<DashboardOverview />);

    await screen.findByText(testAccountPayoutMessage);
    const region = screen.getByRole('region', { name: 'Sales summary and listings' });
    fireEvent.click(within(region).getByRole('button', { name: 'Retry' }));

    await screen.findByText(/Finish payout setup to enable sales/);
    expect(screen.queryByText(testAccountPayoutMessage)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Payout account' })).toBeNull();
    expect(connectApi.getConnectStatus).toHaveBeenCalledTimes(2);
  });

  it.each(['already rendered', 'still pending'])('scopes a test-account denial to its owner when %s', async (timing) => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    const denial = payoutStatusError(403, { code: syntheticPayoutCode });
    let rejectOldRead!: (reason: unknown) => void;
    if (timing === 'still pending') {
      connectApi.getConnectStatus.mockReturnValueOnce(new Promise((_, reject) => { rejectOldRead = reject; }));
    } else {
      connectApi.getConnectStatus.mockRejectedValueOnce(denial);
    }
    connectApi.getConnectStatus.mockResolvedValueOnce({ data: { details_submitted: false, payouts_enabled: false } });
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    render(<DashboardOverview />);

    await waitFor(() => expect(connectApi.getConnectStatus).toHaveBeenCalledOnce());
    if (timing === 'already rendered') await screen.findByText(testAccountPayoutMessage);

    act(() => useAuthStore.setState({ user: { ...baseUser, id: 'user-2', first_name: 'Current seller' } }));
    await screen.findByRole('heading', { name: 'Welcome back, Current seller' });
    if (timing === 'still pending') await act(async () => rejectOldRead(denial));

    expect(screen.queryByText(testAccountPayoutMessage)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Payout account' })).toBeNull();
    expect(screen.getByText(/Finish payout setup to enable sales/)).toBeTruthy();
    expect(connectApi.getConnectStatus).toHaveBeenCalledTimes(2);
  });

  it('shows the entire listings recovery message with separate focusable actions', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { effective_status: 'active', missing_steps: [] }, next_action: null,
    });
    connectApi.getConnectStatus.mockResolvedValue({ data: { details_submitted: true, payouts_enabled: true } });
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockRejectedValueOnce(new Error('fixture listings failure')).mockResolvedValue({ data: [] });
    render(<DashboardOverview />);

    const region = await screen.findByRole('region', { name: 'Sales summary and listings' });
    const recovery = within(region);
    expect(recovery.getByRole('alert').textContent)
      .toBe("We couldn't load your listings just now. Try again, or contact support if it keeps happening.");
    const support = recovery.getByRole('link', { name: 'Contact support' });
    const retry = recovery.getByRole('button', { name: 'Retry' });
    expect(support.getAttribute('href')).toBe('/support');
    expect(region.classList.contains('whitespace-normal')).toBe(true);
    expect(retry.parentElement?.classList.contains('flex-wrap')).toBe(true);
    for (const action of [support, retry]) {
      expect(action.tabIndex).toBe(0);
      action.focus();
      expect(document.activeElement).toBe(action);
    }
    fireEvent.click(retry);
    await screen.findByRole('link', { name: 'View listings' });
    expect(listingsApi.getMyListings).toHaveBeenCalledTimes(2);
  });

  it.each([
    sellerStats,
    {
      ...sellerStats,
      total_sales: 0,
      period_revenue_cents: 2375,
      period_revenue_display: '$23.75',
      pending_fulfillments: 1,
    },
  ])('shows active seller stats with context when Published Listing Purchases is $total_sales', async (stats) => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'active',
        effective_status: 'active',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    connectApi.getConnectStatus.mockResolvedValue({
      data: { details_submitted: true, payouts_enabled: true },
    });
    sellerApi.getSellerStats.mockResolvedValue({
      data: stats,
    });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByText("Here's what's happening with your store today.")).not.toBeNull();
    });

    expect(screen.getByText('12')).not.toBeNull();
    const totalSales = within(screen.getByText('Published Listing Purchases').closest('dl')!);
    expect(totalSales.getByText(String(stats.total_sales))).not.toBeNull();
    expect(totalSales.getByText('Purchases on currently published listings, across all time')).not.toBeNull();
    expect(totalSales.getByRole('link', { name: 'View sales by status' }).getAttribute('href')).toBe('/dashboard/sales?status=all');
    const revenue = within(screen.getByText('Revenue (30 days)').closest('dl')!);
    expect(revenue.getByText(stats.period_revenue_display)).not.toBeNull();
    expect(revenue.getByText('Your share of orders completed in the last 30 days')).not.toBeNull();
    expect(screen.queryByText('Total Revenue')).toBeNull();
    const salesPointer = screen.getByRole('link', { name: 'Sales awaiting delivery' });
    expect(salesPointer.getAttribute('href')).toBe('/dashboard/sales?status=pending_delivery');
    expect(within(salesPointer).getByText(String(stats.pending_fulfillments))).not.toBeNull();
    expect(screen.queryByText('Finish seller setup')).toBeNull();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
    expect(connectApi.getConnectStatus).toHaveBeenCalledOnce();
    expect(sellerApi.getSellerStats).toHaveBeenCalledOnce();
    expect(listingsApi.getMyListings).toHaveBeenCalledOnce();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
    expect(screen.queryByRole('heading', { name: 'Your purchases' })).toBeNull();
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
  });

  it('renders purchases and order rows for an active seller', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'active',
        effective_status: 'active',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    connectApi.getConnectStatus.mockResolvedValue({
      data: { details_submitted: true, payouts_enabled: true },
    });
    sellerApi.getSellerStats.mockResolvedValue({
      data: sellerStats,
    });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });
    ordersApi.getMyOrders.mockResolvedValue([buyerOrder]);

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Your purchases' })).not.toBeNull();
    });

    expect(screen.getByText('Climate Dataset')).not.toBeNull();
    expect(screen.getByText('Fulfilled')).not.toBeNull();
    expect(screen.getByText('$25.00')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'View all orders' }).getAttribute('href')).toBe('/dashboard/orders');
    expect(screen.getByRole('link', { name: 'Sales awaiting delivery' }).getAttribute('href')).toBe('/dashboard/sales?status=pending_delivery');
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
  });

  it('renders purchases for a provisioning seller', async () => {
    ordersApi.getMyOrders.mockResolvedValue([buyerOrder]);

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Your purchases' })).not.toBeNull();
    });

    expect(screen.getByText('Climate Dataset')).not.toBeNull();
    expect(screen.getByText('Finish seller setup')).not.toBeNull();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
  });

  it('renders purchases first and an explicit empty state for a buyer', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'not_requested',
        effective_status: 'not_requested',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    ordersApi.getMyOrders.mockResolvedValue([]);

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Your purchases' })).not.toBeNull();
    });

    expect(screen.getByText("You haven't bought anything yet")).not.toBeNull();
    expect(screen.getByText('Review your purchases here and manage your buyer requests under My Requests.')).toBeTruthy();
    expect(screen.queryByText("Here's what's happening with your store today.")).toBeNull();
    expect(screen.queryByRole('region', { name: 'Payout account' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Sales summary and listings' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'View listings' })).toBeNull();
    expect(screen.queryByText('Published Listing Purchases')).toBeNull();
    expect(screen.queryByText('Total Sales')).toBeNull();
    expect(screen.queryByText('Revenue (30 days)')).toBeNull();
    expect(screen.queryByRole('link', { name: 'View sales by status' })).toBeNull();
    expect(screen.queryByText('Purchases on currently published listings, across all time')).toBeNull();
    expect(screen.queryByText('Your share of orders completed in the last 30 days')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sales awaiting delivery' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Browse data' }).getAttribute('href')).toBe('/find-data');
    expect(screen.getByRole('heading', { name: 'Interested in selling on AI Market?' })).not.toBeNull();
    expect(screen.queryByText('Finish seller setup')).toBeNull();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
    expect(sellerApi.getSellerStats).not.toHaveBeenCalled();
    expect(connectApi.getConnectStatus).not.toHaveBeenCalled();
    expect(listingsApi.getMyListings).not.toHaveBeenCalled();
  });

  it('summarizes recent buyer orders with status and an orders entry point', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'inactive',
        effective_status: 'inactive',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    ordersApi.getMyOrders.mockResolvedValue([buyerOrder]);

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByText('Climate Dataset')).not.toBeNull();
    });

    expect(screen.getByText('Fulfilled')).not.toBeNull();
    expect(screen.getByText('$25.00')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'View all orders' }).getAttribute('href')).toBe('/dashboard/orders');
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
  });

  it('keeps active seller dashboard content when purchases fail to load', async () => {
    const purchaseError = new Error('orders unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'active',
        effective_status: 'active',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    connectApi.getConnectStatus.mockResolvedValue({
      data: { details_submitted: true, payouts_enabled: true },
    });
    sellerApi.getSellerStats.mockResolvedValue({
      data: sellerStats,
    });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });
    ordersApi.getMyOrders.mockRejectedValue(purchaseError);

    render(<DashboardOverview />);

    await waitFor(() => {
      expect(screen.getByText("Here's what's happening with your store today.")).not.toBeNull();
    });

    expect(screen.queryByText('Failed to load dashboard data.')).toBeNull();
    expect(screen.getByText('Total Views')).not.toBeNull();
    expect(screen.getByText('12')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Sales awaiting delivery' }).textContent).toContain('2');
    expect(screen.getByRole('heading', { name: 'Your purchases' })).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Unable to load your purchase history');
    expect(consoleError).toHaveBeenCalledWith('Failed to fetch dashboard purchase data', purchaseError);
  });

  it('renders zero Sales awaiting delivery from the real contract shape', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({
      buyer: { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null },
      seller: {
        persisted_status: 'active',
        effective_status: 'active',
        missing_steps: [],
        reason: null,
      },
      next_action: null,
    });
    connectApi.getConnectStatus.mockResolvedValue({
      data: { details_submitted: true, payouts_enabled: true },
    });
    sellerApi.getSellerStats.mockResolvedValue({
      data: { ...sellerStats, pending_fulfillments: 0 },
    });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });

    render(<DashboardOverview />);

    const salesPointer = await screen.findByRole('link', { name: 'Sales awaiting delivery' });
    expect(salesPointer.getAttribute('href')).toBe('/dashboard/sales?status=pending_delivery');
    expect(salesPointer.textContent).toContain('0');
    const label = within(salesPointer).getByText('Sales awaiting delivery', { selector: 'dt' });
    expect(label.classList.contains('truncate')).toBe(false);
  });
});

describe('dashboard purchase read recovery', () => {
  const unavailable = new Error('purchase GET unavailable');
  const originalAuth = useAuthStore.getState();
  const capability = (status = 'not_requested') => ({
    buyer: { effective_status: 'active', missing_steps: [] },
    seller: { effective_status: status, missing_steps: [] },
    next_action: null,
  });
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const expectOnlyPurchaseRetry = (purchaseCalls: number, sellerCalls = 0) => {
    expect(ordersApi.getMyOrders).toHaveBeenCalledTimes(purchaseCalls);
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
    expect(connectApi.getConnectStatus).toHaveBeenCalledTimes(sellerCalls);
    expect(sellerApi.getSellerStats).toHaveBeenCalledTimes(sellerCalls);
    expect(listingsApi.getMyListings).toHaveBeenCalledTimes(sellerCalls);
    expect(capabilitiesApi.requestSellerCapability).not.toHaveBeenCalled();
    expect(connectApi.getConnectOnboarding).not.toHaveBeenCalled();
    expect(authApi.setup2FA).not.toHaveBeenCalled();
    expect(authApi.verify2FASetup).not.toHaveBeenCalled();
    expect(useAuthStore.getState().refreshAuth).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useAuthStore.setState({
      user: baseUser,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
      pendingTwoFactor: null,
      refreshAuth: vi.fn(),
    });
    capabilitiesApi.getCapabilities.mockResolvedValue(capability());
    ordersApi.getMyOrders.mockRejectedValue(unavailable);
    connectApi.getConnectStatus.mockResolvedValue({ data: { details_submitted: true, payouts_enabled: true } });
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAuthStore.setState(originalAuth);
  });

  it('hides seller assistant instructions for a buyer-only account', async () => {
    render(<DashboardOverview />);
    await screen.findByRole('button', { name: 'Start selling' });
    expect(screen.queryByRole('heading', { name: 'Instruct Your AI' })).toBeNull();
    expect(getSellerPlaybook).not.toHaveBeenCalled();
  });

  it('keeps buyer welcome and selling entry usable and persists the error across a failed read-only retry', async () => {
    render(<DashboardOverview />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Welcome back, Seller' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start selling' }).hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
    const retry = deferred<never>();
    ordersApi.getMyOrders.mockReturnValueOnce(retry.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    const busy = screen.getByRole('button', { name: 'Retrying purchases...' });
    expect(busy.hasAttribute('disabled')).toBe(true);
    fireEvent.click(busy);
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => retry.reject(unavailable));
    expect(await screen.findByRole('button', { name: 'Retry purchases' })).toBeTruthy();
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
    expectOnlyPurchaseRetry(2);
    expect(console.error).toHaveBeenCalledWith('Failed to fetch dashboard purchase data', unavailable);
  });

  it.each(['empty', 'populated'])('clears the error after explicit %s recovery', async (result) => {
    render(<DashboardOverview />);
    await screen.findByRole('alert');
    ordersApi.getMyOrders.mockResolvedValueOnce(result === 'empty' ? [] : [buyerOrder]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    if (result === 'empty') {
      expect(await screen.findByText("You haven't bought anything yet")).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Browse data' }).getAttribute('href')).toBe('/find-data');
    } else {
      expect(await screen.findByText('Climate Dataset')).toBeTruthy();
      expect(screen.getByText('Fulfilled')).toBeTruthy();
      expect(screen.getByText('$25.00')).toBeTruthy();
      expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
    }
    expect(screen.queryByRole('alert')).toBeNull();
    expectOnlyPurchaseRetry(2);
  });

  it.each(['empty', 'populated'])('keeps active seller statistics and notices unchanged during failure and %s recovery', async (result) => {
    capabilitiesApi.getCapabilities.mockResolvedValue(capability('active'));
    connectApi.getConnectStatus.mockResolvedValue({ data: { details_submitted: true, payouts_enabled: false } });
    listingsApi.getMyListings.mockResolvedValue({ data: [{ status: 'published' }] });
    render(<DashboardOverview />);
    await screen.findByRole('alert');
    const views = screen.getByText('12');
    const revenue = screen.getByText('$45.50');
    const notice = screen.getByText('Published listings are not yet purchasable. Finish payout setup to enable sales.');
    const retry = deferred<typeof buyerOrder[]>();
    ordersApi.getMyOrders.mockReturnValueOnce(retry.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    expect(screen.getByText('12')).toBe(views);
    expect(screen.getByText('$45.50')).toBe(revenue);
    expect(screen.getByText(notice.textContent!)).toBe(notice);
    expect(screen.getByRole('link', { name: 'Sales awaiting delivery' }).textContent).toContain('2');
    await act(async () => retry.resolve(result === 'empty' ? [] : [buyerOrder]));
    expect(await screen.findByText(result === 'empty' ? "You haven't bought anything yet" : 'Climate Dataset')).toBeTruthy();
    expect(screen.getByText('12')).toBe(views);
    expect(screen.queryByRole('alert')).toBeNull();
    expectOnlyPurchaseRetry(2, 1);
  });

  it('retains the last purchases when a seller setup refresh fails, then replaces them on recovery', async () => {
    ordersApi.getMyOrders.mockResolvedValueOnce([buyerOrder]);
    capabilitiesApi.requestSellerCapability.mockResolvedValue(capability('provisioning'));
    render(<DashboardOverview />);
    await screen.findByText('Climate Dataset');
    fireEvent.click(screen.getByRole('button', { name: 'Start selling' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Climate Dataset')).toBeTruthy();
    expect(screen.getByText('Showing your last loaded purchases.')).toBeTruthy();
    ordersApi.getMyOrders.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    await screen.findByText("You haven't bought anything yet");
    expect(screen.queryByText('Climate Dataset')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
  });

  it('keeps provisioning setup usable while a purchase read is pending or failed', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({ ...capability('provisioning'), seller: { effective_status: 'provisioning', missing_steps: ['totp_enabled', 'stripe_payouts_live'] } });
    const pending = deferred<never>();
    ordersApi.getMyOrders.mockReturnValueOnce(pending.promise);
    render(<DashboardOverview />);
    expect(await screen.findByRole('button', { name: 'Enable 2FA' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Loading purchases...');
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
    await act(async () => pending.reject(unavailable));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Enable 2FA' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect Stripe' }).hasAttribute('disabled')).toBe(true);
  });

  it.each(['resolve', 'reject'])('ignores an obsolete identity read that later %ss after recovery', async (completion) => {
    const obsolete = deferred<typeof buyerOrder[]>();
    ordersApi.getMyOrders.mockReturnValueOnce(obsolete.promise);
    render(<DashboardOverview />);
    await screen.findByRole('heading', { name: 'Welcome back, Seller' });
    act(() => useAuthStore.setState({ user: { ...baseUser, id: 'user-2', first_name: 'New buyer' } }));
    await screen.findByRole('alert');
    ordersApi.getMyOrders.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    await screen.findByText("You haven't bought anything yet");
    await act(async () => completion === 'resolve' ? obsolete.resolve([buyerOrder]) : obsolete.reject(unavailable));
    expect(screen.queryByText('Climate Dataset')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Welcome back, New buyer' })).toBeTruthy();
  });

  it.each(['resolve', 'reject'])('preserves the current account pending read when an old seller action finishes (%s)', async (completion) => {
    const sellerRequest = deferred<ReturnType<typeof capability>>();
    const currentRead = deferred<typeof buyerOrder[]>();
    capabilitiesApi.requestSellerCapability.mockReturnValueOnce(sellerRequest.promise);
    ordersApi.getMyOrders.mockResolvedValueOnce([]).mockReturnValueOnce(currentRead.promise).mockResolvedValue([]);
    render(<DashboardOverview />);
    await screen.findByText("You haven't bought anything yet");
    fireEvent.click(screen.getByRole('button', { name: 'Start selling' }));
    expect(capabilitiesApi.requestSellerCapability).toHaveBeenCalledOnce();

    act(() => useAuthStore.setState({ user: { ...baseUser, id: 'user-2', first_name: 'Current buyer' } }));
    await screen.findByRole('heading', { name: 'Welcome back, Current buyer' });
    expect(ordersApi.getMyOrders).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toBe('Loading purchases...');
    await act(async () => sellerRequest.resolve(capability()));
    expect(screen.getByRole('status').textContent).toBe('Loading purchases...');

    await act(async () => completion === 'resolve'
      ? currentRead.resolve([{ ...buyerOrder, listing_title: 'Current account purchase' }])
      : currentRead.reject(unavailable));
    if (completion === 'resolve') {
      expect(screen.getByText('Current account purchase')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } else {
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry purchases' }).hasAttribute('disabled')).toBe(false);
    }
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
    expect(ordersApi.getMyOrders).toHaveBeenCalledTimes(2);
    expect(connectApi.getConnectOnboarding).not.toHaveBeenCalled();
    expect(authApi.setup2FA).not.toHaveBeenCalled();
    expect(authApi.verify2FASetup).not.toHaveBeenCalled();
    expect(useAuthStore.getState().refreshAuth).not.toHaveBeenCalled();
  });

  it('clears retained purchases when the account identity changes', async () => {
    ordersApi.getMyOrders.mockResolvedValueOnce([buyerOrder]);
    render(<DashboardOverview />);
    await screen.findByText('Climate Dataset');
    act(() => useAuthStore.setState({ user: { ...baseUser, id: 'user-2' } }));
    await screen.findByRole('alert');
    expect(screen.queryByText('Climate Dataset')).toBeNull();
    expect(screen.queryByText('Showing your last loaded purchases.')).toBeNull();
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
  });

  it('invalidates a pending read on unmount', async () => {
    const obsolete = deferred<typeof buyerOrder[]>();
    ordersApi.getMyOrders.mockReturnValueOnce(obsolete.promise).mockResolvedValue([]);
    const { unmount } = render(<DashboardOverview />);
    await screen.findByRole('heading', { name: 'Welcome back, Seller' });
    unmount();
    render(<DashboardOverview />);
    await screen.findByText("You haven't bought anything yet");
    await act(async () => obsolete.resolve([buyerOrder]));
    expect(screen.queryByText('Climate Dataset')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not start a purchase read when a seller action finishes after unmount', async () => {
    const request = deferred<ReturnType<typeof capability>>();
    ordersApi.getMyOrders.mockResolvedValue([]);
    capabilitiesApi.requestSellerCapability.mockReturnValueOnce(request.promise);
    const { unmount } = render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start selling' }));
    expect(capabilitiesApi.requestSellerCapability).toHaveBeenCalledOnce();
    unmount();
    await act(async () => request.resolve(capability('provisioning')));
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
  });

  it('keeps the current purchase read usable after StrictMode effect replay', async () => {
    const currentRead = deferred<typeof buyerOrder[]>();
    ordersApi.getMyOrders.mockReturnValueOnce(currentRead.promise);
    render(<StrictMode><DashboardOverview /></StrictMode>);
    await screen.findByRole('status');
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('Loading purchases...');
    await act(async () => currentRead.resolve([buyerOrder]));
    expect(screen.getByText('Climate Dataset')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(ordersApi.getMyOrders).toHaveBeenCalledOnce();
  });

  it.each(['resolve', 'reject'])('ignores an older same-user read after a newer retry succeeds (%s)', async (completion) => {
    const obsolete = deferred<typeof buyerOrder[]>();
    ordersApi.getMyOrders.mockReturnValueOnce(obsolete.promise);
    capabilitiesApi.requestSellerCapability.mockResolvedValue(capability('provisioning'));
    render(<DashboardOverview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start selling' }));
    await screen.findByRole('alert');
    ordersApi.getMyOrders.mockResolvedValueOnce([buyerOrder]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry purchases' }));
    await screen.findByText('Climate Dataset');
    await act(async () => completion === 'resolve' ? obsolete.resolve([]) : obsolete.reject(unavailable));
    expect(screen.getByText('Climate Dataset')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText("You haven't bought anything yet")).toBeNull();
  });

  it('preserves the top-three purchase links, amounts and statuses on successful reads', async () => {
    ordersApi.getMyOrders.mockResolvedValue(Array.from({ length: 4 }, (_, i) => ({ ...buyerOrder, id: `order-${i}`, listing_title: `Dataset ${i}` })));
    render(<DashboardOverview />);
    await screen.findByText('Dataset 0');
    for (let i = 0; i < 3; i++) {
      const row = screen.getByRole('link', { name: new RegExp(`Dataset ${i}`) });
      expect(row.getAttribute('href')).toBe(`/dashboard/orders/order-${i}`);
      expect(row.textContent).toContain('$25.00');
      expect(row.textContent).toContain('Fulfilled');
    }
    expect(screen.queryByText('Dataset 3')).toBeNull();
    expect(screen.getByRole('link', { name: 'View all orders' }).getAttribute('href')).toBe('/dashboard/orders');
  });

  it('shows distinct order numbers beside the order date for orders sharing a UUID prefix', async () => {
    ordersApi.getMyOrders.mockResolvedValue([
      { ...buyerOrder, id: '7d662d0e-0000-4000-8000-00000000d1d1', order_number: 'ORD-2026-E2EB01D1', listing_title: 'Prefix A' },
      { ...buyerOrder, id: '7d662d0e-0000-4000-8000-00000000c1c1', order_number: 'ORD-2026-E2EB01C1', listing_title: 'Prefix B' },
      { ...buyerOrder, id: '7d662d0e-0000-4000-8000-00000000b1b1', listing_title: 'Prefix legacy' },
    ]);
    render(<DashboardOverview />);
    await screen.findByText('Prefix A');
    const a = screen.getByRole('link', { name: /Prefix A/ });
    const b = screen.getByRole('link', { name: /Prefix B/ });
    const legacy = screen.getByRole('link', { name: /Prefix legacy/ });
    expect(within(a).getByText('ORD-2026-E2EB01D1')).toBeTruthy();
    expect(within(b).getByText('ORD-2026-E2EB01C1')).toBeTruthy();
    expect(within(legacy).getByText('#7d662d0e')).toBeTruthy();
    expect(a.textContent).not.toContain('#7d662d0e');
    expect(within(a).getByText(/^Ordered /)).toBeTruthy();
  });
});

describe('payout country notice', () => {
  const stripeCountries = 'Stripe pays sellers in the US, Canada, the UK, Switzerland, Norway, Liechtenstein, Australia, Singapore and the European Union.';
  const countriesLine = `${stripeCountries} If your business is registered elsewhere, request an international payout instead.`;
  const countriesSupport = `${stripeCountries} If your business is registered elsewhere, contact support@ai.market.`;
  const paragraph = (text: string) => (_: string, node: Element | null) => node?.tagName === 'P' && node.textContent === text;
  const hongKongRequest = "Stripe can't send payouts from our US account to a Stripe account in Hong Kong. You can request an international payout instead.";
  const hongKongSupport = "Stripe can't send payouts from our US account to a Stripe account in Hong Kong. Contact support@ai.market and we will help you.";
  const country = (code: string | null, support: 'yes' | 'no' | 'unknown') => ({
    country: code,
    supported: support === 'unknown' ? null : support === 'yes',
    support,
    code: support === 'no' ? 'STRIPE_COUNTRY_NOT_SUPPORTED' as const : null,
    action_code: support === 'no' ? 'REQUEST_INTERNATIONAL_PAYOUT' as const : null,
  });
  type Payouts = Awaited<ReturnType<typeof getSellerPayouts>>['data'];
  const payouts = (overrides: Partial<Payouts> = {}): Payouts => ({
    seller_payout_method: 'connect', request_enabled: true, requests: [], ...overrides,
  });
  const notSupported = { payout_country: country('HK', 'no') };

  const asSetupSeller = () => capabilitiesApi.getCapabilities.mockResolvedValue({
    seller: { effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'] },
  });
  const asActiveSeller = () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { effective_status: 'active', missing_steps: [] }, next_action: null });
    connectApi.getConnectStatus.mockResolvedValue({ data: { details_submitted: true, payouts_enabled: true } });
    sellerApi.getSellerStats.mockResolvedValue({ data: sellerStats });
    listingsApi.getMyListings.mockResolvedValue({ data: [] });
  };
  const loadPayouts = async (data: Payouts) => {
    const response = Promise.resolve({ data });
    sellerApi.getSellerPayouts.mockReturnValue(response);
    render(<DashboardOverview />);
    await screen.findByRole('heading', { name: 'Welcome back, Seller' });
    await act(async () => { await response; });
  };

  beforeEach(() => {
    ordersApi.getMyOrders.mockResolvedValue([]);
    useAuthStore.setState({
      user: baseUser, token: 'access-token', isAuthenticated: true, isLoading: false, hydrated: true, pendingTwoFactor: null,
      refreshAuth: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  describe('before and during Stripe setup', () => {
    beforeEach(asSetupSeller);

    it.each([
      ['field missing', {}],
      ['field null', { payout_country: null }],
      ['supported', { payout_country: country('GB', 'yes') }],
      ['unknown', { payout_country: country(null, 'unknown') }],
    ])('shows only the countries line when the country is %s', async (_, overrides) => {
      await loadPayouts(payouts(overrides));
      const section = within(screen.getByRole('region', { name: 'Where Stripe can pay you' }));
      expect(section.getByText((_, node) => node?.tagName === 'P' && node.textContent === countriesLine)).toBeTruthy();
      expect(section.queryByText(/can't send payouts/)).toBeNull();
      const link = section.getByRole('link', { name: 'request an international payout' });
      const button = section.getByRole('button', { name: 'Request international payout' });
      expect(link.getAttribute('href')).toBe(`#${button.id}`);
      expect(button.id).toBe('international-payout-request');
    });

    it('points to support instead of a request when requests are closed', async () => {
      await loadPayouts(payouts({ request_enabled: false }));
      const section = within(screen.getByRole('region', { name: 'Where Stripe can pay you' }));
      const line = section.getByText(paragraph(countriesSupport));
      expect(within(line).getByRole('link', { name: 'support@ai.market' }).getAttribute('href')).toBe('mailto:support@ai.market');
      expect(section.queryByText(/request an international payout/i)).toBeNull();
      expect(section.queryByRole('button', { name: 'Request international payout' })).toBeNull();
    });

    it('points to support when the payout read fails', async () => {
      sellerApi.getSellerPayouts.mockRejectedValue(new Error('payouts unavailable'));
      render(<DashboardOverview />);
      const section = within(await screen.findByRole('region', { name: 'Where Stripe can pay you' }));
      expect(await section.findByText(paragraph(countriesSupport))).toBeTruthy();
      expect(section.queryByText(/request an international payout/i)).toBeNull();
      expect(section.getByRole('button', { name: 'Reload payout options' })).toBeTruthy();
    });

    it('adds no second sentence while the payout read is loading', async () => {
      sellerApi.getSellerPayouts.mockReturnValue(new Promise(() => {}));
      render(<DashboardOverview />);
      const section = within(await screen.findByRole('region', { name: 'Where Stripe can pay you' }));
      expect(section.getByText(paragraph(stripeCountries))).toBeTruthy();
    });

    it('replaces the countries line with the notice and request button', async () => {
      await loadPayouts(payouts(notSupported));
      const section = within(screen.getByRole('region', { name: 'Where Stripe can pay you' }));
      expect(section.getByText(hongKongRequest)).toBeTruthy();
      expect(section.queryByText(/Stripe pays sellers/)).toBeNull();
      expect(section.getByRole('button', { name: 'Request international payout' })).toBeTruthy();
    });

    it('points to support when the request is closed', async () => {
      await loadPayouts(payouts({ ...notSupported, request_enabled: false }));
      const section = within(screen.getByRole('region', { name: 'Where Stripe can pay you' }));
      const notice = section.getByText((_, node) => node?.tagName === 'P' && node.textContent === hongKongSupport);
      expect(within(notice).getByRole('link', { name: 'support@ai.market' }).getAttribute('href')).toBe('mailto:support@ai.market');
      expect(section.queryByRole('button', { name: 'Request international payout' })).toBeNull();
    });

    it.each([
      ['a request is open', payouts({ ...notSupported, requests: [{ status: 'pending' }] })],
      ['a request is open and requests are closed', payouts({ ...notSupported, request_enabled: false, requests: [{ status: 'pending' }] })],
      ['the seller is on international payout', payouts({ ...notSupported, seller_payout_method: 'held' })],
    ])('hides the notice and the second sentence when %s', async (_, data) => {
      await loadPayouts(data);
      const section = within(screen.getByRole('region', { name: 'Where Stripe can pay you' }));
      expect(section.queryByText(/can't send payouts/)).toBeNull();
      expect(section.getByText(paragraph(stripeCountries))).toBeTruthy();
      expect(section.queryByText(/registered elsewhere/)).toBeNull();
      expect(section.queryByRole('button', { name: 'Request international payout' })).toBeNull();
    });

    it('shows the notice again after a declined request', async () => {
      await loadPayouts(payouts({ ...notSupported, requests: [{ status: 'declined' }] }));
      expect(screen.getByText(hongKongRequest)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Request international payout' })).toBeTruthy();
    });
  });

  describe('after Stripe setup', () => {
    beforeEach(asActiveSeller);

    it.each([
      ['field missing', {}],
      ['supported', { payout_country: country('US', 'yes') }],
      ['unknown', { payout_country: country('', 'unknown') }],
      ['the seller is on international payout', { ...notSupported, seller_payout_method: 'held' as const }],
    ])('changes nothing when %s', async (_, overrides) => {
      await loadPayouts(payouts(overrides));
      expect(sellerApi.getSellerPayouts).toHaveBeenCalledOnce();
      expect(screen.queryByRole('region', { name: 'International payout' })).toBeNull();
      expect(screen.queryByText(/international payout/i)).toBeNull();
      expect(screen.queryByText(/Stripe pays sellers/)).toBeNull();
    });

    it.each([
      ['requests are open', true],
      ['requests are closed', false],
    ])('shows an open request status after a reload when %s', async (_, request_enabled) => {
      await loadPayouts(payouts({ ...notSupported, request_enabled, requests: [{ status: 'pending' }] }));
      const region = within(screen.getByRole('region', { name: 'International payout' }));
      expect(region.getByRole('status').textContent).toBe('International payout request status pending');
      expect(region.queryByText(/can't send payouts/)).toBeNull();
      expect(region.queryByRole('button')).toBeNull();
    });

    it('stays silent when the payout read fails', async () => {
      sellerApi.getSellerPayouts.mockRejectedValue(new Error('payouts unavailable'));
      render(<DashboardOverview />);
      await screen.findByRole('link', { name: 'View listings' });
      await waitFor(() => expect(sellerApi.getSellerPayouts).toHaveBeenCalledOnce());
      expect(screen.queryByText(/international payout/i)).toBeNull();
    });

    it.each([
      ['HK', 'Hong Kong'],
      ['CN', 'China'],
      ['JP', 'Japan'],
    ])('names %s and offers the request', async (code, name) => {
      await loadPayouts(payouts({ payout_country: country(code, 'no') }));
      const region = within(screen.getByRole('region', { name: 'International payout' }));
      expect(region.getByText(`Stripe can't send payouts from our US account to a Stripe account in ${name}. You can request an international payout instead.`)).toBeTruthy();
      expect(region.getByText("International payout is for sellers Stripe can't pay. It is paid in USDC on Solana, with a 30-day hold.")).toBeTruthy();
      expect(region.getByRole('button', { name: 'Request international payout' })).toBeTruthy();
    });

    it('points to support when the request is closed', async () => {
      await loadPayouts(payouts({ ...notSupported, request_enabled: false }));
      const region = within(screen.getByRole('region', { name: 'International payout' }));
      expect(region.getByText((_, node) => node?.tagName === 'P' && node.textContent === hongKongSupport)).toBeTruthy();
      expect(region.queryByRole('button')).toBeNull();
    });
  });

  it('never reads or shows the payout country to a buyer', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { effective_status: 'not_requested', missing_steps: [] }, next_action: null });
    sellerApi.getSellerPayouts.mockResolvedValue({ data: payouts(notSupported) });
    render(<DashboardOverview />);
    await screen.findByRole('button', { name: 'Start selling' });
    expect(sellerApi.getSellerPayouts).not.toHaveBeenCalled();
    expect(screen.queryByText(/Hong Kong|can't send payouts/)).toBeNull();
  });
});
