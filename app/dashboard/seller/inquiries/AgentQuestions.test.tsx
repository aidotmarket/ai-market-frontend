// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import { sessionCsrf } from '@/lib/session-csrf';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { accessToken, refreshWith, rotationCases } from '@/tests/fixtures/agent-session';
import type { User } from '@/types';
import { getPreference, getThreads, getThread, replyToThread, reportThread, setPreference, closeThread, blockAgent } from '@/api/seller-questions';
import AgentQuestions from './AgentQuestions';

vi.mock('@/api/conversations', () => ({ getMyConversations: vi.fn().mockResolvedValue([]) }));

const created = '2026-12-01T10:00:00Z';
const user = { id: '00000000-0000-4000-8000-000000000001', role: 'seller', status: 'active', email_verified_at: created } as User;
const token = accessToken(user.id);
const rotated = accessToken(user.id, 'session-1', 'rotated');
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
const report = { thread_id: summary.thread_id, reported: true, reference: 'T-2027-000123' };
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function openHistory(thread: typeof history & { reported?: boolean } = history) {
  respond({ opt_in: false });
  respond({ ...inbox, threads: [{ ...item, mediation_state: thread.mediation_state }] });
  respond(thread);
  render(<AgentQuestions />);
  fireEvent.click(await screen.findByRole('button', { name: /View question/ }));
  await screen.findByText('Question history');
}

async function open(thread = history) {
  await openHistory(thread);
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

it('uses the eight seller routes with native authorization, no caching and CSRF on every write', async () => {
  respond({ opt_in: false });
  respond({ opt_in: true });
  respond(inbox);
  respond(history);
  respond(receipt);
  respond(closed);
  respond(blocked);
  respond(report);
  expect(await getPreference(signal)).toBe(false);
  expect(await setPreference(true, signal)).toBe(true);
  const { threads: [row], next } = await getThreads('abc-_=+', signal);
  expect(next).toBeNull();
  expect(row.title).toBeNull();
  expect(await getThread(row, signal)).toMatchObject({ reported: false, messages: [{ author: 'agent' }] });
  expect((await replyToThread(row, 'Yes.', 'Key-1_', signal)).message).toBe(receipt.message_id);
  expect((await closeThread(row, signal)).state).toBe('closed');
  await blockAgent(row, signal);
  expect(await reportThread(row, 'spam', signal)).toBe(report.reference);
  const path = '/threads/' + summary.thread_id;
  const routes = [
    ['GET', '/relay-preference'], ['PUT', '/relay-preference', { opt_in: true }],
    ['GET', '/threads?limit=20&cursor=abc-_%3D%2B'], ['GET', path],
    ['POST', path + '/reply', { body: 'Yes.', idempotency_key: 'Key-1_' }],
    ['POST', path + '/close'], ['POST', '/block-principal', blocked],
    ['POST', path + '/report', { reason: 'spam' }],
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
      { mediation_state: 'other' }, { latest_message: { ...latest_message, body_sanitized: null } },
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
  for (const reported of [null, 'false', 1]) {
    respond({ ...history, reported });
    await expect(getThread(row, signal)).rejects.toBe('error');
  }
  for (const bad of [
    { thread_id: summary.listing_id }, { reported: false }, { reference: 'T-2027-12345' },
    { reference: 'T-2027-000123<script>' }, { reference: null },
  ]) {
    respond({ ...report, ...bad });
    await expect(reportThread(row, 'other', signal)).rejects.toBe('unknown');
  }
  respond({ ...receipt, thread_id: summary.listing_id });
  await expect(replyToThread(row, 'Yes.', 'abc', signal)).rejects.toBe('unknown');
  respond({ ...blocked, principal_id: summary.listing_id });
  await expect(blockAgent(row, signal)).rejects.toBe('unknown');
  respond({ opt_in: false });
  await expect(setPreference(true, signal)).rejects.toBe('unknown');
});

it('explains the verified email requirement without signing out or fetching', () => {
  useAuthStore.setState({ user: { ...user, email_verified_at: null } });
  const { container } = render(<AgentQuestions />);
  expect(container.querySelector('section')?.textContent).toBe('Questions from AI agents require a verified email address.');
  expect(screen.queryByRole('button')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('shows one unavailable message when both routes return 404', async () => {
  respond({}, 404);
  respond({}, 404);
  const { container } = render(<AgentQuestions />);
  const copy = 'Questions from AI agents are not available right now.';
  await screen.findByText(copy);
  expect(container.querySelectorAll('p')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([401, 403])('offers sign-in with a return to the seller inbox on %i', async status => {
  respond({}, status);
  respond({}, status);
  const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockResolvedValue(undefined);
  const assign = vi.fn();
  vi.stubGlobal('window', Object.create(window, { location: { value: { assign } } }));
  try {
    render(<AgentQuestions />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/login?redirect=%2Fdashboard%2Fseller%2Finquiries'));
    expect(logout).toHaveBeenCalledOnce();
    expect(!!screen.queryByText('Try again')).toBe(status === 401);
  } finally {
    logout.mockRestore();
    vi.unstubAllGlobals();
  }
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
  const answered = { ...item, thread_id: receipt.message_id, mediation_state: 'answered' };
  const mixed = { ...inbox, threads: [item, answered] };
  respond({ opt_in: false });
  respond(mixed);
  render(<AgentQuestions />);
  await screen.findByText('Questions are off');
  respond({ opt_in: true });
  respond(mixed);
  click('Turn on questions');
  await screen.findByText('Questions are on');
  await waitFor(() => expect(button('Turn off questions').disabled).toBe(false));
  click('Turn off questions');
  expect(screen.getByText(/waiting for your reply will close/).textContent).toContain('new questions or follow-ups');
  expect(document.activeElement).toBe(button('Cancel'));
  click('Cancel');
  expect(writes()).toHaveLength(1);
  click('Turn off questions');
  respond({ opt_in: false });
  respond({ ...mixed, threads: [{ ...item, mediation_state: 'closed' }, answered] });
  click('Confirm turn off questions');
  await screen.findByText('Closed');
  expect(screen.getByText('Replied')).toBeTruthy();
  expect(screen.getByText(/waiting for your reply have been closed/).textContent).toContain('new questions or follow-ups');
  expect(payload(1)).toEqual({ opt_in: false });
  expect(fetch).toHaveBeenCalledTimes(6);
});

it('renders hostile previews and both authors as inert text, with warnings and exact badges', async () => {
  const hostile = '<img src=x> https://example.test/\u202eabc\u0000end';
  const preview = { ...latest_message, body_sanitized: hostile };
  respond({ opt_in: true });
  respond({ ...inbox, threads: [
    { ...item, agent_label: 'unknown', listing_title: '<script>\u2066title', latest_message: preview },
    { ...item, thread_id: receipt.message_id, agent_label: 'agent with verified payer', listing_slug: 'other-listing' },
  ] });
  respond({ ...history, agent_label: 'unknown', messages: [
    { ...message, ...preview }, { ...message, id: receipt.message_id, author_role: 'seller', template_id: null, body_sanitized: 'Yes.' },
  ] });
  const { container } = render(<AgentQuestions />);
  await screen.findByText('Unverified agent');
  expect(screen.getByText('Agent with verified payer')).toBeTruthy();
  expect(screen.getByText('other-listing')).toBeTruthy();
  const first = button('View question 1 <script> title Awaiting your reply');
  expect(first.contains(screen.getByText('<img src=x> https://example.test/ abc end'))).toBe(false);
  expect(first.contains(screen.getAllByText('Untrusted agent content. Check it before acting.')[0])).toBe(false);
  fireEvent.click(first);
  await screen.findByText('You');
  expect(screen.getAllByText('Untrusted agent content. Check it before acting.')).toHaveLength(3);
  expect(screen.getAllByText('<img src=x> https://example.test/ abc end')).toHaveLength(2);
  expect(container.querySelector('img, script, a')).toBeNull();
  expect(container.textContent).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  expect(container.textContent).not.toContain(summary.principal_id);
  expect(container.textContent).not.toMatch(/provisional|principal|relay|mediation/i);
});

it('uses only listing fields and labels system and unknown messages individually', async () => {
  const facts = { author_role: 'system_facts', body_sanitized: 'Updated yesterday' };
  const other = { author_role: 'admin', body_sanitized: 'x'.repeat(500) };
  respond({ opt_in: true });
  respond({ ...inbox, threads: [
    { ...item, title: 'Alias', slug: 'alias', latest_message: facts },
    { ...item, thread_id: receipt.message_id, listing_title: 'Sales', latest_message: other },
  ] });
  respond({ ...history, messages: [message, { ...message, ...facts, id: receipt.message_id },
    { ...message, ...other, id: summary.listing_id }] });
  render(<AgentQuestions />);
  await screen.findByText('Listing question');
  expect(screen.queryByText(/alias/i)).toBeNull();
  expect(screen.getByText('ai.market')).toBeTruthy();
  expect(screen.getByText('Unknown sender')).toBeTruthy();
  expect(button('View question 2 Sales Awaiting your reply').closest('li')?.textContent).toContain(other.body_sanitized);
  click('View question 1 Listing question Awaiting your reply');
  await screen.findByText('Question history');
  await screen.findByRole('textbox');
  expect(screen.getAllByText('ai.market')).toHaveLength(2);
  expect(screen.getAllByText('Unknown sender')).toHaveLength(2);
  expect(screen.getByText('AI agent')).toBeTruthy();
});

it('limits replies to 500 characters and keeps one key per unchanged draft after an unknown result', async () => {
  const input = await open();
  expect(screen.getByText(/Web addresses and contact details/)).toBeTruthy();
  fireEvent.change(input, { target: { value: '💬'.repeat(500) } });
  expect(screen.getByText('500 of 500 characters')).toBeTruthy();
  fireEvent.change(input, { target: { value: 'x'.repeat(501) } });
  expect(input.value).toBe('💬'.repeat(500));
  expect(screen.getByText(/text was too long/)).toBeTruthy();
  fireEvent.change(input, { target: { value: 'Yes.' } });
  expect(screen.queryByText(/text was too long/)).toBeNull();
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  respond(history);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/couldn’t confirm/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  expect(writes()).toHaveLength(1);
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Yes.');
  expect(payload(0).idempotency_key).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
  respond({ detail: { code: 'relay_conflict' } }, 409);
  respond(history);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/question or listing may have changed/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  expect(payload(1)).toEqual(payload(0));
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Yes.');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'No.' } });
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

it('waits for the new question in history after a delivered reply loses its response', async () => {
  const input = await open();
  const body = '  Yes.\n';
  fireEvent.change(input, { target: { value: body } });
  const followup = { author_role: 'agent', body_sanitized: 'Does that include holidays?' };
  const updated_at = '2026-12-01T10:03:00Z';
  const latest = { ...inbox, threads: [{ ...item, updated_at, latest_message: followup }] };
  const refreshed = { ...history, updated_at, messages: [
    message, { ...message, id: receipt.message_id, author_role: 'seller', body_sanitized: body },
    { ...message, ...followup, id: summary.listing_id, created_at: updated_at },
  ] };
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  respond(latest);
  click('Send reply');
  await screen.findByText(followup.body_sanitized);
  expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull();
  expect(screen.getByText('Your draft')).toBeTruthy();
  await act(async () => finish(Response.json(refreshed)));
  expect(screen.getAllByText(followup.body_sanitized)).toHaveLength(2);
  expect(screen.getByRole('textbox')).toHaveProperty('value', body);
  expect(screen.getByText(/Your earlier reply was delivered/)).toBeTruthy();
  expect(button('Send reply').disabled).toBe(true);
  click('Send reply');
  expect(writes()).toHaveLength(1);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Only weekends.' } });
  respond({ ...receipt, message_id: summary.principal_id });
  respond({ ...inbox, threads: [{ ...item, mediation_state: 'answered' }] });
  click('Send reply');
  await screen.findByText('Reply sent.');
  expect(payload(1).idempotency_key).not.toBe(payload(0).idempotency_key);
  expect(payload(1).body).toBe('Only weekends.');
});

it('reloads history for a pending replay whose message was missing from the last read', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Yes.' } });
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  respond(history);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/couldn’t confirm/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));

  // The first write commits after the read, then the agent asks again.
  const answer = { ...message, id: receipt.message_id, author_role: 'seller', body_sanitized: 'Yes.' };
  const followup = { ...message, id: summary.listing_id, body_sanitized: 'Even on holidays?' };
  respond({ ...receipt, mediation_state: 'pending' });
  respond({ ...history, messages: [message, answer, followup] });
  respond({ ...inbox, threads: [{ ...item, latest_message: followup }] });
  click('Send reply');
  await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(8));
  expect(payload(1)).toEqual(payload(0));
  expect(screen.queryByText('Reply sent.')).toBeNull();
  await screen.findByText(/Your earlier reply was delivered/);
  await waitFor(() => expect(screen.getAllByText(followup.body_sanitized)).toHaveLength(2));
  expect(button('Send reply').disabled).toBe(true);
});

it('recognizes a delivered reply without a follow-up and keeps the draft', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Yes.' } });
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  const answer = { ...message, id: receipt.message_id, author_role: 'seller', body_sanitized: 'Yes.' };
  respond({ ...history, mediation_state: 'answered', messages: [message, answer] });
  respond({ ...inbox, threads: [{ ...item, mediation_state: 'answered', latest_message: answer }] });
  click('Send reply');
  await screen.findByText('Your earlier reply was delivered.');
  expect(screen.getByText('Your draft')).toBeTruthy();
  expect(screen.queryByText('Send reply')).toBeNull();
  expect(screen.queryByText('Reply sent.')).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('retries an undelivered reply despite identical earlier text and rejects a pending replay of the old message', async () => {
  const answer = { ...message, id: receipt.message_id, author_role: 'seller', body_sanitized: 'Yes.' };
  const earlier = { ...history, messages: [message, answer, { ...message, id: summary.listing_id }] };
  const input = await open(earlier);
  fireEvent.change(input, { target: { value: 'Yes.' } });
  fetch.mockRejectedValueOnce(new Error('Lost response'));
  respond(earlier);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/couldn’t confirm/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  respond({ ...receipt, mediation_state: 'pending' });
  respond(earlier);
  respond(inbox);
  click('Send reply');
  await screen.findByText(/Your earlier reply was delivered/);
  expect(payload(1)).toEqual(payload(0));
  expect(screen.queryByText('Reply sent.')).toBeNull();
  expect(await screen.findByRole('button', { name: 'Send reply' })).toHaveProperty('disabled', true);
});

it.each(['Close question', 'Block agent'])('guards the draft on a failed %s and a failed history reload', async action => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'My draft' } });
  click(action);
  respond({}, 422);
  respond({}, 500);
  respond(inbox);
  click('Confirm ' + action.toLowerCase());
  await screen.findByText('Try again');
  expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull();
  expect(screen.getByText('My draft')).toBeTruthy();
  const copy = action === 'Block agent' ? 'We couldn’t block this agent. Please contact support.'
    : 'We couldn’t close this question. Please try again.';
  expect(screen.getByText(copy)).toBeTruthy();
  expect(document.body.textContent).not.toContain('contact details');
  respond(history);
  click('Try again');
  expect(await screen.findByRole('textbox')).toHaveProperty('value', 'My draft');
  expect(screen.getByText(copy)).toBeTruthy();
});

it.each([401, 403])('offers sign-in after a refused reply with status %i', async status => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'My draft' } });
  respond({}, status);
  if (status === 403) {
    respond(history);
    respond(inbox);
  }
  click('Send reply');
  await screen.findByRole('button', { name: 'Sign in again' });
  expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull();
  if (status === 403) {
    expect(screen.getByText('My draft')).toBeTruthy();
    return;
  }
  const draft = screen.getByRole('textbox');
  fireEvent.change(draft, { target: { value: 'Edited draft' } });
  respond(history);
  click('Try again');
  expect(await screen.findByRole('textbox')).toHaveProperty('value', 'Edited draft');
  await screen.findByText('Send reply');
  expect(writes()).toHaveLength(1);
});

it.each(['opening', 'replying'])('reads the thread once after refreshing the same session after a 401 while %s', async action => {
  if (action === 'opening') {
    respond({ opt_in: true });
    respond(inbox);
    respond({}, 401);
    render(<AgentQuestions />);
    fireEvent.click(await screen.findByRole('button', { name: /View question/ }));
  } else {
    const input = await open();
    fireEvent.change(input, { target: { value: 'My draft' } });
    respond({}, 401);
    click('Send reply');
  }
  await screen.findByRole('button', { name: 'Try again' });
  const count = fetch.mock.calls.length;
  respond(history);
  await act(() => refreshWith(rotated));
  const draft = await screen.findByRole('textbox');
  expect(draft).toHaveProperty('value', action === 'replying' ? 'My draft' : '');
  expect(fetch).toHaveBeenCalledTimes(count + 1);
  expect(fetch.mock.calls[count][1].headers).toMatchObject({ Authorization: 'Bearer ' + rotated });
  expect(writes()).toHaveLength(action === 'replying' ? 1 : 0);
  expect(screen.queryByText('Sign in again')).toBeNull();
});

it('reads with the refreshed token when the reply 401 arrives after rotation', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'My draft' } });
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send reply');
  await act(() => refreshWith(rotated));
  respond(history);
  await act(async () => finish(Response.json({}, { status: 401 })));
  expect(await screen.findByRole('textbox')).toHaveProperty('value', 'My draft');
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(fetch.mock.calls[4][1].headers).toMatchObject({ Authorization: 'Bearer ' + rotated });
  expect(writes()).toHaveLength(1);
});

it('retries failed inbox reads once per new token, including when the new token also gets a 401', async () => {
  respond({ opt_in: true });
  respond({}, 401);
  render(<AgentQuestions />);
  await screen.findByText('Try again');
  respond({}, 401);
  await act(() => refreshWith(rotated));
  await screen.findByText('Try again');
  expect(fetch).toHaveBeenCalledTimes(3);
  respond(inbox);
  click('Try again');
  await screen.findByText('View question');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each([
  [404, /no longer available/], [409, /may have changed/], [422, /couldn’t accept your reply/],
  [429, /Too many requests/], [503, /temporarily unavailable/],
] as const)('keeps the reply and shows a safe message on %i', async (status, copy) => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'My draft' } });
  respond({ detail: { code: 'server-only' } }, status);
  respond(history);
  respond(inbox);
  click('Send reply');
  await screen.findByText(copy);
  expect(await screen.findByRole('textbox')).toHaveProperty('value', 'My draft');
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
  expect(document.activeElement).toBe(button('Cancel'));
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

const reported = 'Reported to ai.market. Reference ' + report.reference;
function chooseReport(name = 'Spam') {
  click('Report question');
  fireEvent.click(screen.getByRole('radio', { name }));
}

it('explains what the report sends and what happens to the question', async () => {
  await open();
  click('Report question');
  expect(screen.getByRole('alert').textContent).toBe(
    'We send the kind of question and your reason to ai.market support. The agent isn’t told. ' +
    'Reporting doesn’t close the question or block the agent.',
  );
});

it('focuses the first reason on each opening and returns focus on Escape or Cancel', async () => {
  await open();
  click('Report question');
  const firstReason = screen.getByRole('radio', { name: 'Spam' });
  expect(document.activeElement).toBe(firstReason);
  expect(screen.getByRole('group', { name: 'Why are you reporting this question?' })).toBeTruthy();
  expect(button('Send report').disabled).toBe(true);
  fireEvent.click(firstReason);
  expect(button('Send report').disabled).toBe(false);
  fireEvent.keyDown(firstReason, { key: 'Escape' });
  expect(document.activeElement).toBe(button('Report question'));
  click('Report question');
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Spam' }));
  expect(button('Send report').disabled).toBe(true);
  click('Cancel');
  expect(document.activeElement).toBe(button('Report question'));
  expect(writes()).toHaveLength(0);
});

it.each([
  ['pending', 'Spam', 'spam'], ['answered', 'Misleading', 'misleading'],
  ['closed', 'Abusive', 'abusive'], ['blocked', 'Something else', 'other'],
])('reports a %s question once and keeps the history open', async (mediation_state, name, reason) => {
  await openHistory({ ...history, mediation_state });
  await screen.findByRole('button', { name: 'Report question' });
  const input = screen.queryByRole('textbox');
  if (input) fireEvent.change(input, { target: { value: 'My unsent reply' } });
  chooseReport(name);
  respond(report);
  const send = button('Send report');
  act(() => {
    send.click();
    send.click();
  });
  expect(button('Report question').disabled).toBe(true);
  expect((await screen.findByText(reported)).getAttribute('role')).toBe('status');
  expect(document.activeElement).toBe(screen.getByText('Question history'));
  expect(screen.queryByText('Report question')).toBeNull();
  expect(screen.getByText('Hide question')).toBeTruthy();
  if (mediation_state === 'pending') {
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input).toHaveProperty('value', 'My unsent reply');
  }
  expect(writes()).toHaveLength(1);
  expect(payload(0)).toEqual({ reason });
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('shows a previous report from history without a report button', async () => {
  await openHistory({ ...history, reported: true });
  await screen.findByText('You reported this question.');
  expect(screen.queryByText('Report question')).toBeNull();
  expect(writes()).toHaveLength(0);
});

it.each([
  [404, /no longer available/], [422, /couldn’t report this question/], [429, /Too many requests/],
  [503, /temporarily unavailable/], [0, /couldn’t confirm/],
] as const)('shows the report failure and permits a retry after status %i', async (status, copy) => {
  await open();
  chooseReport();
  if (status) respond({}, status);
  else fetch.mockRejectedValueOnce(new Error('Network failure'));
  respond(history);
  respond(inbox);
  click('Send report');
  expect((await screen.findByText(copy)).getAttribute('role')).toBe('alert');
  await waitFor(() => expect(button('Report question').disabled).toBe(false));
  expect(writes()).toHaveLength(1);
  chooseReport();
  respond(report);
  click('Send report');
  await screen.findByText(reported);
  expect(writes()).toHaveLength(2);
});

it('retries the history read after a report 401 without resending', async () => {
  await open();
  chooseReport();
  respond({}, 401);
  click('Send report');
  await screen.findByText('Sign in again');
  respond({ ...history, reported: true });
  click('Try again');
  await screen.findByText('You reported this question.');
  expect(writes()).toHaveLength(1);
});

it('discards the report receipt after a session change during sending', async () => {
  await open();
  chooseReport();
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send report');
  respond({ opt_in: false });
  respond(inbox);
  await act(() => refreshWith(nextSession));
  await screen.findByText(/couldn’t confirm/);
  expect(writes()[0][1].signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(report)));
  expect(screen.queryByText(reported)).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('marks a blocked agent across pages while keeping answered threads replied', async () => {
  await open();
  click('Block agent');
  expect(screen.getByText(/waiting for your reply will be blocked/).textContent).toContain('Answered questions stay');
  respond(blocked);
  respond({ ...inbox, has_more: true, threads: [{ ...item, mediation_state: 'blocked' }] });
  click('Confirm block agent');
  await screen.findByText('Agent blocked.');
  await screen.findByText('Blocked');
  const answered = { ...item, thread_id: receipt.message_id, mediation_state: 'answered' };
  respond({ ...inbox, threads: [answered, { ...answered, thread_id: summary.listing_id, principal_id: summary.listing_id }] });
  click('Next');
  await screen.findByText('Agent blocked');
  expect(screen.getAllByText('Replied')).toHaveLength(2);
  respond({ ...answered, messages: [message] });
  click('View question 1 Listing question Replied');
  await screen.findByText('Close question');
  expect(screen.getAllByText('Agent blocked')).toHaveLength(2);
  expect(screen.queryByText('Block agent')).toBeNull();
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

it('keeps the selection, draft and key across rotation and shows an uncertain write', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Private draft' } });
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send reply');
  await act(() => refreshWith(rotated));
  expect(screen.getByRole('textbox')).toBe(input);
  expect(input.value).toBe('Private draft');
  expect(fetch).toHaveBeenCalledTimes(4);
  respond(history);
  respond(inbox);
  await act(async () => finish(Response.json(receipt)));
  await screen.findByText(/couldn’t confirm/);
  await waitFor(() => expect(button('Send reply').disabled).toBe(false));
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Private draft');
  respond(receipt);
  respond(inbox);
  click('Send reply');
  await screen.findByText('Reply sent.');
  expect(payload(1)).toEqual(payload(0));
  expect(writes()[1][1].headers).toMatchObject({ Authorization: 'Bearer ' + rotated, 'X-CSRF-Token': sessionCsrf(rotated) });
});

const nextSession = accessToken(user.id, 'session-2');
const kept = 'We kept your unsent reply.';

it.each(['pending', 'closed'])('reopens the fresh %s thread with the unsent reply after refresh', async state => {
  const input = await open();
  fireEvent.change(input, { target: { value: '  Private draft\n' } });
  const fresh = { ...message, body_sanitized: 'Fresh question' };
  respond({ opt_in: true });
  respond({ ...inbox, threads: [{ ...item, mediation_state: state, latest_message: fresh }] });
  respond({ ...history, mediation_state: state, messages: [fresh] });
  await act(() => refreshWith(nextSession));
  await screen.findByText(kept);
  expect(screen.getAllByText('Fresh question')).toHaveLength(2);
  expect(screen.queryByText(message.body_sanitized)).toBeNull();
  expect(screen.getByText('Questions are on')).toBeTruthy();
  expect(fetch.mock.calls[2][1].signal?.aborted).toBe(true);
  expect(fetch.mock.calls.slice(3).map(([url]) => url.split(prefix)[1])).toEqual([
    '/relay-preference', '/threads?limit=20', '/threads/' + summary.thread_id,
  ]);
  for (const [, init] of fetch.mock.calls.slice(3)) {
    expect(init.headers).toEqual({ Authorization: 'Bearer ' + nextSession });
  }
  if (state === 'pending') {
    expect(screen.getByRole('textbox')).not.toBe(input);
    expect(screen.getByRole('textbox')).toHaveProperty('value', '  Private draft\n');
  } else {
    expect(screen.getByText('Your draft')).toBeTruthy();
    expect(screen.getByText('Private draft')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull();
  }
  expect(writes()).toHaveLength(0);
});

const missingReply = 'Your reply text is no longer shown here. Open the question to see whether a reply was sent.';

it('announces a discarded draft when the refreshed first page omits its thread', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Private draft' } });
  respond({ opt_in: true });
  respond({ ...inbox, has_more: true, threads: [{ ...item, thread_id: receipt.message_id }] });
  await act(() => refreshWith(nextSession));
  await screen.findByText('View question');
  expect(screen.queryByText('Question history')).toBeNull();
  expect(document.body.textContent).not.toContain('Private draft');
  expect(screen.getByText(missingReply).getAttribute('role')).toBe('status');
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('shows a neutral notice when refresh during a send omits the thread from the first page', async () => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Yes.' } });
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send reply');
  expect(writes()).toHaveLength(1);
  respond({ opt_in: true });
  respond({ ...inbox, has_more: true, threads: [{ ...item, thread_id: receipt.message_id }] });
  await act(() => refreshWith(nextSession));
  await screen.findByText('View question');
  expect(screen.getByRole('alert').textContent).toContain(missingReply);
  expect(document.body.textContent).not.toMatch(/\bunsent\b/i);
  await act(async () => finish(Response.json(receipt)));
  expect(screen.getByRole('alert').textContent).toContain(missingReply);
  expect(document.body.textContent).not.toMatch(/\bunsent\b/i);
});

it.each([true, false])('checks fresh history after refresh during a send (arrived: %s)', async arrived => {
  const answer = { ...message, id: receipt.message_id, author_role: 'seller', body_sanitized: 'Yes.' };
  const earlier = { ...history, messages: [message, answer, { ...message, id: summary.listing_id }] };
  const input = await open(earlier);
  fireEvent.change(input, { target: { value: 'Yes.' } });
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Send reply');
  respond({ opt_in: false });
  respond(inbox);
  const delivered = { ...answer, id: summary.principal_id };
  respond(arrived ? { ...earlier, messages: [...earlier.messages, delivered] } : earlier);
  await act(() => refreshWith(nextSession));
  await screen.findByText(/couldn’t confirm/);
  expect(await screen.findByRole('textbox')).toHaveProperty('value', 'Yes.');
  expect(writes()[0][1].signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(receipt)));
  expect(writes()).toHaveLength(1);
  expect(screen.queryByText('Reply sent.')).toBeNull();
  if (arrived) {
    expect(screen.getByText(/Your earlier reply was delivered/)).toBeTruthy();
    expect(button('Send reply').disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A new answer' } });
  } else {
    expect(screen.getByText(kept)).toBeTruthy();
    expect(button('Send reply').disabled).toBe(false);
  }
  respond(receipt);
  respond(inbox);
  click('Send reply');
  await screen.findByText('Reply sent.');
  if (arrived) expect(payload(1).idempotency_key).not.toBe(payload(0).idempotency_key);
  else expect(payload(1)).toEqual(payload(0));
  respond({ opt_in: false });
  respond(inbox);
  await act(() => refreshWith(accessToken(user.id, 'session-3')));
  expect(screen.queryByText('Question history')).toBeNull();
  expect(writes()).toHaveLength(2);
});

it.each(['sign out', 'account', 'owner', 'pagehide', 'leave'])('clears the seller draft on %s', async change => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Private draft' } });
  if (change !== 'pagehide' && change !== 'leave' && change !== 'sign out') {
    respond({ opt_in: false });
    respond(inbox);
  }
  act(() => {
    if (change === 'sign out') useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
    if (change === 'account') useAuthStore.setState({ user: { ...user, id: summary.listing_id }, token: accessToken(summary.listing_id) });
    if (change === 'owner') advanceAuthSessionOwner(false);
    if (change === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    if (change === 'leave') cleanup();
  });
  expect(screen.queryByText('Question history')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  respond({ opt_in: false });
  respond(inbox);
  await act(async () => {
    useAuthStore.setState({ user, token: nextSession, isAuthenticated: true });
    if (change === 'leave') render(<AgentQuestions />);
  });
  await screen.findByRole('button', { name: /View question/ });
  expect(screen.queryByText(kept)).toBeNull();
  expect(screen.queryByText('Question history')).toBeNull();
});

it.each([
  ['same session', 'bad.token.signature', token],
  ['new session', 'bad.token.signature', nextSession],
  ['new session after another account', accessToken('other-user'), nextSession],
])('forgets a draft after a batched invalid refresh and return to the %s', async (_, invalid, restored) => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Private draft' } });
  respond({ opt_in: false });
  respond(inbox);
  act(() => {
    useAuthStore.setState({ token: invalid });
    useAuthStore.setState({ token: restored });
  });
  expect(fetch.mock.calls[2][1].signal?.aborted).toBe(true);
  await screen.findByRole('button', { name: /View question/ });
  expect(screen.queryByText('Question history')).toBeNull();
  expect(screen.queryByText(kept)).toBeNull();
  expect(document.body.textContent).not.toContain('Private draft');
  expect(fetch).toHaveBeenCalledTimes(5);
});

it.each(rotationCases(user.id))('discards the seller visit on a silent refresh with %s', async (_, next, newSession) => {
  const input = await open();
  fireEvent.change(input, { target: { value: 'Private draft' } });
  if (newSession) {
    respond({ opt_in: false });
    respond({ ...inbox, threads: [] });
  }
  await act(() => refreshWith(next));
  expect(screen.queryByText('Question history')).toBeNull();
  expect(document.body.textContent).not.toContain('Private draft');
  expect(document.body.textContent).not.toContain(latest_message.body_sanitized);
  expect(fetch.mock.calls[2][1].signal?.aborted).toBe(true);
  if (!newSession) await expect(getPreference(signal)).rejects.toBe('error');
  expect(fetch).toHaveBeenCalledTimes(newSession ? 5 : 3);
  respond({ opt_in: false });
  respond(inbox);
  await act(() => refreshWith(accessToken(user.id, 'session-3')));
  await screen.findByRole('button', { name: /View question/ });
  expect(screen.queryByText('Question history')).toBeNull();
});

it('rejects reads issued under an earlier token', async () => {
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const read = getPreference(signal);
  useAuthStore.setState({ token: rotated });
  finish(Response.json({ opt_in: true }));
  await expect(read).rejects.toBe('error');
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
