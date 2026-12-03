import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import { getCapabilities } from './capabilities';
import { getPairingCapabilities } from './sellerGateways';
import {
  ANONYMOUS_SESSION_URL,
  createAnonymousSession,
  isGatewayOnboardingQuestion,
  readAnonymousMessageStream,
  sendAnonymousMessage,
} from './anonymousChat';
vi.mock('./capabilities', () => ({ getCapabilities: vi.fn() }));
vi.mock('./sellerGateways', () => ({
  getPairingCapabilities: vi.fn(async () => ({ schema_version: 1, pairing_mode: 'new', onboarding_enabled: true })),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('anonymous chat API lifecycle', () => {
  it('keeps createAnonymousSession backwards compatible when no options are supplied', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ session_id: 'anonymous-session' }),
    } as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);

    await expect(createAnonymousSession()).resolves.toBe('anonymous-session');
    expect(fetchMock).toHaveBeenCalledWith(ANONYMOUS_SESSION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: undefined,
    });
  });

  it('only sends canonical locators with the current marketplace seller bearer on the gateway surface', async () => {
    let activeUser = { id: 'seller', role: 'buyer' };
    vi.mocked(getCapabilities).mockResolvedValue({
      seller: { effective_status: 'active' },
    } as Awaited<ReturnType<typeof getCapabilities>>);
    const getState = useAuthStore.getState;
    vi.spyOn(useAuthStore, 'getState').mockImplementation(() => ({
      ...getState(), user: activeUser as ReturnType<typeof getState>['user'], token: 'fixture',
    }));
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const attempt = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
    const context = {
      page: '/dashboard/gateways/opaque-input',
      gateway_id: '916794C2-F4B4-4BD0-94C9-E6B84DEA1DED',
      attempt_id: attempt,
      listing_id: attempt,
      referrer: 'private form value',
      html: '<div>private reveal</div>',
    };
    const request = { session_id: 'session', message: 'Check my selected gateway files', context, stream: true as const };
    const sellerOptions = { headers: { Authorization: 'Bearer fixture' }, gatewaySellerId: 'seller' };
    await sendAnonymousMessage(request, sellerOptions);
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({
      page: '/dashboard/gateways', attempt_id: attempt, listing_id: attempt,
    });
    vi.mocked(getCapabilities).mockClear();
    vi.mocked(getPairingCapabilities).mockClear();
    await sendAnonymousMessage({ ...request, message: 'Help with my payouts' }, sellerOptions);
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/dashboard' });
    expect(getCapabilities).not.toHaveBeenCalled();
    expect(getPairingCapabilities).not.toHaveBeenCalled();
    await sendAnonymousMessage(request);
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/dashboard' });
    await sendAnonymousMessage({ ...request, context: { ...context, page: '/aim-data' } }, { headers: sellerOptions.headers });
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/aim-data' });
    await sendAnonymousMessage({ ...request, context: { ...context, page: `/dashboard/listings/${attempt}/edit` } }, {
      headers: sellerOptions.headers,
    });
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/dashboard/listings' });
    vi.mocked(getCapabilities).mockResolvedValueOnce({
      seller: { effective_status: 'not_requested' },
    } as Awaited<ReturnType<typeof getCapabilities>>);
    await expect(sendAnonymousMessage(request, sellerOptions)).rejects.toThrow('Seller gateway access is unavailable');
    vi.mocked(getPairingCapabilities).mockResolvedValueOnce({ schema_version: 1, pairing_mode: 'new', onboarding_enabled: false });
    await expect(sendAnonymousMessage(request, sellerOptions)).rejects.toThrow('Seller gateway access is unavailable');
    activeUser = { id: 'other-seller', role: 'seller' };
    await expect(sendAnonymousMessage(request, sellerOptions)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([
    'How do I update my account?',
    'Why is my gateway payout blocked?',
    'Help with gateway billing',
    'Reset my gateway password',
    'Request a gateway refund',
    'Check my gateway support ticket',
    '¿Cómo cambio la contraseña de mi puerta de enlace?',
    '我的网关工单更新了吗？',
    'Where is the checklist for my dataset order?',
  ])('keeps public questions out of the gateway checklist: %s', (message) => {
    expect(isGatewayOnboardingQuestion(message)).toBe(false);
  });

  it('cancels the reader, releases its lock, and removes the abort listener', async () => {
    const reader = {
      read: vi.fn(() => new Promise<ReadableStreamReadResult<Uint8Array>>(() => undefined)),
      cancel: vi.fn(),
      releaseLock: vi.fn(),
    };
    const body = { getReader: () => reader } as unknown as ReadableStream<Uint8Array>;
    const controller = new AbortController();
    const removeAbortListener = vi.spyOn(controller.signal, 'removeEventListener');

    const reading = readAnonymousMessageStream(body, vi.fn(), 45_001, controller.signal);
    expect(reader.read).toHaveBeenCalledTimes(1);
    controller.abort();

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('does not send private context if the account changes during seller admission', async () => {
    let activeUser = { id: 'seller', role: 'seller' };
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const getState = useAuthStore.getState;
    vi.spyOn(useAuthStore, 'getState').mockImplementation(() => ({
      ...getState(), user: activeUser as ReturnType<typeof getState>['user'], token: activeUser.id,
    }));
    let admit!: (value: Awaited<ReturnType<typeof getCapabilities>>) => void;
    vi.mocked(getCapabilities).mockImplementationOnce(() => new Promise(resolve => { admit = resolve; }));
    const turn = sendAnonymousMessage({
      session_id: 'private', message: 'Check my gateway checklist', stream: true,
      context: { page: '/dashboard/gateways', gateway_id: '647e1fc6-0926-4bdf-b564-b8b5a7b3b706' },
    }, { headers: { Authorization: 'Bearer seller' }, gatewaySellerId: 'seller' });
    activeUser = { id: 'replacement', role: 'seller' };
    admit({ seller: { effective_status: 'active' } } as Awaited<ReturnType<typeof getCapabilities>>);
    await expect(turn).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
