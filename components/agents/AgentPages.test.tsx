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
import { validateRedirect } from '@/lib/redirect';
import type { User } from '@/types';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('notFound'); } }));

const id = '11111111-1111-4111-8111-111111111111';
const path = '/agent-claims/' + id;
const code = 'private-code-123' + 'a'.repeat(27);
const token = 'private-token-456' + 'b'.repeat(26);
const session = 'session-1';
const created = '2026-01-10T12:00:00Z';
const expires = '2099-01-10T12:00:00Z';
const uuid = (number: number) => '11111111-1111-4111-8111-' + String(number).padStart(12, '0');
const user = { id: uuid(2), email_verified_at: created } as User;
const organization = uuid(3);

// Wire fixtures for the seven buyer endpoints in backend provisional_claims.py.
const review = {
  claim_id: id, state: 'pending', label: 'Climate research', created_at: created, expires_at: expires,
  requested_import_scope: 'unpaid_history_only', financial_details_omitted: true,
  saved_listing_count: 1, thread_count: 0, warnings: ['untrusted_agent_origin'],
  listings: [{ listing_id: id, listing_revision: '2.1', title: 'Rainfall data', slug: 'rainfall-data' }],
  sellers: [{ seller_id: uuid(4), display_name: 'Local data' }],
  review_digest: 'a'.repeat(64), destination_options: { buyer_id: user.id, organizations: [{ id: organization, name: 'Research team' }] },
};
const attachment = {
  attachment_id: uuid(5), principal_id: uuid(6), public_handle: 'handle',
  destination_buyer_id: user.id, destination_organization_id: null, control_generation: 2,
  attached_at: created, reversible_until: expires, receipt_id: uuid(7),
};
const listed = {
  attachment_id: attachment.attachment_id, public_handle: 'handle', label: 'Climate research',
  attached_at: created, reversible_until: expires, destination_organization_id: null, status: 'active',
  provenance_class: 'untrusted_agent_origin', warnings: ['untrusted_agent_origin'],
};
const reversed = {
  attachment_id: attachment.attachment_id, principal_id: attachment.principal_id,
  status: 'active', control_generation: 3, restored_expires_at: expires,
};
const invite = {
  invite_id: uuid(8), label: 'My agent', scopes: ['workspace.read'], destination_buyer_id: user.id,
  destination_organization_id: null, created_at: created, expires_at: expires, used_at: null, revoked_at: null,
};
const issued = {
  invite_id: uuid(9), invite_token: token, destination_buyer_id: user.id,
  destination_organization_id: null, scopes: invite.scopes, expires_at: expires,
};
const revoked = { invite_id: invite.invite_id, revoked_at: created };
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
  respond({ ...attachment, destination_organization_id: organization });
  claim();
  fireEvent.change(await screen.findByLabelText('I have a claim code'), { target: { value: code } });
  click('Check code');
  await screen.findByText('Climate research');
  expect(fetch.mock.calls[1][0]).toMatch(/\/provisional\/claims\/[a-f0-9-]+$/);
  expect(fetch.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer ' + session, 'X-Claim-Ticket': code });
  expect(fetch.mock.calls[1][1].method).toBe('GET');
  expect(fetch.mock.calls[1][1].body).toBeUndefined();
  const destination = screen.getByRole('combobox') as HTMLSelectElement;
  expect(destination.value).toBe('');
  fireEvent.change(destination, { target: { value: organization } });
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
    review_digest: review.review_digest, destination_buyer_id: user.id, destination_organization_id: organization,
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
    sellers: [{ seller_id: uuid(4), display_name: hostile, payer: 'secret' }] });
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
  { destination_options: { buyer_id: user.id, organizations: [{ id: organization }] } },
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
    review_digest: review.review_digest, destination_buyer_id: user.id, destination_organization_id: null,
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
  respond({ detail: { code: 'claim_unavailable' } }, 404);
  respond({ ...review, label: 'Updated research', review_digest: 'b'.repeat(64) });
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByText(/Nothing was attached. The review may have changed or ended/);
  expect(screen.getByLabelText('I have a claim code')).toBeTruthy();
  click('Load review again');
  await screen.findByText('Updated research');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'POST', 'GET']);
});

it.each([true, false])('requires an explicit undo confirmation and handles recent-login refusal (%s)', async recent => {
  respond(review);
  respond(attachment);
  if (recent) respond({ detail: { code: 'recent_login_required' } }, 403);
  else respond(reversed);
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByText('Workspace attached');
  click('Undo attachment');
  expect(fetch).toHaveBeenCalledTimes(2);
  click('Confirm undo');
  await screen.findByText(recent ? 'Sign in again' : 'Workspace removed');
  checkPost(2, '/attachments/' + attachment.attachment_id + '/reverse', {});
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
  respond([]);
  respond([invite, { ...invite, invite_id: uuid(12), used_at: created }, { ...invite, invite_id: uuid(13), expires_at: created },
    { ...invite, invite_id: uuid(14), revoked_at: created }]);
  respond(revoked);
  render(<AgentInvites />);
  for (const status of ['Open', 'Used', 'Expired', 'Revoked']) await screen.findByText(status);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].method).toBe('GET');
  click('Revoke invitation for My agent');
  expect(fetch).toHaveBeenCalledTimes(2);
  click('Confirm revoke');
  await waitFor(() => expect(screen.getAllByText('Revoked')).toHaveLength(2));
  checkPost(2, '/invites/' + invite.invite_id + '/revoke', {});
});

it.each(['close', 'sign out', 'leave', 'pagehide'])('shows a single copyable token and clears it on %s', async action => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  respond([]);
  respond([]);
  respond(issued);
  const tree = render(<StrictMode><AgentInvites /></StrictMode>);
  await screen.findByText('You haven’t created any invitations yet.');
  expect(screen.queryByText('Other team')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByText('My account')).toBeTruthy();
  click('Create invitation');
  await screen.findByText(token);
  checkPost(2, '/invites', { scopes: ['workspace.read'], organization_id: null, label: null, ttl_seconds: 3600 });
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
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('discards late invitation results after sign-out', async () => {
  respond([]);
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
  respond([]);
  respond([invite, { ...invite, invite_id: uuid(12), ...patch }]);
  render(<AgentInvites />);
  await screen.findByRole('alert');
  expect(screen.queryByText('My agent')).toBeNull();
  expect(screen.queryByText('Create invitation')).toBeNull();
});

it('shows neutral names for missing public values without linking a private listing', async () => {
  respond({ ...review, label: null,
    listings: [{ listing_id: id, listing_revision: 'v' + '1'.repeat(127), title: null, slug: null }],
    sellers: [{ seller_id: uuid(4), display_name: null }],
  });
  claim();
  await screen.findByText('Research workspace');
  expect(screen.getByText('Saved listing')).toBeTruthy();
  expect(screen.getByText('Seller')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
});

it.each([2, '', 'a'.repeat(129), 'a b', 'a\n', 'a\x00', 'a\x7f'])('rejects invalid listing revision %j', async listing_revision => {
  respond({ ...review, listings: [{ ...review.listings[0], listing_revision }] });
  claim();
  await screen.findByRole('alert');
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('shows the newest workspace first and only offers undo for eligible attachments', async () => {
  respond([listed, { ...listed, attachment_id: uuid(10), label: null, status: 'reversed',
    destination_organization_id: organization }, { ...listed, attachment_id: uuid(11), reversible_until: created }]);
  respond([]);
  respond(reversed);
  render(<StrictMode><AgentInvites /></StrictMode>);
  await screen.findByText('Attachment undone');
  expect(screen.getAllByRole('heading', { level: 3 }).map(item => item.textContent))
    .toEqual(['Climate research', 'Research workspace', 'Climate research']);
  expect(screen.getAllByText('Unverified AI agent content')).toHaveLength(3);
  expect(screen.getByText(/Organization 111/)).toBeTruthy();
  expect(screen.getByText(/time to undo/)).toBeTruthy();
  expect(fetch.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['attachments', 'invites']);
  click('Undo attachment');
  expect(fetch).toHaveBeenCalledTimes(2);
  click('Confirm undo');
  await waitFor(() => expect(screen.getAllByText('Attachment undone')).toHaveLength(2));
  checkPost(2, '/attachments/' + listed.attachment_id + '/reverse', {});
  expect(screen.queryByText('Undo attachment')).toBeNull();
  expect(screen.getAllByText('Unverified AI agent content')).toHaveLength(3);
});

it.each([{ provenance_class: null }, { warnings: [] }, { status: 'unknown' }])('rejects an unsafe attachment row %j', async patch => {
  respond([listed, { ...listed, attachment_id: uuid(10), ...patch }]);
  respond([invite]);
  render(<AgentInvites />);
  await screen.findByText('My agent');
  expect(screen.getByRole('alert').textContent).toContain('attachments');
  expect(screen.queryByText('Climate research')).toBeNull();
});

it.each(['attachments', 'invitations'])('allows independent reads and retries when %s fail', async list => {
  const attachmentFailure = list === 'attachments';
  respond(attachmentFailure ? {} : [listed], attachmentFailure ? 500 : 200);
  respond(attachmentFailure ? [invite] : {}, attachmentFailure ? 200 : 500);
  render(<AgentInvites />);
  await screen.findByText(attachmentFailure ? 'My agent' : 'Climate research');
  respond(attachmentFailure ? [listed] : [invite]);
  click('Reload ' + list);
  await screen.findByText(attachmentFailure ? 'Climate research' : 'My agent');
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][0]).toMatch(attachmentFailure ? /\/attachments$/ : /\/invites$/);
});

const failures = [
  { status: 404, code: 'claim_unavailable', message: /within the last 15 minutes with the right account/ },
  { status: 429, code: 'rate_limited', message: /Too many attempts, try again later/ },
  { status: 503, code: 'provisional_unavailable', message: /not available right now/ },
  { status: 401, code: 'unauthorized', message: /Please sign in again/ },
  { status: 500, code: 'server_error', message: /couldn’t tell whether/ },
  { status: 503, code: 'gateway', message: /couldn’t tell whether/ },
  { status: 0, code: 'timeout', message: /couldn’t tell whether/ },
];

for (const action of ['confirm', 'receipt undo', 'list undo', 'create', 'revoke']) {
  it.each(failures)(action + ' handles $code with one POST', async ({ status, code, message }) => {
    const onClaim = action === 'confirm' || action === 'receipt undo';
    if (onClaim) {
      respond(review);
      if (action === 'receipt undo') respond(attachment);
      claim();
      await screen.findByText(review.label);
      if (action === 'receipt undo') {
        confirm();
        await screen.findByText('Workspace attached');
        expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/agents');
      }
    } else {
      respond([listed]);
      respond([invite]);
      render(<AgentInvites />);
      await screen.findByText('My agent');
    }
    if (status) respond({ detail: { code } }, status);
    else fetch.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    if (action === 'confirm') confirm();
    else if (action === 'create') click('Create invitation');
    else if (action === 'revoke') {
      click('Revoke invitation for My agent');
      click('Confirm revoke');
    } else {
      click('Undo attachment');
      click('Confirm undo');
    }

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(message);
    if (action === 'confirm' && [401, 404, 429, 503].includes(status) && code !== 'gateway') {
      expect(alert.textContent).toContain('Nothing was attached. The review may have changed or ended.');
    }
    if (onClaim && (action !== 'confirm' || message.test('couldn’t tell whether'))) {
      expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/agents');
    }
    if (status === 404 || status === 401) {
      const assign = vi.fn();
      const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockResolvedValue(undefined);
      vi.stubGlobal('window', Object.create(window, { location: { value: { assign } } }));
      click('Sign in again');
      await waitFor(() => expect(assign).toHaveBeenCalledOnce());
      expect(logout).toHaveBeenCalledOnce();
      const target = onClaim ? path : '/dashboard/agents';
      expect(assign).toHaveBeenCalledWith('/login?redirect=' + encodeURIComponent(target));
      expect(validateRedirect(new URL(assign.mock.calls[0][0], 'https://example.test').searchParams.get('redirect'))).toBe(target);
    }
    const writes = fetch.mock.calls.filter(([, options]) => options.method === 'POST');
    expect(writes).toHaveLength(action === 'receipt undo' ? 2 : 1);
    expect(fetch).toHaveBeenCalledTimes(action === 'confirm' ? 2 : 3);
  });
}
