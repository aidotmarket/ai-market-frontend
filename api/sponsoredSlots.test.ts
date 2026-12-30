import { afterEach, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { getSponsoredBooking, getSponsoredBookings, reportSponsoredEvent } from './sponsoredSlots';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(['list', 'detail'])('discards a late booking %s response after the session is retired', async read => {
  const seller = 'seller';
  useAuthStore.setState({
    user: { id: seller } as User, isAuthenticated: true,
    token: `e30.${btoa(JSON.stringify({ sub: seller }))}.fixture`,
  });
  const booking = { seller_id: seller, booking_id: 'booking' };
  vi.stubGlobal('fetch', async () => {
    advanceAuthSessionOwner(false);
    return Response.json(read === 'list' ? [booking] : booking);
  });
  const response = read === 'list'
    ? getSponsoredBookings(seller)
    : getSponsoredBooking(seller, booking.booking_id, new AbortController().signal);
  await expect(response).rejects.toThrow('Authentication operation superseded');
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
