// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import { sessionCsrf } from '@/lib/session-csrf';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import type { User } from '@/types';
import { getPreference, getThreads, getThread, replyToThread, setPreference, closeThread, blockAgent } from '@/api/seller-questions';
import AgentQuestions from './AgentQuestions';

vi.mock('@/api/conversations', () => ({ getMyConversations: vi.fn().mockResolvedValue([]) }));

const created = '2026-12-01T10:00:00Z';
const user = { id: '00000000-0000-4000-8000-000000000001', role: 'seller', status: 'active', email_verified_at: created } as User;
const token = 'seller-test-token';
const provenance_class = 'untrusted_agent_origin';
const summary = {
  thread_id: '00000000-0000-4000-8000-000000000002',
  listing_id: '00000000-0000-4000-8000-000000000003',
  listing_revision: '2.1', mediation_state: 'pending', provenance_class,
  agent_label: 'unverified agent', updated_at: created,
  principal_id: '00000000-0000-4000-8000-000000000004', warnings: [provenance_class],
};
const latest_message = { author_role: 'agent', body_sanitized: 'Does the data cover weekends?' };
const item = { ...summary, latest_message };
const inbox = { threads: [item], cursor: 'opaque_cursor=', has_more: false };
const message = {
  ...latest_message, id: '00000000-0000-4000-8000-000000000005',
  template_id: 'availability_check', provenance_class, created_at: created,
};
const history = { ...summary, messages: [message] };
const receipt = {
  mode: 'seller_relay', thread_id: summary.thread_id, message_id: '00000000-0000-4000-8000-000000000006',
  listing_revision: summary.listing_revision, mediation_state: 'answered',
};
const closed = { ...summary, mediation_state: 'closed' };
const blocked = { principal_id: summary.principal_id };
const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const respond = (data: unknown, status = 200) => fetch.mockResolvedValueOnce(Response.json(data, { status }));
const signal = new AbortController().signal;
const prefix = '/api/v1/provisional/seller';
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string | RegExp) => fireEvent.click(button(name));
const writes = () => fetch.mock.calls.filter(([, init]) => init.method !== 'GET');
const payload = (index: number) => JSON.parse(writes()[index][1].body as string);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_RELAY_UI_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_AGENTS_UI_ENABLED', 'false');
  vi.stubGlobal('fetch', fetch.mockReset());
  useAuthStore.setState({ user, token, hydrated: true, isAuthenticated: true, isLoading: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function open() {
  respond({ opt_in: false });
  respond(inbox);
  respond(history);
  render(<AgentQuestions />);
  fireEvent.click(await screen.findByRole('button', { name: /View question/ }));
  return await screen.findByRole('textbox') as HTMLTextAreaElement;
}

it.each([undefined, 'false', 'TRUE', ' true', '1'])('leaves buyer inquiries alone with switch %s', async value => {
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_RELAY_UI_ENABLED', value);
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_AGENTS_UI_ENABLED', 'true');
  vi.resetModules();
  const Page = (await import('./page')).default;
  const store = (await import('@/store/auth')).useAuthStore;
  store.setState({ user, token, hydrated: true, isAuthenticated: true, isLoading: false });
  render(<Page />);
  await screen.findByText('No inquiries yet');
  expect(screen.queryByText('Questions from AI agents')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['buyer', 'admin', 'model_provider'] as const)('rejects %s before rendering or fetching', async role => {
  useAuthStore.setState({ user: { ...user, role } });
  expect(render(<AgentQuestions />).container.textContent).toBe('');
  await expect(getPreference(signal)).rejects.toBe('error');
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the seven seller routes with native authorization, no caching and CSRF on every write', async () => {
  respond({ opt_in: false });
  respond({ opt_in: true });
  respond(inbox);
  respond(history);
  respond(receipt);
  respond(closed);
  respond(blocked);
  expect(await getPreference(signal)).toBe(false);
  expect(await setPreference(true, signal)).toBe(true);
  const { threads: [row], next } = await getThreads('abc-_=+', signal);
  expect(next).toBeNull();
  expect(row.title).toBeNull();
  expect((await getThread(row, signal)).messages[0].author).toBe('agent');
  expect((await replyToThread(row, 'Yes.', 'Key-1_', signal)).message).toBe(receipt.message_id);
  expect((await closeThread(row, signal)).state).toBe('closed');
  await blockAgent(row, signal);
  const path = '/threads/' + summary.thread_id;
  const routes = [
    ['GET', '/relay-preference'], ['PUT', '/relay-preference', { opt_in: true }],
    ['GET', '/threads?limit=20&cursor=abc-_%3D%2B'], ['GET', path],
    ['POST', path + '/reply', { body: 'Yes.', idempotency_key: 'Key-1_' }],
    ['POST', path + '/close'], ['POST', '/block-principal', blocked],
  ];
  expect(fetch).toHaveBeenCalledTimes(routes.length);
  routes.forEach(([method, path, body], index) => {
    const [url, init] = fetch.mock.calls[index];
    expect(url.endsWith(prefix + path)).toBe(true);
    expect(init).toMatchObject({ method, credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(init.headers).toEqual({
      Authorization: 'Bearer ' + token,
      ...(method !== 'GET' && { 'X-CSRF-Token': sessionCsrf(token) }),
      ...(body && { 'Content-Type': 'application/json' }),
    });
    expect(init.body).toBe(body ? JSON.stringify(body) : undefined);
  });
});

it('rejects malformed or mismatched server data without exposing it', async () => {
  for (const bad of [
    { ...inbox, cursor: null, has_more: true }, { ...inbox, threads: [item, item] },
    ...[{ thread_id: 'bad' }, { principal_id: null }, { listing_revision: 'bad value' },
      { provenance_class: 'trusted' }, { warnings: [] }, { updated_at: 'yesterday' },
      { mediation_state: 'other' }, { latest_message: { ...latest_message, author_role: 'admin' } },
    ].map(patch => ({ ...inbox, threads: [{ ...item, ...patch }] })),
  ]) {
    respond(bad);
    await expect(getThreads(null, signal)).rejects.toBe('error');
  }
  respond({ opt_in: 'false' });
  await expect(getPreference(signal)).rejects.toBe('error');
  respond(inbox);
  const row = (await getThreads(null, signal)).threads[0];
  respond({ ...history, principal_id: summary.listing_id });
  await expect(getThread(row, signal)).rejects.toBe('error');
  respond({ ...history, messages: [{ ...message, provenance_class: 'trusted' }] });
  await expect(getThread(row, signal)).rejects.toBe('error');
  respond({ ...receipt, thread_id: summary.listing_id });
  await expect(replyToThread(row, 'Yes.', 'abc', signal)).rejects.toBe('unknown');
  respond({ ...blocked, principal_id: summary.listing_id });
  await expect(blockAgent(row, signal)).rejects.toBe('unknown');
  respond({ opt_in: false });
  await expect(setPreference(true, signal)).rejects.toBe('unknown');
});

it('keeps the inbox usable but offers no toggle when preference GET returns 404', async () => {
  respond({ detail: 'Not Found' }, 404);
  respond(inbox);
  render(<AgentQuestions />);
  await screen.findByText('This setting is not available right now.');
  await screen.findByText('View question');
  expect(screen.queryByRole('button', { name: /Turn/ })).toBeNull();
  expect(writes()).toHaveLength(0);
});

it('uses the returned setting and confirms opt-out before closing questions', async () => {
  respond({ opt_in: false });
  respond(inbox);
  render(<AgentQuestions />);
  await screen.findByText('Questions are off');
  respond({ opt_in: true });
  respond(inbox);
  click('Turn on questions');
  await screen.findByText('Questions are on');
  await waitFor(() => expect(button('Turn off questions').disabled).toBe(false));
  click('Turn off questions');
  expect(screen.getByText(/closes all open questions/)).toBeTruthy();
  expect(document.activeElement).toBe(button('Cancel'));
  click('Cancel');
  expect(writes()).toHaveLength(1);
  click('Turn off questions');
  respond({ opt_in: false });
  respond({ threads: [], has_more: false, cursor: null });
  click('Confirm turn off questions');
  await screen.findByText('No questions from AI agents yet.');
  expect(payload(1)).toEqual({ opt_in: false });
  expect(fetch).toHaveBeenCalledTimes(6);
});

it('renders hostile previews and both authors as inert text, with warnings and exact badges', async () => {
  const hostile = '<img src=x> https://example.test/\u202eabc\u0000end';
  const preview = { ...latest_message, body_sanitized: hostile };
  respond({ opt_in: true });
  respond({ ...inbox, threads: [
    { ...item, agent_label: 'unknown', title: '<script>\u2066title', latest_message: preview },
    { ...item, thread_id: receipt.message_id, agent_label: 'agent with verified payer', slug: 'other-listing' },
  ] });
  respond({ ...history, agent_label: 'unknown', messages: [
    { ...message, ...preview }, { ...message, id: receipt.message_id, author_role: 'seller', template_id: null, body_sanitized: 'Yes.' },
  ] });
  const { container } = render(<AgentQuestions />);
  await screen.findByText('Unverified agent');
  expect(screen.getByText('Agent with verified payer')).toBeTruthy();
  expect(screen.getByText('other-listing')).toBeTruthy();
  click(/Unverified agent/);
  await screen.findByText('You');
  expect(screen.getAllByText('Untrusted agent content. Check it before acting.')).toHaveLength(3);
  expect(screen.getAllByText('<img src=x> https://example.test/ abc end')).toHaveLength(2);
  expect(container.querySelector('img, script, a')).toBeNull();
  expect(container.textContent).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  expect(container.textContent).not.toContain(summary.principal_id);
  expect(container.textContent).not.toMatch(/provisional|principal|relay|mediation/i);
});

it('limits replies to 500 characters and keeps one key per unchanged draft after an unknown result', async () => {
  const input = await open();
  expect(screen.getByText(/Web addresses and contact details/)).toBeTruthy();
  fireEvent.change(input, { target: { value: '💬'.repeat(500) } });
  expect(screen.getByText('500 of 500 characters')).toBeTruthy();
  fireEvent.change(input, { target: { value: 'x'.repeat(501) } });
  expect(input.value).toBe('💬'.repeat(500));
  fireEvent.change(input, { target: { value: 'Yes.' } });
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  respond(inbox);
  click('Send reply');
  await screen.findByText(/couldn’t confirm/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  expect(writes()).toHaveLength(1);
  expect(input.value).toBe('Yes.');
  expect(payload(0).idempotency_key).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
  respond({ detail: { code: 'relay_conflict' } }, 409);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/question or listing may have changed/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  expect(payload(1)).toEqual(payload(0));
  expect(input.value).toBe('Yes.');
  fireEvent.change(input, { target: { value: 'No.' } });
  respond(receipt);
  respond({ ...inbox, threads: [{ ...item, mediation_state: 'answered' }] });
  click('Send reply');
  await screen.findByText('Reply sent.');
  expect(payload(2).idempotency_key).not.toBe(payload(1).idempotency_key);
  expect(payload(2).body).toBe('No.');
  expect(screen.queryByRole('textbox')).toBeNull();
  await screen.findByText('Replied');
  expect(writes()).toHaveLength(3);
});

it.each([
  [404, /no longer available/], [409, /may have changed/], [422, /couldn’t accept/],
  [429, /Too many requests/], [503, /temporarily unavailable/],
] as const)('keeps the reply and shows a safe message on %i', async (status, copy) => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'My draft' } });
  respond({ detail: { code: 'server-only' } }, status);
  respond(inbox);
  click('Send reply');
  await screen.findByText(copy);
  expect(input.value).toBe('My draft');
  expect(document.body.textContent).not.toContain('server-only');
  expect(writes()).toHaveLength(1);
});

it.each([
  ['Close question', closed, 'Question closed.', /no longer be able to reply/],
  ['Block agent', blocked, 'Agent blocked.', /can’t unblock/],
] as const)('confirms %s and reloads the list from the server', async (label, response, success, warning) => {
  await open();
  click(label);
  expect(screen.getByText(warning)).toBeTruthy();
  fireEvent.keyDown(button('Cancel'), { key: 'Escape' });
  expect(document.activeElement).toBe(button(label));
  expect(writes()).toHaveLength(0);
  click(label);
  respond(response);
  respond({ ...inbox, threads: [{ ...item, mediation_state: 'blocked' }] });
  click('Confirm ' + label.toLowerCase());
  await screen.findByText(success);
  await screen.findByText('Blocked');
  expect(writes()).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('pages with opaque cursors and only permits replies to a pending question', async () => {
  respond({ opt_in: true });
  respond({ ...inbox, has_more: true });
  render(<AgentQuestions />);
  await screen.findByText('View question');
  respond({ ...inbox, threads: [{ ...item, mediation_state: 'closed' }] });
  click('Next');
  await screen.findByText('Closed');
  expect(fetch.mock.calls[2][0]).toContain('cursor=opaque_cursor%3D');
  expect(button('Next').disabled).toBe(true);
  respond({ ...closed, messages: [message] });
  click(/View question/);
  await screen.findByText('Question history');
  await screen.findByText('Block agent');
  expect(screen.queryByRole('textbox')).toBeNull();
  respond(inbox);
  click('Previous');
  await screen.findByText('Awaiting your reply');
  expect(screen.queryByText('Question history')).toBeNull();
});

it('drops stale reads and clears a draft on session change', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'private draft' } });
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send reply');
  await act(async () => { useAuthStore.setState({ user: { ...user, role: 'buyer' }, token: 'new-token' }); });
  await act(async () => finish(Response.json(receipt)));
  expect(screen.queryByText('Questions from AI agents')).toBeNull();
  expect(document.body.textContent).not.toContain('private draft');
  expect(fetch).toHaveBeenCalledTimes(4);
  useAuthStore.setState({ user, token });
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const read = getPreference(signal);
  advanceAuthSessionOwner(false);
  finish(Response.json({ opt_in: true }));
  await expect(read).rejects.toBe('error');
});
