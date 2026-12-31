// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ClaimPage from '@/app/agent-claims/[claimId]/page';
import ClaimReview from '@/app/agent-claims/[claimId]/ClaimReview';
import AgentsPage from '@/app/dashboard/agents/page';
import AgentInvites from '@/app/dashboard/agents/AgentInvites';
import { useAuthStore } from '@/store/auth';
import * as agents from '@/lib/agent-pages';
import { sessionCsrf } from '@/lib/session-csrf';
import type { User } from '@/types';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('notFound'); } }));

const id = '11111111-1111-4111-8111-111111111111';
const path = '/agent-claims/' + id;
const code = 'private-code-123';
const token = 'private-token-456';
const session = 'session-1';
const created = '2026-01-10T12:00:00Z';
const expires = '2099-01-10T12:00:00Z';
const user = {
  id: 'buyer-1', email_verified_at: created, organizations: [
    { id: 'org-1', name: 'Research team', current_user_role: 'admin' },
    { id: 'org-2', name: 'Other team', current_user_role: 'member' },
  ],
} as User;

const review = {
  claim_id: id, state: 'open', label: 'Climate research', created_at: created, expires_at: expires,
  requested_import_scope: 'unpaid_history_only', financial_details_omitted: true,
  saved_listing_count: 1, thread_count: 3, warnings: ['untrusted_agent_origin'],
  listings: [{ listing_id: id, listing_revision: 2, title: 'Rainfall data', slug: 'rainfall-data' }],
  sellers: [{ seller_id: 'seller-1', display_name: 'Local data' }],
  review_digest: 'digest-1', destination_options: { buyer_id: user.id, organizations: user.organizations!.slice(0, 1) },
};
const attachment = {
  attachment_id: 'attachment-1', principal_id: 'principal-1', public_handle: 'handle',
  destination_buyer_id: user.id, destination_organization_id: null, control_generation: 1,
  attached_at: created, reversible_until: expires, receipt_id: 'receipt-1',
};
const invite = {
  invite_id: 'invite-1', label: 'My agent', scopes: ['workspace.read'], organization_id: null,
  created_at: created, expires_at: expires, used_at: null, revoked_at: null,
};
const issued = {
  invite_id: 'invite-2', invite_token: token, destination_buyer_id: user.id,
  destination_organization_id: 'org-1', scopes: invite.scopes, expires_at: expires,
};
const fetch = vi.fn();
const copy = vi.fn();
const respond = (data: unknown, status = 200) => fetch.mockResolvedValueOnce(Response.json(data, { status }));
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const claim = () => render(<StrictMode><ClaimReview claimId={id} /></StrictMode>);
const confirm = () => {
  fireEvent.click(screen.getByRole('checkbox'));
  click('Attach workspace');
};

function checkPost(index: number, path: string, body: object) {
  const [url, options] = fetch.mock.calls[index];
  expect(url).toMatch('/api/v1/provisional' + path);
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual(body);
  expect(options.headers).toEqual({
    Authorization: 'Bearer ' + session, 'Content-Type': 'application/json', 'X-CSRF-Token': sessionCsrf(session),
  });
  expect(options.redirect).toBe('error');
  expect(options.referrerPolicy).toBe('no-referrer');
}

beforeEach(() => {
  vi.spyOn(agents, 'agentPagesEnabled').mockReturnValue(true);
  vi.stubGlobal('fetch', fetch.mockReset());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  useAuthStore.setState({ user, token: session, hydrated: true, isAuthenticated: true, isLoading: false });
  window.history.replaceState(null, '', path + '?ticket=ignored#vz=ignored');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('gates both pages and rejects invalid locators before reading', async () => {
  const gate = vi.spyOn(agents, 'agentPagesEnabled').mockReturnValue(false);
  await expect(ClaimPage({ params: Promise.resolve({ claimId: id }) })).rejects.toThrow('notFound');
  expect(AgentsPage).toThrow('notFound');
  gate.mockReturnValue(true);
  await expect(ClaimPage({ params: Promise.resolve({ claimId: 'invalid' }) })).rejects.toThrow('notFound');
  expect(fetch).not.toHaveBeenCalled();
});

it('shows only a return link when signed out and requires verification before review', () => {
  useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
  claim();
  expect(screen.getByRole('link').getAttribute('href')).toBe('/login?redirect=' + encodeURIComponent(path));
  expect(document.body.textContent).toBe('Sign in to continue');
  act(() => useAuthStore.setState({ user: { ...user, email_verified_at: null }, token: session, isAuthenticated: true }));
  expect(screen.getByRole('alert').textContent).toContain('email verification link');
  expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['wrong person', 'expired', 'spent', 'unknown'])('gives the same denial for %s', async reason => {
  respond({ detail: { code: 'claim_unavailable' }, reason }, 404);
  claim();
  await screen.findByLabelText('I have a claim code');
  expect(document.body.textContent).toContain('This review is unavailable');
  expect(document.body.textContent).not.toContain(reason);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer ' + session });
});

it('uses a code only in the review header and confirm body, once per explicit click', async () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const log = vi.spyOn(console, 'error');
  respond({ detail: { code: 'claim_unavailable' } }, 404);
  respond(review);
  respond({ ...attachment, destination_organization_id: 'org-1' });
  claim();
  fireEvent.change(await screen.findByLabelText('I have a claim code'), { target: { value: code } });
  click('Check code');
  await screen.findByText('Climate research');
  expect(fetch.mock.calls[1][1].headers['X-Claim-Ticket']).toBe(code);
  expect(fetch.mock.calls[1][1].method).toBe('GET');
  expect(fetch.mock.calls[1][1].body).toBeUndefined();
  const destination = screen.getByRole('combobox') as HTMLSelectElement;
  expect(destination.value).toBe('');
  fireEvent.change(destination, { target: { value: 'org-1' } });
  const button = screen.getByRole('button', { name: 'Attach workspace' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('checkbox'));
  act(() => { button.click(); button.click(); });
  await screen.findByText('Workspace attached');
  expect(screen.getByText('Research team')).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(3);
  checkPost(2, '/claims/' + id + '/confirm', {
    review_digest: 'digest-1', destination_buyer_id: user.id, destination_organization_id: 'org-1',
    confirm_untrusted_content: true, ticket: code,
  });
  expect(window.location.href).not.toContain(code);
  expect(JSON.stringify(storage.mock.calls)).not.toContain(code);
  expect(JSON.stringify(log.mock.calls)).not.toContain(code);
  expect(fetch.mock.calls.every(([url]) => !url.includes(code) && url.includes('/provisional/'))).toBe(true);
});

it('renders only the unpaid review and keeps untrusted strings inert and bounded', async () => {
  const hostile = '<img src=x onerror=alert(1)> [link](https://bad.example)\u202e\u0000' + 'x'.repeat(10000);
  respond({ ...review, label: hostile, purchases: 'secret', amounts: 'secret', credits: 'secret',
    listings: [{ ...review.listings[0], title: hostile, slug: '../../evil', price: 'secret' }],
    sellers: [{ seller_id: 'seller-1', display_name: hostile, payer: 'secret' }] });
  claim();
  const link = await screen.findByRole('link');
  expect(link.getAttribute('href')).toBe('/listings/' + id);
  expect(link.textContent).toContain('<img src=x');
  expect(link.textContent).toContain('[link](https://bad.example)');
  expect(link.textContent!.length).toBeLessThan(170);
  expect(document.querySelector('img')).toBeNull();
  expect(document.body.textContent).not.toMatch(/secret|[\u202e\u0000]/);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].method).toBe('GET');
});

it.each([
  { financial_details_omitted: false }, { requested_import_scope: 'all' }, { warnings: [] },
  { claim_id: 'other' }, { thread_count: -1 }, { expires_at: 'invalid' }, { review_digest: null },
  { sellers: [null] }, { listings: [{ ...review.listings[0], title: 9 }] },
  { destination_options: { buyer_id: user.id, organizations: [{ id: 'org-1' }] } },
])('closes the entire review for malformed data %j', async patch => {
  respond({ ...review, ...patch });
  claim();
  await screen.findByRole('alert');
  expect(screen.queryByText(review.label)).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it.each(['network', 'timeout', 'malformed', '401'])('does not replay an uncertain or denied POST (%s)', async failure => {
  respond(review);
  if (failure === 'malformed') respond({ ...attachment, receipt_id: null });
  else if (failure === '401') respond({}, 401);
  else fetch.mockRejectedValueOnce(new DOMException('failure', failure === 'timeout' ? 'TimeoutError' : 'NetworkError'));
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByRole('alert');
  expect(fetch).toHaveBeenCalledTimes(2);
  checkPost(1, '/claims/' + id + '/confirm', {
    review_digest: 'digest-1', destination_buyer_id: user.id, destination_organization_id: null,
    confirm_untrusted_content: true, ticket: null,
  });
  if (failure !== '401') {
    respond(review);
    click('Load review again');
    await screen.findByText(review.label);
    expect(fetch.mock.calls[2][1].method).toBe('GET');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  }
});

it('replaces a stale review and requires fresh consent', async () => {
  respond(review);
  respond({}, 409);
  respond({ ...review, label: 'Updated research', review_digest: 'digest-2' });
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByText('Updated research');
  expect(screen.getByRole('alert').textContent).toContain('changed');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'POST', 'GET']);
});

it.each([true, false])('requires an explicit undo confirmation and handles recent-login refusal (%s)', async recent => {
  respond(review);
  respond(attachment);
  if (recent) respond({ detail: { code: 'recent_login_required' } }, 403);
  else respond({ attachment_id: attachment.attachment_id, principal_id: attachment.principal_id,
    status: 'reversed', control_generation: 2, restored_expires_at: null });
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByText('Workspace attached');
  click('Undo attachment');
  expect(fetch).toHaveBeenCalledTimes(2);
  click('Confirm undo');
  await screen.findByText(recent ? 'Sign in again' : 'Workspace removed');
  checkPost(2, '/attachments/attachment-1/reverse', {});
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('hides undo after its deadline', async () => {
  respond(review);
  respond({ ...attachment, reversible_until: created });
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByText('Workspace attached');
  expect(screen.queryByText('Undo attachment')).toBeNull();
});

it('lists each status and revokes an open invitation only after confirmation', async () => {
  respond([invite, { ...invite, invite_id: '2', used_at: created }, { ...invite, invite_id: '3', expires_at: created },
    { ...invite, invite_id: '4', revoked_at: created }]);
  respond({ invite_id: invite.invite_id, revoked_at: created });
  render(<AgentInvites />);
  for (const status of ['Open', 'Used', 'Expired', 'Revoked']) await screen.findByText(status);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].method).toBe('GET');
  click('Revoke invitation for My agent');
  expect(fetch).toHaveBeenCalledOnce();
  click('Confirm revoke');
  await waitFor(() => expect(screen.getAllByText('Revoked')).toHaveLength(2));
  checkPost(1, '/invites/invite-1/revoke', {});
});

it.each(['close', 'sign out', 'leave', 'pagehide'])('shows a single copyable token and clears it on %s', async action => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  respond([]);
  respond(issued);
  const tree = render(<StrictMode><AgentInvites /></StrictMode>);
  await screen.findByText('You haven’t created any invitations yet.');
  expect(screen.queryByText('Other team')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'org-1' } });
  click('Create invitation');
  await screen.findByText(token);
  checkPost(1, '/invites', { scopes: ['workspace.read'], organization_id: 'org-1', label: null, ttl_seconds: 3600 });
  click('Copy code');
  await screen.findByText('Copied.');
  expect(copy).toHaveBeenCalledWith(token);
  expect(JSON.stringify(storage.mock.calls)).not.toContain(token);
  expect(window.location.href).not.toContain(token);
  if (action === 'close') click('Close code');
  if (action === 'sign out') act(() => useAuthStore.setState({ user: null, token: null, isAuthenticated: false }));
  if (action === 'leave') tree.unmount();
  if (action === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(screen.queryByText(token)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('discards late invitation results after sign-out', async () => {
  respond([]);
  let release!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  render(<AgentInvites />);
  await screen.findByText('Create invitation');
  click('Create invitation');
  act(() => useAuthStore.setState({ user: null, token: null, isAuthenticated: false }));
  await act(async () => release(Response.json({ ...issued, destination_organization_id: null })));
  expect(screen.queryByText(token)).toBeNull();
});

it.each([
  { scopes: ['workspace.write'] }, { invite_token: token }, { used_at: 'yesterday' },
])('fails closed for malformed invitation rows with %j', async patch => {
  respond([invite, { ...invite, invite_id: '2', ...patch }]);
  render(<AgentInvites />);
  await screen.findByRole('alert');
  expect(screen.queryByText('My agent')).toBeNull();
  expect(screen.queryByText('Create invitation')).toBeNull();
});
