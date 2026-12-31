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
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { validateRedirect } from '@/lib/redirect';
import type { User } from '@/types';
import { accessToken, rotationCases, refreshWith } from '@/tests/fixtures/agent-session';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('notFound'); } }));

const id = '11111111-1111-4111-8111-111111111111';
const path = '/agent-claims/' + id;
const code = 'private-code-123' + 'a'.repeat(27);
const assertion = 'private-approval_' + 'b'.repeat(68) + 'Q';
const token = 'private-token-456' + 'b'.repeat(26);
const created = '2026-01-10T12:00:00Z';
const expires = '2099-01-10T12:00:00Z';
const uuid = (number: number) => '11111111-1111-4111-8111-' + String(number).padStart(12, '0');
const user = { id: uuid(2), role: 'buyer', status: 'active', email_verified_at: created } as User;
const session = accessToken(user.id);
const refreshed = accessToken(user.id, 'session-1', 'refreshed');
const organization = uuid(3);

// ReviewResult, AttachmentResult and the other buyer endpoints at backend 504fd770.
const review = {
  claim_id: id, state: 'pending', label: 'Climate research', created_at: created, expires_at: expires,
  requested_import_scope: 'unpaid_history_only', financial_details_omitted: true,
  saved_listing_count: 1, thread_count: 0, warnings: ['untrusted_agent_origin'],
  listings: [{ listing_id: id, listing_revision: '2.1', title: 'Rainfall data', slug: 'rainfall-data' }],
  sellers: [{ seller_id: uuid(4), display_name: 'Local data' }],
  review_digest: 'a'.repeat(64), destination_options: { buyer_id: user.id, organizations: [] },
};
const orgReview = {
  ...review, review_digest: 'b'.repeat(64),
  destination_options: { buyer_id: user.id, organizations: [{ id: organization, name: 'Research team' }] },
};
const onlineReview = { ...review, review_digest: 'c'.repeat(64), expires_at: '2099-01-10T12:05:00Z' };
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
const approval = 'Approval code from your agent';
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const confirm = () => {
  if (screen.queryByLabelText(approval)) enter(approval, assertion);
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
  vi.useRealTimers();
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
  respond(orgReview);
  respond({ ...attachment, destination_organization_id: organization });
  claim();
  const field = await screen.findByLabelText('I have a claim code');
  expect(field.getAttribute('type')).toBe('text');
  expect(field.getAttribute('autocomplete')).toBe('one-time-code');
  enter('I have a claim code', code);
  click('Check code');
  await screen.findByText('Climate research');
  expect(fetch.mock.calls[1][0]).toMatch(/\/provisional\/claims\/[a-f0-9-]+$/);
  expect(fetch.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer ' + session, 'X-Claim-Ticket': code });
  expect(fetch.mock.calls[1][1].method).toBe('GET');
  expect(fetch.mock.calls[1][1].body).toBeUndefined();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByLabelText(approval)).toBeNull();
  expect(screen.queryByText('My account')).toBeNull();
  expect(screen.getByRole('checkbox', { name: /attach this workspace to Organization “Research team”/ })).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Attach workspace' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('checkbox'));
  act(() => { button.click(); button.click(); });
  await screen.findByText('Workspace attached');
  expect(screen.getByText('Organization “Research team”')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Workspace attached' }));
  expect(fetch).toHaveBeenCalledTimes(3);
  checkPost(2, '/claims/' + id + '/confirm', {
    review_digest: orgReview.review_digest, destination_buyer_id: user.id, destination_organization_id: organization,
    confirm_untrusted_content: true, ticket: code,
  });
  expect(window.location.href).not.toContain(code);
  expect(JSON.stringify(storage.mock.calls)).not.toContain(code);
  expect(JSON.stringify(log.mock.calls)).not.toContain(code);
  expect(fetch.mock.calls.every(([url]) => !url.includes(code) && url.includes('/provisional/'))).toBe(true);
});

it.each([
  { kind: 'personal grant', summary: review, destination: null, proof: { ticket: code } },
  { kind: 'organization grant', summary: {
    ...orgReview,
    destination_options: { buyer_id: user.id, organizations: [{ id: organization, name: 'My account' }] },
  }, destination: organization, proof: { ticket: code } },
  { kind: 'online fallback', summary: onlineReview, destination: null, proof: { ticket: null, assertion } },
])('sends the exact Confirm body and handles success and refusal for $kind', async ({ summary, destination, proof }) => {
  for (const refused of [false, true]) {
    if (proof.ticket) respond({ detail: { code: 'claim_unavailable' } }, 404);
    respond(summary);
    if (refused) respond({ detail: { code: 'claim_unavailable' } }, 404);
    else respond({ ...attachment, destination_organization_id: destination });
    const tree = claim();
    if (proof.ticket) {
      await screen.findByLabelText('I have a claim code');
      enter('I have a claim code', code);
      click('Check code');
    }
    await screen.findByText(review.label);
    expect(screen.queryByRole('combobox')).toBeNull();
    const name = destination ? 'Organization “My account”' : 'My account';
    expect(screen.getAllByText(name)).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: new RegExp('attach this workspace to ' + name) })).toBeTruthy();
    confirm();
    await screen.findByRole('heading', { name: refused ? 'Attachment could not be confirmed' : 'Workspace attached' });
    checkPost(proof.ticket ? 2 : 1, '/claims/' + id + '/confirm', {
      review_digest: summary.review_digest, destination_buyer_id: user.id, destination_organization_id: destination,
      confirm_untrusted_content: true, ...proof,
    });
    expect(screen.queryByLabelText(approval)).toBeNull();
    expect(document.body.textContent).not.toContain(assertion);
    if (refused) {
      const message = screen.getByRole('alert').textContent;
      expect(message).toContain('Nothing was attached');
      if (proof.ticket) expect(message).not.toContain('approval code');
      else {
        expect(message).toContain('The approval code may be wrong or may have expired. Ask your agent for a new review link.');
        expect(screen.queryByLabelText('I have a claim code')).toBeNull();
      }
    } else {
      expect(screen.getByText(name)).toBeTruthy();
    }
    tree.unmount();
    fetch.mockReset();
  }
});

it('requires a canonical 64-byte approval code and keeps it out of URLs, logs and storage', async () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const logs = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')];
  respond(onlineReview);
  respond(attachment);
  claim();
  const input = await screen.findByLabelText(approval) as HTMLInputElement;
  expect(input.type).toBe('text');
  expect(input.autocomplete).toBe('one-time-code');
  expect(input.required).toBe(true);
  expect(screen.getByText(/Ask your agent for this code/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox'));
  const attach = screen.getByRole('button', { name: 'Attach workspace' }) as HTMLButtonElement;
  for (const value of ['', assertion.slice(1), assertion + '=', '+' + assertion.slice(1), assertion.slice(0, -1) + 'B']) {
    enter(approval, value);
    expect(attach.disabled).toBe(true);
    if (value) expect(screen.getByRole('alert').textContent).toContain('approval code has the wrong format');
    fireEvent.click(attach);
  }
  expect(fetch).toHaveBeenCalledOnce();
  enter(approval, '  ' + assertion + ' ');
  expect(attach.disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  click('Attach workspace');
  await screen.findByText('Workspace attached');
  expect(JSON.parse(fetch.mock.calls[1][1].body).assertion).toBe(assertion);
  expect(window.location.href).not.toContain(assertion);
  expect(fetch.mock.calls.every(([url]) => !url.includes(assertion))).toBe(true);
  expect(JSON.stringify(storage.mock.calls)).not.toContain(assertion);
  for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain(assertion);
});

it('shows the deadline and lets the server decide when the buyer’s clock runs fast', async () => {
  vi.setSystemTime(new Date(onlineReview.expires_at).getTime() + 300_000);
  respond(onlineReview);
  respond({ detail: { code: 'claim_unavailable' } }, 404);
  claim();
  await screen.findByLabelText(approval);
  expect(screen.getByText(/review ends at/).textContent).toContain('2099');
  confirm();
  expect((await screen.findByRole('alert')).textContent).toContain('may have expired');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(['confirm', 'undo'])('explains a %s blocked before sending', async action => {
  respond(onlineReview);
  claim();
  await screen.findByText(review.label);
  if (action === 'undo') {
    respond(attachment);
    confirm();
    await screen.findByText('Workspace attached');
    click('Undo attachment');
  }
  vi.mocked(agents.agentPagesEnabled).mockReturnValue(false);
  if (action === 'confirm') confirm();
  else click('Confirm undo');
  expect((await screen.findByRole('alert')).textContent).toContain('We couldn’t send your request.');
  expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(action === 'confirm' ? 1 : 2);
});

it.each(['sign out', 'account change', 'session change', 'leave', 'pagehide'])('keeps approval on rotation and discards it on %s', async action => {
  respond(onlineReview);
  const tree = claim();
  await screen.findByLabelText(approval);
  enter(approval, assertion);
  await act(() => refreshWith(refreshed));
  expect(screen.getByLabelText(approval)).toHaveProperty('value', assertion);
  if (action === 'account change' || action === 'session change') respond({}, 404);
  if (action === 'account change') act(() => useAuthStore.setState({ user: { ...user, id: uuid(10) }, token: accessToken(uuid(10)) }));
  if (action === 'session change') act(() => advanceAuthSessionOwner(false));
  if (action === 'sign out') act(() => useAuthStore.setState({ user: null, token: null, isAuthenticated: false }));
  if (action === 'leave') tree.unmount();
  if (action === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(screen.queryByLabelText(approval)).toBeNull();
  if (action.endsWith('change')) await screen.findByLabelText('I have a claim code');
  expect(fetch).toHaveBeenCalledTimes(action.endsWith('change') ? 2 : 1);
});

function restoreSameSession() {
  act(() => {
    useAuthStore.setState({ token: 'bad.token.signature' });
    useAuthStore.setState({ token: session });
  });
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
}

it('restarts claim review without the approval code after a batched invalid token and same-session return', async () => {
  respond(onlineReview);
  claim();
  await screen.findByLabelText(approval);
  enter(approval, assertion);
  respond(onlineReview);
  restoreSameSession();
  expect(await screen.findByLabelText(approval)).toHaveProperty('value', '');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('reloads invitations without the secret after a batched invalid token and same-session return', async () => {
  respond([]);
  respond([]);
  respond(issued);
  render(<AgentInvites />);
  await screen.findByText('You haven’t created any invitations yet.');
  click('Create invitation');
  await screen.findByText(token);
  respond([]);
  respond([invite]);
  restoreSameSession();
  await screen.findByText('My agent');
  expect(screen.queryByText(token)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(5);
});

it.each(rotationCases(user.id))(
  'discards the claim and approval on a silent refresh with %s', async (_, next, newSession) => {
    respond(onlineReview);
    claim();
    await screen.findByLabelText(approval);
    enter(approval, assertion);
    if (newSession) respond({}, 404);
    await act(() => refreshWith(next));
    expect(screen.queryByLabelText(approval)).toBeNull();
    expect(screen.queryByText('Climate research')).toBeNull();
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(newSession ? 2 : 1);
  },
);

it('retains the claim code across rotation and reports an uncertain attachment on a second rotation', async () => {
  respond({}, 404);
  claim();
  await screen.findByLabelText('I have a claim code');
  enter('I have a claim code', code);
  act(() => useAuthStore.setState({ token: refreshed }));
  expect(screen.getByLabelText('I have a claim code')).toHaveProperty('value', code);
  respond(review);
  click('Check code');
  await screen.findByText('Attach workspace');
  let release!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  confirm();
  expect(JSON.parse(fetch.mock.calls[2][1].body).ticket).toBe(code);
  act(() => useAuthStore.setState({ token: accessToken(user.id, 'session-1', 'again') }));
  await act(async () => release(Response.json(attachment)));
  await screen.findByText(/couldn’t tell whether/);
  expect(screen.getByText(/may already be attached/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('keeps the workspace link after an uncertain confirm and an unavailable reload', async () => {
  respond(onlineReview);
  fetch.mockRejectedValueOnce(new Error('Lost reply'));
  respond({ detail: { code: 'claim_unavailable' } }, 404);
  claim();
  await screen.findByText(review.label);
  confirm();
  await screen.findByRole('alert');
  click('Load review again');
  await screen.findByRole('heading', { name: 'This review is unavailable' });
  expect(screen.getByText(/The workspace may already be attached/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Attached agent workspaces' }).getAttribute('href')).toBe('/dashboard/agents');
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'POST', 'GET']);
});

it('clears the uncertain attachment note after a successful reload and a later refusal', async () => {
  respond(onlineReview);
  fetch.mockRejectedValueOnce(new Error('Lost reply'));
  respond(onlineReview);
  respond({ detail: { code: 'claim_unavailable' } }, 404);
  claim();
  await screen.findByLabelText(approval);
  confirm();
  await screen.findByText(/The workspace may already be attached/);
  click('Load review again');
  await screen.findByLabelText(approval);
  confirm();
  expect((await screen.findByRole('alert')).textContent).toContain('Nothing was attached');
  expect(screen.queryByText(/The workspace may already be attached/)).toBeNull();
});

it('renders only the unpaid review and keeps untrusted strings inert and bounded', async () => {
  const hostile = '<img src=x onerror=alert(1)> [link](https://bad.example)\u202e\u0000' + 'x'.repeat(10000);
  respond({ ...review, label: hostile, purchases: 'secret', amounts: 'secret', credits: 'secret',
    listings: [{ ...review.listings[0], title: hostile, slug: '../../evil', price: 'secret' }],
    sellers: [{ seller_id: uuid(4), display_name: hostile, payer: 'secret' }] });
  claim();
  const link = await screen.findByRole('link');
  expect(link.getAttribute('href')).toBe('/listings/' + id);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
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
  { destination_options: { buyer_id: user.id, organizations: [
    { id: organization, name: 'Research team' }, { id: uuid(10), name: 'Another team' },
  ] } },
])('closes the entire review for malformed data %j', async patch => {
  respond({ ...review, ...patch });
  claim();
  await screen.findByRole('alert');
  expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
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
    confirm_untrusted_content: true, ticket: null, assertion,
  });
  if (failure !== '401') {
    respond(review);
    click('Load review again');
    await screen.findByText(review.label);
    expect(fetch.mock.calls[2][1].method).toBe('GET');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(approval) as HTMLInputElement).value).toBe('');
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
  expect(screen.queryByLabelText('I have a claim code')).toBeNull();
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
  if (!recent) expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Workspace removed' }));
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

it('releases Create when the invitation expires during revoke confirmation', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(expires).getTime() - 1000);
  respond([]);
  respond([invite]);
  await act(async () => { render(<AgentInvites />); });
  click('Revoke invitation for My agent');
  const create = screen.getByRole('button', { name: 'Create invitation' }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText('Expired')).toBeTruthy();
  expect(screen.queryByText('Confirm revoke')).toBeNull();
  expect(create.disabled).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('lists each status and revokes an open invitation only after confirmation', async () => {
  respond([]);
  respond([invite, { ...invite, invite_id: uuid(12), used_at: created }, { ...invite, invite_id: uuid(13), expires_at: created },
    { ...invite, invite_id: uuid(14), revoked_at: created }]);
  respond(revoked);
  render(<AgentInvites />);
  for (const status of ['Open', 'Used', 'Expired', 'Revoked']) await screen.findByText(status);
  expect(screen.getByText('You need a verified buyer account to use AI agents here.')).toBeTruthy();
  expect(screen.getAllByText(/You can’t see this code again/)).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].method).toBe('GET');
  click('Revoke invitation for My agent');
  expect(fetch).toHaveBeenCalledTimes(2);
  click('Confirm revoke');
  await waitFor(() => expect(screen.getAllByText('Revoked')).toHaveLength(2));
  checkPost(2, '/invites/' + invite.invite_id + '/revoke', {});
});

it.each(['close', 'sign out', 'account change', 'session change', 'leave', 'pagehide'])('keeps the invitation on rotation and clears it on %s', async action => {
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
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Your invitation code' }));
  expect(screen.queryByText(/You can’t see this code again/)).toBeNull();
  expect(document.querySelector('[role=status]')?.textContent).not.toContain(token);
  checkPost(2, '/invites', { scopes: ['workspace.read'], organization_id: null, label: null, ttl_seconds: 3600 });
  await act(() => refreshWith(refreshed));
  expect(screen.getByText(token)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(3);
  click('Copy code');
  await screen.findByText('Copied.');
  expect(copy).toHaveBeenCalledWith(token);
  expect(JSON.stringify(storage.mock.calls)).not.toContain(token);
  expect(window.location.href).not.toContain(token);
  if (action === 'close') {
    click('Close code');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Create invitation' }));
    expect(screen.getByText(/You can’t see this code again/)).toBeTruthy();
  }
  if (action === 'sign out') act(() => useAuthStore.setState({ user: null, token: null, isAuthenticated: false }));
  if (action.endsWith('change')) {
    respond([]);
    respond([]);
  }
  if (action === 'account change') act(() => useAuthStore.setState({ user: { ...user, id: uuid(10) }, token: accessToken(uuid(10)) }));
  if (action === 'session change') act(() => advanceAuthSessionOwner(false));
  if (action === 'leave') tree.unmount();
  if (action === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(screen.queryByText(token)).toBeNull();
  if (action.endsWith('change')) await screen.findByText('Create invitation');
  expect(fetch).toHaveBeenCalledTimes(action.endsWith('change') ? 5 : 3);
});

it.each(rotationCases(user.id))(
  'discards the invitation and workspace list on a silent refresh with %s', async (_, next, newSession) => {
    respond([listed]);
    respond([]);
    respond(issued);
    render(<AgentsPage />);
    await screen.findByText('Climate research');
    click('Create invitation');
    await screen.findByText(token);
    if (newSession) {
      respond([]);
      respond([]);
    }
    await act(() => refreshWith(next));
    expect(screen.queryByText(token)).toBeNull();
    expect(screen.queryByText('Climate research')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(newSession ? 5 : 3);
  },
);

it('reports an uncertain invitation when the token rotates during creation', async () => {
  respond([]);
  respond([]);
  let release!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  render(<AgentInvites />);
  await screen.findByText('Create invitation');
  click('Create invitation');
  act(() => useAuthStore.setState({ token: refreshed }));
  await act(async () => release(Response.json(issued)));
  await screen.findByText(/couldn’t tell whether/);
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
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Attachment undone' }));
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
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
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
