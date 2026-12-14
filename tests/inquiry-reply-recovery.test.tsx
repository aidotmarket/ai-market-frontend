// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DetailPage from '@/app/dashboard/inquiries/[id]/page';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { ConversationMessage, User } from '@/types';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));
vi.mock('@/api/auth', () => ({}));

const uuid = (suffix: number) => `0a000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
const buyer = uuid(1), seller = uuid(2), inquiry = uuid(3), otherInquiry = uuid(4);
const originalId = uuid(5), acceptedId = uuid(6);
const when = '2026-12-01T10:00:00Z';
const replyPath = `/conversations/${inquiry}/reply`;
const receiptPath = '/inquiries/command-receipts/lookup';
const raw = 'Synthetic immutable reply';
const mediated = 'Authorized mediated reply';
const response = (data: unknown, status = 200) => ({ status, data });
const receipt = (id = inquiry, messageId = acceptedId) => response({ inquiry_id: id, message_id: messageId });
const ack = (messageId = acceptedId) => response({ success: true, message_id: messageId, filtered: true });
const refused = (status: number, detail?: string) => ({ isAxiosError: true, response: { status, data: { detail } } });
const writes = () => api.post.mock.calls.filter(([path]) => path.endsWith('/reply'));
const lookups = () => api.post.mock.calls.filter(([path]) => path === receiptPath);
const input = () => screen.getByRole<HTMLInputElement>('textbox');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

function auth(id = buyer, token = 'synthetic-token') {
  useAuthStore.setState({
    user: { id, role: id === seller ? 'seller' : 'buyer' } as User,
    token, isAuthenticated: true, isLoading: false, hydrated: true,
  });
}

function message(id = acceptedId, inquiryId = inquiry, role: 'buyer' | 'seller' = 'buyer'): ConversationMessage {
  return { id, inquiry_id: inquiryId, role, content: id === originalId ? 'Earlier reply' : mediated,
    was_filtered: id === acceptedId, created_at: when };
}

function history(id = inquiry, messages = [message(originalId, id)]) {
  const actor = useAuthStore.getState().user?.id;
  return response({
    id, buyer_id: actor === buyer ? buyer : null, seller_id: actor === seller ? seller : null,
    listing_title: 'Synthetic listing', status: 'awaiting_seller', created_at: when, messages,
  });
}

function detailWith(messages: ConversationMessage[]) {
  api.get.mockImplementation((path: string) => Promise.resolve(path.endsWith('/private-history')
    ? response({ attachments: [] }) : history(inquiry, messages)));
}

function route(id = inquiry) {
  return <Suspense fallback="Loading"><DetailPage params={Promise.resolve({ id })} /></Suspense>;
}

async function mount(id = inquiry) {
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(route(id)); });
  return view;
}

async function edit(text: string) {
  await act(async () => { fireEvent.change(input(), { target: { value: text } }); });
}

async function click(name: string) {
  await act(async () => { fireEvent.click(button(name)); });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', 'false');
  vi.stubGlobal('fetch', () => { throw new Error('Network forbidden'); });
  vi.stubGlobal('XMLHttpRequest', class { constructor() { throw new Error('Network forbidden'); } });
  Element.prototype.scrollIntoView = vi.fn();
  sessionStorage.clear();
  localStorage.clear();
  auth();
  api.get.mockReset().mockImplementation((path: string) => Promise.resolve(path.endsWith('/private-history')
    ? response({ attachments: [] }) : history(path.endsWith(otherInquiry) ? otherInquiry : inquiry)));
  api.post.mockReset().mockRejectedValue(new Error('Synthetic connection loss'));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('recovers a lost acknowledgement with a scoped receipt and exact authorized history, preserving independent edits through token rotation', async () => {
  const send = deferred<never>();
  api.post.mockImplementation((path: string) => path === replyPath ? send.promise : Promise.resolve(receipt()));
  await mount();
  await edit(raw);
  await act(async () => {
    const reply = button('Reply');
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.click(reply);
  });
  expect(writes()).toHaveLength(1);
  const [, body, options] = writes()[0];
  expect(body).toEqual({ content: raw, command_key: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(options).toMatchObject({ skipAuthReplay: true, fetchOptions: { cache: 'no-store', redirect: 'error' } });
  expect(lookups()).toHaveLength(0);
  expect(JSON.stringify(sessionStorage)).toContain(body.command_key);
  expect(JSON.stringify(sessionStorage)).not.toContain(raw);
  expect(JSON.stringify(localStorage)).toBe('{}');
  expect(window.location.href).not.toContain(body.command_key);
  await edit('Independent edit');
  detailWith([message(originalId), message()]);
  await act(async () => { useAuthStore.setState({ token: 'rotated-token' }); send.reject(new Error('Offline')); });
  expect(lookups()).toEqual([[receiptPath, { kind: 'reply', inquiry_id: inquiry, command_key: body.command_key },
    expect.objectContaining({ skipAuthReplay: true, signal: expect.any(AbortSignal) })]]);
  expect(screen.getAllByText(mediated)).toHaveLength(1);
  expect(screen.getByText('Messages are mediated for privacy and safety')).toBeTruthy();
  expect(input().value).toBe('Independent edit');
  expect(sessionStorage.length).toBe(0);
  expect(writes()).toHaveLength(1);
});

it.each([
  ['missing', refused(404), false],
  ['foreign inquiry', receipt(otherInquiry), true],
  ['malformed message ID', receipt(inquiry, 'invalid'), true],
  ['stale existing message ID', receipt(inquiry, originalId), true],
  ['wrong role in current history', receipt(), true],
  ['wrong inquiry in message history', receipt(), true],
  ['absent in current history', receipt(), true],
])('keeps a %s receipt/readback visibly unconfirmed', async (scenario, result, resolves) => {
  api.post.mockRejectedValueOnce(new Error('Offline'));
  if (resolves) api.post.mockResolvedValue(result);
  else api.post.mockRejectedValue(result);
  await mount();
  const messages = [message(originalId),
    ...(scenario === 'wrong role in current history' ? [message(acceptedId, inquiry, 'seller')] : []),
    ...(scenario === 'wrong inquiry in message history' ? [message(acceptedId, otherInquiry)] : [])];
  detailWith(messages);
  await edit(raw);
  await click('Reply');
  expect(screen.getByText(/Reply is unconfirmed/)).toBeTruthy();
  expect(input().value).toBe(raw);
  expect(button('Reply').disabled).toBe(true);
  await click('Check reply');
  expect(lookups()).toHaveLength(2);
  expect(writes()).toHaveLength(1);
  expect(sessionStorage.length).toBe(1);
});

it('checks without sending and retries only by deliberate action with identical content and key', async () => {
  api.post.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(refused(404));
  await mount();
  await edit(raw);
  await click('Reply');
  const original = writes()[0][1];
  await edit('Corrected text');
  expect(screen.queryByRole('button', { name: 'Retry original reply' })).toBeNull();
  await act(async () => { fireEvent.keyDown(input(), { key: 'Enter' }); });
  await click('Check reply');
  expect(writes()).toHaveLength(1);
  await edit(raw);
  detailWith([message()]);
  api.post.mockResolvedValueOnce(ack());
  await click('Retry original reply');
  expect(writes().map(([, body]) => body)).toEqual([original, original]);
  // Editing away and back still created a different draft revision.
  expect(input().value).toBe(raw);
  expect(button('Reply').disabled).toBe(false);
});

it.each(['Message held for review. Please revise and try again.', 'Please revise your message and try again.'])(
  'keeps held text editable and gives a corrected command a fresh key (%s)', async (detail) => {
    api.post.mockRejectedValueOnce(refused(422, detail));
    await mount();
    await edit(raw);
    await click('Reply');
    expect(screen.getByRole('alert').textContent).toBe('Please revise your message before sending it again.');
    expect(input().value).toBe(raw);
    expect(lookups()).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
    await edit('Corrected reply');
    api.post.mockResolvedValueOnce(ack());
    detailWith([message()]);
    await click('Reply');
    expect(writes()[1][1].command_key).not.toBe(writes()[0][1].command_key);
    expect(input().value).toBe('');
  },
);

it('restores a pending identifier after reload and confirms by readback without restoring plaintext or resending', async () => {
  const send = deferred<never>();
  api.post.mockReturnValueOnce(send.promise);
  const old = await mount();
  await edit(raw);
  await click('Reply');
  const key = writes()[0][1].command_key;
  old.unmount();
  api.post.mockRejectedValueOnce(refused(404)).mockResolvedValueOnce(receipt());
  await mount();
  expect(lookups()[0][1]).toEqual({ kind: 'reply', inquiry_id: inquiry, command_key: key });
  expect(input().value).toBe('');
  expect(screen.getByText(/Reply is unconfirmed/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry original reply' })).toBeNull();
  await act(async () => { send.reject(new Error('Old completion')); });
  expect(lookups()).toHaveLength(1);
  await edit('Fresh unsent draft');
  detailWith([message()]);
  await click('Check reply');
  expect(input().value).toBe('Fresh unsent draft');
  expect(writes()).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it('invalidates a pending acknowledgement on account changes, including A to B to A', async () => {
  const send = deferred<ReturnType<typeof ack>>();
  api.post.mockReturnValueOnce(send.promise);
  const view = await mount();
  await edit(raw);
  await click('Reply');
  await act(async () => { auth(seller); auth(buyer); });
  await edit('New visit draft');
  await act(async () => { send.resolve(ack()); });
  expect(lookups()).toHaveLength(0);
  expect(input().value).toBe('New visit draft');
  expect(sessionStorage.length).toBe(0);
  view.unmount();
  await mount();
  expect(lookups()).toHaveLength(0);
});

it('fences a late receipt across inquiry navigation and keeps each inquiry separate', async () => {
  const lookup = deferred<ReturnType<typeof receipt>>();
  api.post.mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(lookup.promise);
  const view = await mount();
  await edit(raw);
  await click('Reply');
  await act(async () => { view.rerender(route(otherInquiry)); });
  await edit('Other inquiry draft');
  await act(async () => { lookup.resolve(receipt()); });
  expect(input().value).toBe('Other inquiry draft');
  expect(api.get.mock.calls.filter(([path]) => path === `/conversations/${inquiry}`)).toHaveLength(1);
  expect(button('Reply').disabled).toBe(false);
  await act(async () => { view.rerender(route()); });
  expect(input().value).toBe('');
  expect(screen.getByText(/Reply is unconfirmed/)).toBeTruthy();
  expect(lookups()).toHaveLength(2);
  expect(writes()).toHaveLength(1);
});

it('retires the checkpoint on session invalidation even after leaving the route', async () => {
  const view = await mount();
  await edit(raw);
  await click('Reply');
  view.unmount();
  expect(sessionStorage.length).toBe(1);
  advanceAuthSessionOwner(false);
  expect(sessionStorage.length).toBe(0);
  await mount();
  expect(lookups()).toHaveLength(1);
});

it('blocks a malformed acknowledgement and keeps an accepted acknowledgement pending until its exact readback', async () => {
  api.post.mockResolvedValueOnce(response({ success: true, message_id: 'broken' })).mockResolvedValueOnce(receipt());
  await mount();
  await edit(raw);
  await click('Reply');
  expect(screen.getByText(/Reply is unconfirmed/)).toBeTruthy();
  api.post.mockResolvedValueOnce(ack());
  await click('Retry original reply');
  expect(screen.getByText(/Reply accepted/)).toBeTruthy();
  expect(input().value).toBe(raw);
  detailWith([message()]);
  await click('Check reply');
  expect(input().value).toBe('');
  expect(lookups()).toHaveLength(1);
});

it('reconciles an authorized seller reply against the seller role', async () => {
  auth(seller);
  api.post.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(receipt());
  await mount();
  detailWith([message(acceptedId, inquiry, 'seller')]);
  await edit(raw);
  await click('Reply');
  expect(writes()[0][1]).toEqual({ content: raw, command_key: expect.any(String) });
  expect(screen.getByText(mediated)).toBeTruthy();
  expect(input().value).toBe('');
});

it('continues read-only recovery after the rollout flag is disabled', async () => {
  const view = await mount();
  await edit(raw);
  await click('Reply');
  view.unmount();
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED', 'false');
  await mount();
  await edit(raw);
  expect(screen.getByText(/Reply is unconfirmed/)).toBeTruthy();
  expect(button('Reply').disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Retry original reply' })).toBeNull();
  expect(writes()).toHaveLength(1);
  expect(lookups()).toHaveLength(2);
});

describe.each([false, true])('private history flag %s', (privateHistory) => {
  it.each([undefined, 'true'])('keeps the keyed writer independently gated (%s)', async (keyed) => {
    vi.stubEnv('NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED', keyed);
    vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', String(privateHistory));
    await mount();
    api.post.mockResolvedValueOnce(ack());
    detailWith([message()]);
    await edit(raw);
    await click('Reply');
    expect(writes()).toHaveLength(1);
    expect(writes()[0][1]).toEqual(keyed
      ? { content: raw, command_key: expect.any(String) } : { content: raw, role: 'buyer' });
    expect(lookups()).toHaveLength(0);
    expect(api.get.mock.calls.some(([path]) => path.endsWith('/private-history'))).toBe(privateHistory);
    expect(input().value).toBe('');
  });
});
