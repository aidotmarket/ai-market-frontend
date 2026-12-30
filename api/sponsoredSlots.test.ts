import { afterEach, expect, it, vi } from 'vitest';
import { reportSponsoredEvent } from './sponsoredSlots';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('skips attribution when disabled', async () => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', undefined);
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  await reportSponsoredEvent('token', 'click');
  expect(send).not.toHaveBeenCalled();
});

it('sends one credentialed click without refreshing or replaying a rejected event', async () => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  const send = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', send);
  await expect(reportSponsoredEvent('token', 'click')).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
  const request = send.mock.calls[0][0];
  expect(new URL(request.url).pathname).toBe('/api/v1/sponsored-slots/events');
  expect(request.method).toBe('POST');
  expect(request.credentials).toBe('include');
  expect(request.keepalive).toBe(true);
  expect(request.cache).toBe('no-store');
  expect(await request.json()).toEqual({ serve_token: 'token', kind: 'click' });
});
