import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANONYMOUS_SESSION_URL,
  createAnonymousSession,
  readAnonymousMessageStream,
  sendAnonymousMessage,
} from './anonymousChat';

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

  it('only sends canonical locators with a bearer on the gateway surface', async () => {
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
    const request = { session_id: 'session', message: 'Help', context, stream: true as const };
    await sendAnonymousMessage(request, { headers: { Authorization: 'Bearer fixture' } });
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({
      page: '/dashboard/gateways', attempt_id: attempt,
    });
    await sendAnonymousMessage(request);
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/dashboard/gateways' });
    await sendAnonymousMessage({ ...request, context: { page: '/aim-data', attempt_id: attempt } }, {
      headers: { Authorization: 'Bearer fixture' },
    });
    expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)).context).toEqual({ page: '/aim-data' });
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
});
