import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshAccessToken } from './client';
import { getConversation } from './conversations';
import { lookupInquiryReply, writeInquiryReply } from './inquiry-reply-command';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

const buyer = '00000000-0000-4000-8000-000000000001';
const seller = '00000000-0000-4000-8000-000000000002';
const inquiry = '00000000-0000-4000-8000-000000000003';
const key = '00000000-0000-4000-8000-000000000004';
const message = '00000000-0000-4000-8000-000000000005';
const token = (sub: string, jti: string) => `e30.${btoa(JSON.stringify({ sub, jti }))}.synthetic`;
const scope = { actor: buyer, isCurrent: () => true };
const fetchTransport = vi.fn<(request: Request) => Promise<Response>>();

beforeEach(() => {
  advanceAuthSessionOwner(false);
  useAuthStore.setState({
    user: { id: buyer, role: 'buyer' } as User,
    token: token(buyer, 'initial'), isAuthenticated: true, isLoading: false, hydrated: true,
  });
  fetchTransport.mockReset().mockImplementation(async (request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/reply')) return Response.json({ success: true, message_id: message, filtered: false });
    if (path.endsWith('/lookup')) return Response.json({ inquiry_id: inquiry, message_id: message });
    return Response.json({ id: inquiry, buyer_id: buyer, seller_id: seller, messages: [] });
  });
  vi.stubGlobal('fetch', fetchTransport);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function holdRefresh() {
  const { promise, resolve } = deferred<{ data: { access_token: string } }>();
  const post = vi.spyOn(axios, 'post').mockReturnValue(promise);
  return { flight: refreshAccessToken(), resolve, post };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it.each([buyer, seller])('binds writer, lookup and authorized history to the final bearer after refresh (%s)', async (subject) => {
  const { flight, resolve, post } = holdRefresh();
  const { signal } = new AbortController();
  const requests = Promise.allSettled([
    writeInquiryReply(inquiry, key, 'Synthetic reply', scope, signal),
    lookupInquiryReply(inquiry, key, scope, signal),
    getConversation(inquiry, signal, scope),
  ]);
  expect(fetchTransport).not.toHaveBeenCalled();
  const fresh = token(subject, 'rotated');
  resolve({ data: { access_token: fresh } });
  await flight;
  const results = await requests;
  expect(useAuthStore.getState().user?.id).toBe(buyer);
  expect(post).toHaveBeenCalledOnce();
  if (subject === seller) {
    expect(fetchTransport).not.toHaveBeenCalled();
    expect(results).toMatchObject([
      { status: 'fulfilled', value: { kind: 'uncertain' } },
      { status: 'fulfilled', value: { kind: 'unavailable' } },
      { status: 'rejected' },
    ]);
  } else {
    expect(fetchTransport).toHaveBeenCalledTimes(3);
    for (const [request] of fetchTransport.mock.calls) {
      expect(request.headers.get('Authorization')).toBe(`Bearer ${fresh}`);
      expect(request.cache).toBe('no-store');
    }
    expect(results).toMatchObject([
      { status: 'fulfilled', value: { kind: 'accepted', messageId: message } },
      { status: 'fulfilled', value: { kind: 'found', messageId: message } },
      { status: 'fulfilled', value: { id: inquiry } },
    ]);
  }
});

it('drops queued dispatch when the inquiry changes during a same-account rotation', async () => {
  const { flight, resolve } = holdRefresh();
  let current = true;
  const request = writeInquiryReply(inquiry, key, 'Synthetic reply',
    { actor: buyer, isCurrent: () => current }, new AbortController().signal);
  current = false;
  resolve({ data: { access_token: token(buyer, 'rotated') } });
  await flight;
  await expect(request).resolves.toEqual({ kind: 'uncertain' });
  expect(fetchTransport).not.toHaveBeenCalled();
});

it('does not deliver history after the bearer changes to another actor during readback', async () => {
  const { promise, resolve } = deferred<Response>();
  fetchTransport.mockReturnValueOnce(promise);
  const request = getConversation(inquiry, new AbortController().signal, scope);
  expect(fetchTransport).toHaveBeenCalledOnce();
  useAuthStore.setState({ token: token(seller, 'replacement') });
  resolve(Response.json({ id: inquiry, buyer_id: buyer, seller_id: seller, messages: [] }));
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
});
