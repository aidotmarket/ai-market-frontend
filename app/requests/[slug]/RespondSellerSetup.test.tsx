// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { AxiosError } from 'axios';
import type { CapabilityReadiness, CapabilitySetResponse, CapabilityStatus, CapabilityStep } from '@/api/capabilities';
import DashboardLayout from '@/app/dashboard/layout';
import DashboardOverview from '@/app/dashboard/page';
import SettingsPage from '@/app/dashboard/settings/page';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import { RespondContinuity, type RespondAdmission, type RespondSetupIntent } from '@/lib/continuity/respond';
import { CAPABILITIES_CHANGED_EVENT } from '@/lib/seller-setup-steps';
import { useAuthStore } from '@/store/auth';
import type { DataRequestDetail, DataRequestResponse, User } from '@/types';
import DataRequestDetailClient from './DataRequestDetailClient';

const transport = await vi.hoisted(async () => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test');
  const attempts: string[] = [];
  const block = (name: string) => function refuseTransport() {
    attempts.push(name);
    throw new Error(`Unexpected ${name} transport`);
  };
  vi.stubGlobal('fetch', block('fetch'));
  XMLHttpRequest.prototype.open = block('XHR.open');
  XMLHttpRequest.prototype.send = block('XHR.send');
  vi.stubGlobal('WebSocket', block('WebSocket'));
  const { default: http } = await import('node:http');
  const { default: https } = await import('node:https');
  const { default: net } = await import('node:net');
  http.request = block('http.request');
  http.get = block('http.get');
  https.request = block('https.request');
  https.get = block('https.get');
  net.Socket.prototype.connect = block('socket.connect');
  return { attempts, block };
});

vi.mock('axios', async original => {
  const axios = await original<typeof import('axios')>();
  // Both Axios instances and the top-level refresh request inherit this adapter.
  axios.default.defaults.adapter = transport.block('Axios');
  return axios;
});

async function drainTransportWork() {
  await act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
}

const api = vi.hoisted(() => ({
  getCapabilities: vi.fn(),
  requestSellerCapability: vi.fn(),
  getDataRequest: vi.fn(),
  getDataRequestResponses: vi.fn(),
  getRequestThreadSelector: vi.fn(),
  getRequestThreadMessages: vi.fn(),
  submitDataRequestResponse: vi.fn(),
  getConnectOnboarding: vi.fn(),
  getMyOrders: vi.fn(),
  getMe: vi.fn(),
  setupCompanyAuthenticator: vi.fn(),
  verifyCompanyAuthenticator: vi.fn(),
  setup2FA: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: api.push }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/api/notifications', () => ({
  getCareEmailPreferences: async () => ({ onboarding_activation: false, ongoing_digests: false, transactional_enabled: true }),
}));
vi.mock('@/api/capabilities', () => ({
  getCapabilities: api.getCapabilities, requestSellerCapability: api.requestSellerCapability,
}));
vi.mock('@/api/data-requests', async original => ({
  ...await original<typeof import('@/api/data-requests')>(),
  getDataRequest: api.getDataRequest,
  getDataRequestResponses: api.getDataRequestResponses,
  getRequestThreadSelector: api.getRequestThreadSelector,
  getRequestThreadMessages: api.getRequestThreadMessages,
  submitDataRequestResponse: api.submitDataRequestResponse,
}));
vi.mock('@/api/connect', async original => ({
  ...await original<typeof import('@/api/connect')>(), getConnectOnboarding: api.getConnectOnboarding,
  getConnectStatus: async () => ({ data: { status: 'not_started' } }),
}));
vi.mock('@/api/sellerPlaybook', () => ({ getSellerPlaybook: async () => ({ status: 'not_offered' }) }));
vi.mock('@/api/seller', () => ({ getSellerStats: async () => ({ data: {} }) }));
vi.mock('@/api/listings', () => ({ getMyListings: async () => ({ data: [] }) }));
vi.mock('@/api/sellerWorkspace', async original => ({
  ...await original<typeof import('@/api/sellerWorkspace')>(),
  getSellerWorkspaceCapabilities: async () => null,
}));
vi.mock('@/api/sellerProfile', async original => ({
  ...await original<typeof import('@/api/sellerProfile')>(),
  getSellerPublicProfile: async () => ({ public_display_name: null, show_public_display_name: false }),
}));
vi.mock('@/api/connector-seller-settings', async original => {
  const settings = await original<typeof import('@/api/connector-seller-settings')>();
  return {
    ...settings,
    nativeClient: {
      get: async (path: string) => path === '/seller-workspace/connector-switches'
        ? { status: 200, data: { seller: false, bulk: false, floors: false } }
        : transport.block('native Axios')(),
    },
    readAuthority: async () => ({ version: 0, enabled: false, limits: null, utc_day: '2026-07-01', usage: [] }),
  };
});
vi.mock('@/api/sellerGateways', () => ({ listSellerGateways: async () => [] }));
vi.mock('@/api/orders', () => ({ getMyOrders: api.getMyOrders }));
vi.mock('@/api/auth', async original => ({
  ...await original<typeof import('@/api/auth')>(), getMe: api.getMe, setup2FA: api.setup2FA,
}));
vi.mock('@/api/company-authenticator', async original => ({
  ...await original<typeof import('@/api/company-authenticator')>(),
  setupCompanyAuthenticator: api.setupCompanyAuthenticator, verifyCompanyAuthenticator: api.verifyCompanyAuthenticator,
}));
vi.mock('@/api/connector-oauth', () => ({
  getConnectorStatus: async () => false, getConnectorGrants: async () => [], revokeConnectorGrant: vi.fn(),
}));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,cG5n' } }));

const user: User = {
  id: 'synthetic-supplier', email: 'supplier@example.test', first_name: 'Synthetic', last_name: 'Supplier',
  company_name: 'Synthetic Co', role: 'buyer', status: 'active', created_at: '2026-07-01T00:00:00Z',
  email_verified_at: '2026-07-01T00:00:00Z', totp_enabled: false, auth_methods: ['google'],
  primary_auth: 'google', sso_enforced: true, two_factor_setup_eligible: true,
};
const request: DataRequestDetail = {
  id: '316af13d-59ad-48bb-b910-8da8e70f7740', slug: 'synthetic-data-request',
  title: 'Synthetic data request', description: 'Synthetic data for testing',
  categories: [], urgency: 'normal', price_range_min: null, price_range_max: null, currency: 'USD',
  status: 'open', response_count: 0, buyer_display_name: 'Synthetic Buyer',
  created_at: '2026-07-01T00:00:00Z', published_at: '2026-07-01T00:00:00Z', updated_at: null,
  format_preferences: [], provenance_requirements: null, buyer_id: 'synthetic-buyer',
};
const destination = `/requests/${request.id}`;
const slugPath = `/requests/${request.slug}`;
const securityPath = '/dashboard/settings#security';
const slot = 'ai-market:continuity:synthetic-setup-flow';
const proposal = '  Synthetic dataset with exact Unicode 🧪\n';
const timeline = '  in two weeks  ';
const price = '00125.';
const active: CapabilityReadiness = { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null };
function capabilities(
  persisted_status: CapabilityStatus, effective_status: CapabilityStatus, missing_steps: CapabilityStep[], reason: string | null,
): CapabilitySetResponse {
  return {
    buyer: active, seller: { persisted_status, effective_status, missing_steps, reason },
    next_action: effective_status === 'provisioning' && missing_steps[0]
      ? { capability: 'seller', step: missing_steps[0] } : null,
  };
}
const buyerOnly = capabilities('not_requested', 'not_requested', [], 'not_requested');
const securityRequired = capabilities('provisioning', 'provisioning', ['totp_enabled', 'stripe_payouts_live'], 'readiness_gap');
const stripeOnly = capabilities('provisioning', 'provisioning', ['stripe_payouts_live'], 'readiness_gap');
const realRefreshAuth = useAuthStore.getState().refreshAuth;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const setupButton = () => button('Open seller setup');
const returnLabel = 'Return to your response draft';
const ordinaryLabel = 'Continue setup without draft return';
const edit = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });

function deferredReadiness() {
  let resolve!: (value: CapabilitySetResponse) => void;
  const promise = new Promise<CapabilitySetResponse>(accept => { resolve = accept; });
  return { promise, resolve };
}

function holdSavedQuotes() {
  let resolve!: (value: DataRequestResponse[]) => void;
  const pending = new Promise<DataRequestResponse[]>(accept => { resolve = accept; });
  api.getDataRequestResponses.mockReturnValue(pending);
  return () => resolve([]);
}

// Intercept jsdom's Location implementation while still exercising the public assign call.
function observeFullNavigation() {
  const implementation = Object.getOwnPropertySymbols(window.location).find(symbol => symbol.description === 'impl')!;
  const location = Reflect.get(window.location, implementation) as { assign: (path: string) => void };
  return vi.spyOn(location, 'assign').mockImplementation(() => {});
}

function signIn() {
  advanceAuthSessionOwner(false);
  useAuthStore.setState({ user, token: 'synthetic-signed-in', hydrated: true, isAuthenticated: true });
}

function fixture() {
  const scope = {
    kind: 'respond' as const, resourceId: request.id, destination,
    visitId: 'synthetic-visit', generation: 'synthetic-generation', flowId: 'synthetic-setup-flow',
  };
  const credential = '7c'.repeat(32);
  const key = new Uint8Array(32).fill(61);
  const startedAt = Date.now();
  const listeners = new Set<() => void>();
  let intent: RespondSetupIntent | undefined;
  let nextRoute: string | undefined;
  const prepared = vi.fn((selection: RespondSetupIntent, from: string, to: string) => {
    if (from !== window.location.pathname + window.location.hash) return false;
    intent = selection;
    nextRoute = to;
    return true;
  });
  const abandoned = vi.fn((selection: RespondSetupIntent) => {
    if (selection === intent) {
      intent = undefined;
      nextRoute = undefined;
      listeners.forEach(invalidate => invalidate());
    }
  });
  const setup = (route: string, restoredIntent?: RespondSetupIntent) => {
    let authorizedRoute: string | null = route;
    const binding = useAuthStore.getState();
    const owner = authSessionOwner();
    const grant = {
      status: 'active' as const, scope, credential, accountId: binding.user?.id ?? null,
      sessionGeneration: binding.token ?? 'anonymous', startedAt, expiresAt: startedAt + 60_000, minimumRevision: 0,
    };
    const authority = vi.fn<RespondAdmission['options']['authorization']>(() =>
      authSessionOwner() === owner && useAuthStore.getState().token === binding.token ? grant : { status: 'unavailable' });
    const admission: RespondAdmission = {
      options: { scope, authorization: authority, storage: sessionStorage },
      operation: sessionStorage.getItem(slot) ? 'restore' : 'start', credential, key: key.slice(), authOwner: owner,
      sellerSetup: {
        intent: restoredIntent,
        navigation: {
          prepare: prepared,
          abandon: abandoned,
          isCurrent: (selection, path) => selection === restoredIntent && selection === intent && path === authorizedRoute && nextRoute !== undefined
            && authSessionOwner() === owner && useAuthStore.getState().token === binding.token
            && useAuthStore.getState().user?.id === selection.accountId,
          subscribe(invalidate) {
            listeners.add(invalidate);
            return () => { listeners.delete(invalidate); };
          },
        },
      },
    };
    return {
      admission, authority, grant,
      authorize(route: string | null) {
        authorizedRoute = route;
        listeners.forEach(invalidate => invalidate());
      },
    };
  };
  const shell = (admission: RespondAdmission | null, child: React.ReactNode) =>
    <RespondContinuity.Provider value={admission}>{child}</RespondContinuity.Provider>;
  function detail(admission: RespondAdmission, slug = request.id, initialRequest: ComponentProps<typeof DataRequestDetailClient>['initialRequest'] = request) {
    return shell(admission, <DataRequestDetailClient slug={slug} initialRequest={initialRequest} />);
  }
  async function begin() {
    signIn();
    const source = setup(slugPath);
    const view = render(detail(source.admission, request.slug!));
    if (!screen.queryByRole('textbox', { name: 'Proposal' })) fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    await screen.findByRole('button', { name: 'Open seller setup' });
    return { ...source, view };
  }
  function restore(route: string) {
    expect(nextRoute).toBe(route);
    window.history.replaceState(null, '', route);
    return setup(route, intent);
  }
  return {
    begin, detail, prepared, abandoned, restore, setup,
    pendingRoute: () => nextRoute,
    dashboard: (admission: RespondAdmission | null, child = <DashboardOverview />) =>
      shell(admission, <DashboardLayout>{child}</DashboardLayout>),
    invalidate: () => listeners.forEach(fn => fn()),
  };
}

describe('admitted Respond seller setup return', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.history.replaceState(null, '', slugPath);
    sessionStorage.clear();
    localStorage.clear();
    useAuthStore.setState({ user: null, token: null, hydrated: true, isLoading: false, isAuthenticated: false });
    api.getCapabilities.mockResolvedValue(buyerOnly);
    api.getDataRequest.mockResolvedValue(request);
    api.getDataRequestResponses.mockResolvedValue([]);
    api.getRequestThreadSelector.mockImplementation(async (id: string) => ({
      contract: 'request-thread-v1', request_id: id, side: 'seller', availability: 'off', threads: [],
    }));
    api.getMyOrders.mockResolvedValue([]);
  });

  afterEach(async () => {
    cleanup();
    await drainTransportWork();
    vi.restoreAllMocks();
    useAuthStore.setState({ refreshAuth: realRefreshAuth });
    window.history.replaceState(null, '', '/');
    sessionStorage.clear();
    localStorage.clear();
    expect(transport.attempts).toEqual([]);
  });

  afterAll(async () => {
    await drainTransportWork();
    expect(transport.attempts).toEqual([]);
    console.info(`RespondSellerSetup unexpected transport attempts: ${transport.attempts.length}`);
  });

  it('keeps the same draft through explicit Dashboard, company security replacement and rotated return', async () => {
    const assign = observeFullNavigation();
    const f = fixture();
    const anonymous = render(f.detail(f.setup(slugPath).admission, request.slug!));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    edit('Proposed Price (USD)', price);
    edit('Timeline', timeline);
    expect(api.getCapabilities).not.toHaveBeenCalled();
    anonymous.unmount();

    const { view: source } = await f.begin();
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
    expect(button('Submit Response').disabled).toBe(true);
    const sealed = sessionStorage.getItem(slot);
    fireEvent.click(setupButton());
    expect(api.push).toHaveBeenLastCalledWith('/dashboard');
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    source.unmount();

    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    const start = await screen.findByRole('button', { name: 'Start selling' });
    expect(button(returnLabel)).toBeTruthy();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    api.requestSellerCapability.mockResolvedValue(securityRequired);
    api.getCapabilities.mockResolvedValue(securityRequired);
    fireEvent.click(start);
    const enable = await screen.findByRole('button', { name: 'Enable 2FA' });
    expect(assign).not.toHaveBeenCalled();
    fireEvent.click(enable);
    expect(assign).toHaveBeenCalledExactlyOnceWith(securityPath);
    expect(api.setup2FA).not.toHaveBeenCalled();
    expect(api.setupCompanyAuthenticator).not.toHaveBeenCalled();
    dashboard.unmount();

    advanceAuthSessionOwner(false);
    const replacement = f.restore(securityPath);
    const settings = render(f.dashboard(replacement.admission, <SettingsPage />));
    expect(button(returnLabel)).toBeTruthy();
    expect(screen.queryByText(proposal)).toBeNull();
    api.setupCompanyAuthenticator.mockResolvedValue({ secret: 'SYNTHETICSECRET', qr_uri: 'otpauth://totp/synthetic', expires_in: 60 });
    api.verifyCompanyAuthenticator.mockResolvedValue({ backup_codes: ['synthetic-code'] });
    fireEvent.click(button('Set up company authenticator'));
    const company = await screen.findByRole('region', { name: 'Company authenticator' });
    fireEvent.change(within(company).getByLabelText('Authenticator code'), { target: { value: '123456' } });
    fireEvent.click(within(company).getByRole('button', { name: 'Verify and enable' }));
    const done = await within(company).findByRole('button', { name: 'I saved my backup codes' });
    const owner = authSessionOwner();
    api.getMe.mockResolvedValue({ ...user, totp_enabled: true });
    useAuthStore.setState({ refreshAuth: () => useAuthStore.getState().rotateSession({ access_token: 'synthetic-rotated', token_type: 'bearer' }) });
    await act(async () => fireEvent.click(done));
    expect(authSessionOwner()).toBe(owner);
    expect(useAuthStore.getState().token).toBe('synthetic-rotated');
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(api.push).toHaveBeenCalledExactlyOnceWith('/dashboard');
    api.getCapabilities.mockResolvedValue(stripeOnly);
    settings.rerender(f.dashboard(f.restore(securityPath).admission, <SettingsPage />));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    expect(api.push).toHaveBeenLastCalledWith(destination);
    settings.unmount();

    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(sealed).not.toMatch(/Synthetic dataset|00125\.|two weeks|SYNTHETICSECRET|synthetic-rotated/);
    expect(sessionStorage.length).toBe(1);
    expect(localStorage.length).toBe(0);
    expect(api.getConnectOnboarding).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    const heldReadiness = deferredReadiness();
    api.getCapabilities.mockReturnValue(heldReadiness.promise);
    render(f.detail(f.restore(destination).admission));
    const submit = await screen.findByRole<HTMLButtonElement>('button', { name: 'Submit Response' });
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', price);
    expect(screen.getByRole('textbox', { name: 'Timeline' })).toHaveProperty('value', timeline);
    await act(async () => heldReadiness.resolve(stripeOnly));
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    edit('Proposed Price (USD)', '00125.00');
    api.submitDataRequestResponse.mockImplementation(async (id, command) => ({
      ...command, id: '5942e6a3-4fef-46ee-affe-cc1e671c9f96', request_id: id, responder_id: user.id,
      status: 'submitted', created_at: '2026-07-01T00:00:00Z', updated_at: null,
    }));
    fireEvent.click(submit);
    await screen.findByText('Quote recorded');
    expect(api.submitDataRequestResponse).toHaveBeenCalledExactlyOnceWith(request.id, {
      client_response_id: expect.any(String), proposal: proposal.trim(), proposed_price: 125, proposed_timeline: timeline.trim(),
    }, expect.any(AbortSignal));
    expect(api.requestSellerCapability).toHaveBeenCalledOnce();
  });

  it('reconciles an unconfirmed quote through setup without replaying it or clearing independent edits', async () => {
    signIn();
    api.getCapabilities.mockResolvedValue(stripeOnly);
    const f = fixture();
    const first = render(f.detail(f.setup(slugPath).admission, request.slug!));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    api.submitDataRequestResponse.mockRejectedValue(new Error('Synthetic lost acknowledgement'));
    await waitFor(() => expect(button('Submit Response').disabled).toBe(false));
    fireEvent.click(button('Submit Response'));
    await screen.findByText(/Could not confirm whether your quote was recorded/);
    const command = api.submitDataRequestResponse.mock.calls[0][1];
    edit('Proposal', '  A separate unsent synthetic proposal  ');
    edit('Proposed Price (USD)', price);
    api.getCapabilities.mockResolvedValue(buyerOnly);
    act(() => window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT)));
    await screen.findByRole('button', { name: 'Open seller setup' });
    const finishCheck = holdSavedQuotes();
    fireEvent.click(button('Check saved quotes'));
    expect(setupButton().disabled).toBe(true);
    fireEvent.click(setupButton());
    expect(f.prepared).not.toHaveBeenCalled();
    await act(async () => finishCheck());
    expect(setupButton().disabled).toBe(false);
    fireEvent.click(setupButton());
    first.unmount();
    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    dashboard.unmount();

    api.getDataRequestResponses.mockResolvedValue([{
      ...command, id: '5942e6a3-4fef-46ee-affe-cc1e671c9f96', request_id: request.id, responder_id: user.id,
      proposed_price: null, proposal: 'Mediated synthetic quote', status: 'submitted',
      created_at: '2026-07-01T00:00:00Z', updated_at: null,
    }]);
    render(f.detail(f.restore(destination).admission));
    await screen.findByText('Quote recorded');
    expect(screen.getByText('Mediated synthetic quote')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', '  A separate unsent synthetic proposal  ');
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', price);
    expect(button('Submit Response').disabled).toBe(true);
    expect(api.submitDataRequestResponse).toHaveBeenCalledOnce();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
  });

  it('refreshes admitted readiness after a structured 403 and retains exact input without replay', async () => {
    signIn();
    api.getCapabilities.mockResolvedValue(stripeOnly);
    const submittedPrice = '00125.00';
    const f = fixture();
    const view = render(f.detail(f.setup(slugPath).admission, request.slug!));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    edit('Proposed Price (USD)', submittedPrice);
    edit('Timeline', timeline);
    await waitFor(() => expect(button('Submit Response').disabled).toBe(false));

    const refusal = new AxiosError('Synthetic capability refusal');
    refusal.response = {
      status: 403,
      data: { detail: { error: 'capability_required', capability: 'seller', missing_steps: ['totp_enabled'] } },
    } as NonNullable<AxiosError['response']>;
    let rejectSubmission!: (error: Error) => void;
    api.submitDataRequestResponse.mockReturnValue(new Promise((_resolve, reject) => { rejectSubmission = reject; }));
    fireEvent.click(button('Submit Response'));
    api.getCapabilities.mockResolvedValue(securityRequired);
    act(() => window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT)));
    await screen.findByRole('button', { name: 'Open seller setup' });
    expect(setupButton().disabled).toBe(true);
    fireEvent.click(setupButton());
    expect(f.prepared).not.toHaveBeenCalled();

    api.getCapabilities.mockResolvedValue(stripeOnly);
    await act(async () => window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT)));
    expect(screen.queryByRole('button', { name: 'Open seller setup' })).toBeNull();
    expect(button('Submitting...').disabled).toBe(true);

    const readiness = deferredReadiness();
    const readsBeforeRefusal = api.getCapabilities.mock.calls.length;
    api.getCapabilities.mockReturnValue(readiness.promise);
    await act(async () => rejectSubmission(refusal));
    await waitFor(() => expect(api.getCapabilities.mock.calls.length).toBeGreaterThan(readsBeforeRefusal));
    expect(screen.getByText(/Quote not recorded\. Complete basic seller setup \(two-factor authentication\)/)).toBeTruthy();
    expect(button('Submit Response').disabled).toBe(true);
    await act(async () => readiness.resolve(securityRequired));
    expect(await screen.findByText('Complete basic seller setup to send a quote.')).toBeTruthy();
    expect(button('Submit Response').disabled).toBe(true);
    expect(setupButton().disabled).toBe(false);
    expect(api.submitDataRequestResponse).toHaveBeenCalledExactlyOnceWith(request.id, {
      client_response_id: expect.any(String), proposal: proposal.trim(), proposed_price: 125, proposed_timeline: timeline.trim(),
    }, expect.any(AbortSignal));
    expect(f.prepared).not.toHaveBeenCalled();
    expect(api.push).not.toHaveBeenCalled();

    fireEvent.click(setupButton());
    view.unmount();
    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    dashboard.unmount();
    api.getCapabilities.mockResolvedValue(stripeOnly);
    render(f.detail(f.restore(destination).admission));
    expect(await screen.findByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', submittedPrice);
    expect(screen.getByRole('textbox', { name: 'Timeline' })).toHaveProperty('value', timeline);
    expect(api.submitDataRequestResponse).toHaveBeenCalledOnce();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
  });

  it('returns an opened empty draft from Dashboard while seller setup is still required', async () => {
    const f = fixture();
    const { view } = await f.begin();
    const sealed = sessionStorage.getItem(slot);
    fireEvent.click(setupButton());
    view.unmount();
    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    dashboard.unmount();
    render(f.detail(f.restore(destination).admission));
    await screen.findByText('Complete basic seller setup to send a quote.');
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', '');
    expect(button('Submit Response').disabled).toBe(true);
    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it('keeps sample refusal independent of the signed-in capability read', async () => {
    signIn();
    const sample = { ...request, is_sample: true, response_refusal: 'Cannot respond to this sample request.' };
    api.getDataRequest.mockResolvedValue(sample);
    const f = fixture();
    render(f.detail(f.setup(slugPath).admission, request.slug!, sample));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    expect(await screen.findByText(sample.response_refusal)).toBeTruthy();
    expect(button('Submit Response').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Open seller setup' })).toBeNull();
    expect(api.getCapabilities).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each([
    ['buyer', buyerOnly, 'Complete basic seller setup to send a quote.', false],
    ['provisioning', securityRequired, 'Complete basic seller setup to send a quote.', false],
    ['suspended', capabilities('suspended', 'suspended', [], 'suspended'), 'Seller access is suspended. Your draft is preserved.', false],
    ['active', capabilities('provisioning', 'active', [], null), null, true],
    ['Stripe only', stripeOnly, null, true],
    ['active row with unavailable Stripe signal', capabilities('active', 'provisioning', ['stripe_payouts_live'], 'durable_signal_unavailable'), null, true],
    ['malformed readiness', capabilities('active', 'provisioning', [], 'readiness_gap'), 'Seller readiness could not be checked. Your draft is preserved.', false],
  ] as const)('uses the %s server readiness shape', async (_label, result, message, enabled) => {
    signIn();
    api.getCapabilities.mockResolvedValue(result);
    const f = fixture();
    render(f.detail(f.setup(slugPath).admission, request.slug!));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    if (message) await screen.findByText(message);
    const submit = button('Submit Response');
    await waitFor(() => expect(submit.disabled).toBe(!enabled));
    if (!enabled) fireEvent.submit(submit.form!);
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
  });

  it('withholds on readiness failure and ignores a late result across a token change', async () => {
    const first = deferredReadiness();
    api.getCapabilities.mockReturnValueOnce(first.promise).mockRejectedValue(new Error('Unavailable'));
    signIn();
    const f = fixture();
    const source = f.setup(slugPath);
    // This fixture retains the live grant through rotation. The GET still needs the latest credential.
    source.authority.mockReturnValue(source.grant);
    render(f.detail(source.admission, request.slug!));
    fireEvent.click(await screen.findByRole('button', { name: 'Respond' }));
    edit('Proposal', proposal);
    act(() => useAuthStore.setState({ token: 'synthetic-rotated' }));
    await screen.findByText('Seller readiness could not be checked. Your draft is preserved.');
    await act(async () => first.resolve(stripeOnly));
    expect(button('Submit Response').disabled).toBe(true);
    api.getCapabilities.mockResolvedValue(stripeOnly);
    fireEvent.click(button('Check seller readiness again'));
    await waitFor(() => expect(button('Submit Response').disabled).toBe(false));
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each(['unavailable', 'revoked', 'expired', 'account change'] as const)('fences setup departure when authority changes to %s', async loss => {
    const f = fixture();
    const source = await f.begin();
    edit('Proposal', proposal);
    const sealed = sessionStorage.getItem(slot);
    f.prepared.mockImplementationOnce(() => {
      if (loss === 'account change') useAuthStore.setState({ user: { ...user, id: 'another-synthetic-user' } });
      else source.authority.mockReturnValue({ status: loss });
      return true;
    });
    fireEvent.click(setupButton());
    expect(api.push).not.toHaveBeenCalled();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(slot)).toBe(loss === 'revoked' || loss === 'expired' ? null : sealed);
  });

  it.each(['unavailable', 'revoked', 'expired'] as const)('withdraws Dashboard return on %s and keeps the existing setup controls', async loss => {
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    const dashboard = f.restore('/dashboard');
    render(f.dashboard(dashboard.admission));
    const back = await screen.findByRole('button', { name: returnLabel });
    dashboard.authority.mockReturnValue({ status: loss });
    act(f.invalidate);
    fireEvent.click(back);
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Start selling' })).toBeTruthy();
    expect(api.push).toHaveBeenCalledExactlyOnceWith('/dashboard');
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
  });

  it('checks current setup authority again before full-document company navigation', async () => {
    const assign = observeFullNavigation();
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    render(f.dashboard(dashboard.admission));
    const enable = await screen.findByRole('button', { name: 'Enable 2FA' });
    expect(button(returnLabel)).toBeTruthy();
    dashboard.authority.mockReturnValue({ status: 'unavailable' });
    fireEvent.click(enable);
    expect(assign).not.toHaveBeenCalled();
    expect(f.prepared).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(api.setupCompanyAuthenticator).not.toHaveBeenCalled();
    expect(screen.getByText('Return to your response draft is unavailable.')).toBeTruthy();
    fireEvent.click(button(ordinaryLabel));
    expect(f.abandoned).toHaveBeenCalledOnce();
    expect(f.pendingRoute()).toBeUndefined();
    expect(assign).toHaveBeenCalledExactlyOnceWith(securityPath);
  });

  it.each([
    ['BFCache restore after company navigation', 'Enable 2FA', true],
    ['interrupted client navigation', 'Continue: 2FA', false],
  ] as const)('requires a fresh admission on the departed Dashboard after %s', async (_scenario, action, restoresFromBFCache) => {
    const assign = observeFullNavigation();
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    edit('Proposed Price (USD)', price);
    edit('Timeline', timeline);
    const sealed = sessionStorage.getItem(slot);
    expect(sealed).not.toBeNull();
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem');
    const removeStorage = vi.spyOn(Storage.prototype, 'removeItem');
    fireEvent.click(setupButton());
    view.unmount();

    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    const intent = dashboard.admission.sellerSetup?.intent;
    expect(intent).toBeDefined();
    const layout = render(f.dashboard(dashboard.admission));
    const step = await screen.findByRole('button', { name: action });
    expect(button(returnLabel)).toBeTruthy();
    fireEvent.click(step);
    expect(f.prepared).toHaveBeenLastCalledWith(intent, '/dashboard', securityPath);
    expect(f.prepared).toHaveLastReturnedWith(true);
    if (restoresFromBFCache) {
      expect(assign).toHaveBeenCalledExactlyOnceWith(securityPath);
      expect(api.push).toHaveBeenCalledExactlyOnceWith('/dashboard');
      act(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    } else {
      expect(assign).not.toHaveBeenCalled();
      expect(api.push.mock.calls).toEqual([['/dashboard'], [securityPath]]);
    }
    expect(window.location.pathname + window.location.hash).toBe('/dashboard');
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(f.pendingRoute()).toBe(securityPath);
    assign.mockClear();
    api.push.mockClear();

    act(() => dashboard.authorize('/dashboard'));
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();

    const fresh = f.setup('/dashboard', intent);
    layout.rerender(f.dashboard(fresh.admission));
    const back = await screen.findByRole('button', { name: returnLabel });
    expect(fresh.authority).toHaveBeenCalled();
    expect(f.prepared).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
    expect(api.push).not.toHaveBeenCalled();
    fireEvent.click(back);
    expect(f.prepared).toHaveBeenLastCalledWith(intent, '/dashboard', destination);
    expect(api.push).toHaveBeenCalledExactlyOnceWith(destination);
    layout.unmount();

    render(f.detail(f.restore(destination).admission));
    expect(await screen.findByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', price);
    expect(screen.getByRole('textbox', { name: 'Timeline' })).toHaveProperty('value', timeline);
    expect(button('Submit Response').disabled).toBe(true);
    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(writeStorage.mock.calls.some(([key]) => key === slot)).toBe(false);
    expect(removeStorage.mock.calls.some(([key]) => key === slot)).toBe(false);
    expect(f.abandoned).not.toHaveBeenCalled();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    expect(api.setup2FA).not.toHaveBeenCalled();
    expect(api.setupCompanyAuthenticator).not.toHaveBeenCalled();
    expect(api.verifyCompanyAuthenticator).not.toHaveBeenCalled();
    expect(api.getConnectOnboarding).not.toHaveBeenCalled();
  });

  it.each(['intent withdrawn', 'admission withdrawn'] as const)('uses ordinary company enrollment on the same visit with %s', async withdrawal => {
    const assign = observeFullNavigation();
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    const mounted = render(f.dashboard(dashboard.admission));
    await screen.findByRole('button', { name: returnLabel });
    const admission = withdrawal === 'intent withdrawn'
      ? { ...dashboard.admission, sellerSetup: { ...dashboard.admission.sellerSetup!, intent: undefined } }
      : null;
    mounted.rerender(f.dashboard(admission));
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    expect(assign).toHaveBeenCalledExactlyOnceWith(securityPath);
    expect(f.prepared).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: ordinaryLabel })).toBeNull();
  });

  it('uses ordinary setup on A → B → A with the original admission still mounted', async () => {
    const assign = observeFullNavigation();
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    render(f.dashboard(f.restore('/dashboard').admission));
    await screen.findByRole('button', { name: returnLabel });

    for (const account of [{ ...user, id: 'synthetic-second-account' }, user]) {
      act(() => {
        advanceAuthSessionOwner(false);
        useAuthStore.setState({ user: account, token: 'synthetic-replacement' });
      });
      expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Continue: 2FA' }));
    }
    expect(assign.mock.calls).toEqual([[securityPath], [securityPath]]);
    expect(api.push.mock.calls).toEqual([['/dashboard'], [securityPath], [securityPath]]);
    expect(f.prepared).toHaveBeenCalledOnce();
    expect(f.abandoned).not.toHaveBeenCalled();
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it('requires a new current admission after same-account credential rotation on Dashboard', async () => {
    const assign = observeFullNavigation();
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const mounted = render(f.dashboard(f.restore('/dashboard').admission));
    await screen.findByRole('button', { name: returnLabel });
    act(() => useAuthStore.setState({ token: 'synthetic-rotated' }));
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    expect(assign).not.toHaveBeenCalled();
    expect(button(ordinaryLabel)).toBeTruthy();
    mounted.rerender(f.dashboard(f.restore('/dashboard').admission));
    await screen.findByRole('button', { name: returnLabel });
    expect(screen.queryByRole('button', { name: ordinaryLabel })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Enable 2FA' }));
    expect(assign).toHaveBeenCalledExactlyOnceWith(securityPath);
    expect(f.prepared).toHaveBeenLastCalledWith(expect.anything(), '/dashboard', securityPath);
  });

  it.each([
    ['profile_name', 'Profile name', 'profile'],
    ['company_name', 'Company name', 'company'],
    ['totp_enabled', '2FA', 'security'],
  ] as const)('acknowledges the real %s step and Continue, including within Settings', async (step, label, fragment) => {
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    edit('Proposed Price (USD)', price);
    edit('Timeline', timeline);
    const sealed = sessionStorage.getItem(slot);
    fireEvent.click(setupButton());
    view.unmount();
    useAuthStore.setState({
      user: {
        ...user,
        first_name: fragment === 'profile' ? '' : user.first_name,
        last_name: fragment === 'profile' ? '' : user.last_name,
        company_name: fragment === 'company' ? '' : user.company_name,
      },
    });
    api.getCapabilities.mockResolvedValue(capabilities('provisioning', 'provisioning', [step, 'stripe_payouts_live'], 'readiness_gap'));
    const layout = render(f.dashboard(f.restore('/dashboard').admission));
    const stepPath = `/dashboard/settings#${fragment}`;
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^○.*${label}.*Next$`) }));
    expect(f.prepared).toHaveBeenLastCalledWith(expect.anything(), '/dashboard', stepPath);
    expect(api.push).toHaveBeenLastCalledWith(stepPath);
    const settings = f.restore(stepPath);
    layout.rerender(f.dashboard(settings.admission, <SettingsPage />));
    expect(await screen.findByRole('button', { name: returnLabel })).toBeTruthy();

    const next = {
      profile: { step: 'company_name', label: 'Company name', path: '/dashboard/settings#company' },
      company: { step: 'totp_enabled', label: '2FA', path: securityPath },
      security: { step: 'profile_name', label: 'Profile name', path: '/dashboard/settings#profile' },
    }[fragment] as { step: CapabilityStep; label: string; path: string };
    api.getCapabilities.mockResolvedValue(capabilities('provisioning', 'provisioning', [next.step, 'stripe_payouts_live'], 'readiness_gap'));
    act(() => window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT)));
    api.push.mockImplementationOnce(path => window.history.pushState(null, '', path));
    fireEvent.click(await screen.findByRole('button', { name: `Continue: ${next.label}` }));
    expect(f.prepared).toHaveBeenLastCalledWith(expect.anything(), stepPath, next.path);
    expect(api.push).toHaveBeenLastCalledWith(next.path);
    expect(window.location.pathname + window.location.hash).toBe(next.path);
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    act(() => settings.authorize(next.path));
    expect(button(returnLabel)).toBeTruthy();

    for (const [direction, here] of [['back', stepPath], ['forward', next.path]] as const) {
      act(() => settings.authorize(null));
      await act(async () => {
        const traversed = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
        window.history[direction]();
        await traversed;
      });
      expect(window.location.pathname + window.location.hash).toBe(here);
      expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
      act(() => settings.authorize(here));
      expect(button(returnLabel)).toBeTruthy();
    }

    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    expect(f.prepared).toHaveBeenLastCalledWith(expect.anything(), next.path, destination);
    expect(api.push.mock.calls).toEqual([['/dashboard'], [stepPath], [next.path], [destination]]);
    layout.unmount();

    render(f.detail(f.restore(destination).admission));
    expect(await screen.findByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', price);
    expect(screen.getByRole('textbox', { name: 'Timeline' })).toHaveProperty('value', timeline);
    expect(button('Submit Response').disabled).toBe(true);
    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
    expect(api.setupCompanyAuthenticator).not.toHaveBeenCalled();
  });

  it('requires an ordinary setup choice if authority is lost after acknowledging a progress step', async () => {
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    const sealed = sessionStorage.getItem(slot);
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    const layout = render(f.dashboard(dashboard.admission));
    const prepare = f.prepared.getMockImplementation()!;
    f.prepared.mockImplementationOnce((intent, from, to) => {
      const acknowledged = prepare(intent, from, to);
      dashboard.authority.mockReturnValue({ status: 'unavailable' });
      return acknowledged;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Continue: 2FA' }));
    expect(f.pendingRoute()).toBe(securityPath);
    expect(api.push).toHaveBeenCalledExactlyOnceWith('/dashboard');
    expect(screen.getByText('Return to your response draft is unavailable.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    fireEvent.click(button(ordinaryLabel));
    expect(f.pendingRoute()).toBeUndefined();
    expect(f.prepared).toHaveBeenCalledTimes(2);
    expect(api.push).toHaveBeenLastCalledWith(securityPath);

    window.history.replaceState(null, '', securityPath);
    layout.rerender(f.dashboard(f.setup(securityPath).admission, <SettingsPage />));
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(api.requestSellerCapability).not.toHaveBeenCalled();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it('clears a stale fallback notice when authority recovers on the same visit', async () => {
    const f = fixture();
    const { view } = await f.begin();
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    render(f.dashboard(dashboard.admission));
    const step = await screen.findByRole('button', { name: 'Continue: 2FA' });
    dashboard.authority.mockReturnValue({ status: 'unavailable' });
    fireEvent.click(step);
    expect(button(ordinaryLabel)).toBeTruthy();
    dashboard.authority.mockReturnValue(dashboard.grant);
    act(f.invalidate);
    expect(button(returnLabel)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ordinaryLabel })).toBeNull();
    fireEvent.click(step);
    expect(f.abandoned).not.toHaveBeenCalled();
    expect(api.push).toHaveBeenLastCalledWith(securityPath);
  });

  it('reports a thrown abandon, fences the old intent and still supports ordinary setup', async () => {
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    const sealed = sessionStorage.getItem(slot);
    fireEvent.click(setupButton());
    view.unmount();
    api.getCapabilities.mockResolvedValue(securityRequired);
    const dashboard = f.restore('/dashboard');
    const layout = render(f.dashboard(dashboard.admission));
    const step = await screen.findByRole('button', { name: 'Continue: 2FA' });
    dashboard.authority.mockReturnValue({ status: 'unavailable' });
    f.abandoned.mockImplementationOnce(() => { throw new Error('Synthetic abandon failure'); });
    fireEvent.click(step);
    fireEvent.click(button(ordinaryLabel));
    expect(screen.getByText('Draft return could not be cleared. You can continue seller setup.')).toBeTruthy();
    expect(api.push).toHaveBeenCalledExactlyOnceWith('/dashboard');
    dashboard.authority.mockReturnValue(dashboard.grant);
    act(f.invalidate);
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();

    fireEvent.click(button(ordinaryLabel));
    expect(api.push).toHaveBeenLastCalledWith(securityPath);
    window.history.replaceState(null, '', securityPath);
    const stale = f.setup(securityPath, dashboard.admission.sellerSetup!.intent);
    layout.rerender(f.dashboard(stale.admission, <SettingsPage />));
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue: 2FA' }));
    expect(api.push.mock.calls).toEqual([['/dashboard'], [securityPath], [securityPath]]);
    expect(f.prepared).toHaveBeenCalledOnce();
    expect(f.abandoned).toHaveBeenCalledOnce();
    layout.unmount();

    window.history.replaceState(null, '', destination);
    const staleReturn = f.setup(destination, dashboard.admission.sellerSetup!.intent);
    await act(async () => { render(f.detail(staleReturn.admission)); });
    expect(await screen.findByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
    expect(sessionStorage.getItem(slot)).toBe(sealed);
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each(['transient failure', '403 denial'] as const)('handles a %s after editing the returned draft', async failure => {
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    fireEvent.click(setupButton());
    view.unmount();
    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    dashboard.unmount();
    render(f.detail(f.restore(destination).admission));
    await screen.findByRole('textbox', { name: 'Proposal' });
    edit('Proposed Price (USD)', price);
    const editedSeal = sessionStorage.getItem(slot);
    const denied = failure === '403 denial';
    const error = new AxiosError('Synthetic detail reload failure');
    if (denied) error.response = { status: 403 } as NonNullable<AxiosError['response']>;
    api.getDataRequest.mockRejectedValue(error);
    act(() => useAuthStore.setState({ user: { ...user } }));
    await screen.findByRole('heading', { name: denied ? 'Request not found' : 'Request could not be loaded' });
    expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
    api.getDataRequest.mockResolvedValue(request);
    if (denied) {
      act(() => useAuthStore.setState({ user: { ...user } }));
      await screen.findByText('Draft recovery is unavailable for this visit.');
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
    } else {
      fireEvent.click(button('Retry'));
      expect(await screen.findByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', proposal);
      expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', price);
      expect(button('Submit Response').disabled).toBe(true);
    }
    expect(sessionStorage.getItem(slot)).toBe(editedSeal);
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each(['no new grant', 'wrong revision', 'wrong route', 'request owner'] as const)('withholds replacement readback for %s', async denial => {
    const f = fixture();
    const { view } = await f.begin();
    edit('Proposal', proposal);
    fireEvent.click(setupButton());
    view.unmount();
    const dashboard = render(f.dashboard(f.restore('/dashboard').admission));
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    dashboard.unmount();

    const replacement = f.restore(destination);
    if (denial === 'no new grant') replacement.authority.mockReturnValue({ status: 'unavailable' });
    if (denial === 'wrong revision') replacement.admission.sellerSetup!.intent!.revision++;
    if (denial === 'wrong route') window.history.replaceState(null, '', slugPath);
    if (denial === 'request owner') api.getDataRequest.mockResolvedValue({ ...request, buyer_id: user.id });
    await act(async () => { render(f.detail(replacement.admission)); });
    expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
    expect(api.submitDataRequestResponse).not.toHaveBeenCalled();
  });
});
