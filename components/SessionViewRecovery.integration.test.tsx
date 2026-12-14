// @vitest-environment jsdom
import '@/tests/support-network-trap';
import { type InternalAxiosRequestConfig } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Component, useSyncExternalStore, type ReactNode } from 'react';
const net = vi.hoisted(() => ({ adapter: vi.fn() }));
vi.mock('axios', async original => {
  const actual = await original<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: (config: object) => {
    const client = actual.default.create({ ...config, adapter: net.adapter });
    // Private reads explicitly choose the fetch adapter. Keep all transports in
    // this integration harness synthetic while exercising the real auth client.
    client.interceptors.request.use(request => { request.adapter = net.adapter; return request; });
    return client;
  } } };
});
const nav = vi.hoisted(() => ({ order: '00000000-0000-4000-8000-000000000010' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: nav.order }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAI: () => ({ openReportIssue: () => {} }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/components/legal/TermsGate', () => ({ useTermsGate: () => ({ TermsGatePrompt: () => null }) }));
// Ancillary order widgets do not supply the failing order read or its rendering.
vi.mock('@/components/orders/GatewayDeliverySection', () => ({ default: () => null }));
vi.mock('@/components/orders/OrderVersionAccessSummary', () => ({ default: () => null }));
import { support } from '@/api/support';
import { OrderIssueSession } from '@/lib/order-issue-report';
import OrderIssueReport from '@/components/allai/OrderIssueReport';
import OrderDetailPage from '@/app/dashboard/orders/[id]/page';
import RequestConversation from '@/components/RequestConversation';
import WalletFunding from '@/app/dashboard/settings/wallet/WalletFunding';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import {
  installOrderSupportTransport,
  ORDER_SUPPORT_IDS,
  ORDER_SUPPORT_SELECTION as selection,
  requestBody as body,
  syntheticResponse as response,
} from '@/tests/fixtures/order-support-transport';
import type { RecoveryContext, RecoveryKind } from '@/api/support-recovery';
import type { User } from '@/types';

const { owner, conv, responseId, request, op, read } = ORDER_SUPPORT_IDS;
let kind: RecoveryKind, context: RecoveryContext | null, mode: string, session: OrderIssueSession;
let failedRead = true;
let viewReport: any = null;
const replies: string[] = [];
const calls = (suffix: string) => net.adapter.mock.calls.map(([c]) => c as InternalAxiosRequestConfig).filter(c => c.url?.endsWith(suffix));
beforeEach(() => {
  kind = 'support_conversation'; context = null; mode = ''; failedRead = true; viewReport = null; replies.length = 0;
  installOrderSupportTransport(net.adapter, {
    orderId: () => nav.order,
    getKind: () => kind,
    getContext: () => context,
    setContext: (next) => { context = next; },
    getMode: () => mode,
    getFailedRead: () => failedRead,
    setFailedRead: (next) => { failedRead = next; },
    getViewReport: () => viewReport,
    setViewReport: (next) => { viewReport = next; },
    replies,
  });
});
afterEach(async () => { cleanup(); session?.retire(); await act(async () => { await Promise.resolve(); }); vi.restoreAllMocks(); });
async function reportFailure() {
  const button = await screen.findByRole('button', { name: 'Report Issue', hidden: true });
  fireEvent.click(button);
  fireEvent.click(screen.getByLabelText('I have reviewed this report and want to send it.'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and send report', hidden: true }));
  await screen.findByText('Your view report is saved with support.');
}
async function selectTicket() { session = new OrderIssueSession(nav.order, support); await session.open(); expect(session.getSnapshot().proposal?.confirmation).toBeTruthy(); }

it.each(['support_conversation', 'order_detail', 'request_thread', 'wallet'] as const)('actual %s controller visibly installs the failing view: exactly one refresh, one reload and one render', async view => {
  kind = view; await selectTicket();
  if (view === 'support_conversation') render(<OrderIssueReport session={session} onLeave={() => {}} />);
  if (view === 'order_detail') render(<OrderDetailPage />);
  if (view === 'request_thread') { window.history.replaceState(null, '', '/?response_id=' + responseId); render(<RequestConversation requestId={request} requestStatus="open" />); }
  if (view === 'wallet') render(<WalletFunding />);
  if (kind !== 'order_detail') await reportFailure();
  await waitFor(() => expect(replies).toEqual(['start', 'reload', 'render']));
  expect(calls('/auth/refresh')).toHaveLength(1);
  expect(context?.view).toBe(view);
  for (const value of Object.values(context!.preserved)) expect(value).toMatch(/^[a-f0-9]{64}$/);
  if (view === 'support_conversation') expect(screen.getByText('Exact restored conversation')).toBeTruthy();
  if (view === 'order_detail') expect(screen.getByText('Exact restored order')).toBeTruthy();
  if (view === 'request_thread') expect(screen.getByText('Exact restored thread')).toBeTruthy();
  if (view === 'wallet') { expect(screen.getByText('USD 12.34')).toBeTruthy(); expect(calls('/auth/me')).toHaveLength(2); expect(calls('/wallet/transactions')).toHaveLength(1); }
  const posted = calls('/client').map(body);
  expect(posted[2]).toMatchObject({ read_id: read, content_digest: 'c'.repeat(64), preserved: context!.preserved });
  expect(net.adapter.mock.calls.filter(([c]) => c.method === 'post').map(([c]) => c.url)).toEqual(expect.arrayContaining([expect.stringContaining('/issue-reports/proposals'), expect.stringContaining('/recovery/context')]));
  expect(net.adapter.mock.calls.some(([c]) => /topup|payment|customer-messages|message-commands/.test(c.url))).toBe(false);
});
it.each(['hidden', 'unmount', 'lostStart', 'refresh429', 'wrongWalletOwner'] as const)('%s never emits a successful render receipt or a second attempt', async condition => {
  mode = condition; kind = condition === 'wrongWalletOwner' ? 'wallet' : 'support_conversation'; await selectTicket();
  const ui = render(<div hidden={condition === 'hidden'}>{kind === 'wallet' ? <WalletFunding /> : <OrderIssueReport session={session} onLeave={() => {}} />}</div>);
  await reportFailure();
  if (condition === 'unmount') { await waitFor(() => expect(replies).toContain('reload')); ui.unmount(); }
  else await waitFor(() => expect(replies).toContain(condition === 'hidden' ? 'reload' : condition === 'refresh429' ? 'failed' : 'unknown'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  expect(replies).not.toContain('render'); expect(calls('/auth/refresh').length).toBeLessThanOrEqual(1);
});
it('the actual order display captures render_failed without unmounting its owning controller and visibly repairs that same data', async () => {
  kind = 'order_detail'; mode = 'renderOrder'; failedRead = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await selectTicket(); session.editReply('Keep the original selected support draft');
  render(<OrderDetailPage />);
  if (kind !== 'order_detail') await reportFailure();
  await waitFor(() => expect(replies).toEqual(['start', 'reload', 'render']));
  expect(context!.failure).toBe('render_failed'); expect(context!.view).toBe('order_detail');
  expect(screen.getByText('Exact restored order')).toBeTruthy();
  expect(session.getSnapshot().reply.body).toBe('Keep the original selected support draft');
  expect(calls('/auth/refresh')).toHaveLength(1);
});
it('ordinary support remains usable while owner admission is pending; draft changes stop that context', async () => {
  mode = 'waiting'; await selectTicket(); render(<OrderIssueReport session={session} onLeave={() => {}} />);
  await reportFailure();
  await screen.findByText(/Waiting for support to accept recovery/);
  const reply = screen.getByLabelText('Reply or report that the fix still fails');
  fireEvent.change(reply, { target: { value: 'Keep this unsent reply' } });
  expect((reply as HTMLTextAreaElement).value).toBe('Keep this unsent reply'); expect(replies).toEqual([]); expect(calls('/auth/refresh')).toHaveLength(0);
});
it.each(['current', 'start'] as const)('the real recovery %s route refuses401 without preemptive refresh or replay even with an expired access credential', async route => {
  await selectTicket(); mode = 'route401';
  const expired = 'synthetic.' + btoa(JSON.stringify({ exp: 1 })) + '.expired';
  useAuthStore.setState({ token: expired });
  await expect(route === 'current' ? support.recoveryCurrent!('SUP-42') : support.recoveryStep!('SUP-42', op, {
    client_epoch: read, phase: 'start', preserved: { saved_drafts: 'a'.repeat(64), unsent_text: 'b'.repeat(64), conversation_selection: 'c'.repeat(64), unknown_mutations: 'd'.repeat(64) },
  })).rejects.toThrow('synthetic refusal');
  expect(calls('/auth/refresh')).toHaveLength(0);
  expect(calls(route === 'current' ? '/recovery/current' : '/client')).toHaveLength(1);
  expect(useAuthStore.getState().token).toBe(expired);
});
it('an uncertain real reply retains its body, nonce and unknown state; recovery never replays it', async () => {
  failedRead = false; await selectTicket(); render(<OrderIssueReport session={session} onLeave={() => {}} />);
  await waitFor(() => expect(session.getSnapshot().reply.validated).toBe(true));
  act(() => session.editReply('Exact uncertain reply'));
  await act(async () => { await session.sendReply(); });
  const before = session.recoverySnapshot(); expect(session.getSnapshot().reply.unknown).toBe(true);
  failedRead = true; await act(async () => { await session.loadConversation(); });
  await reportFailure();
  await waitFor(() => expect(replies).toContain('render'));
  const after = session.recoverySnapshot();
  expect(after.unsent_text).toEqual(before.unsent_text);
  expect(after.unknown_mutations).toEqual(before.unknown_mutations);
  expect(calls('/customer-messages')).toHaveLength(1);
  expect(screen.getByLabelText('Reply or report that the fix still fails')).toHaveProperty('value', 'Exact uncertain reply');
});
it('unknown checkout and the actual amount survive the wallet token association change without payment replay', async () => {
  kind = 'wallet'; failedRead = false; await selectTicket(); render(<WalletFunding />);
  await screen.findByText('USD 12.34');
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '9.87' } });
  fireEvent.submit(screen.getByRole('form', { name: 'Fund wallet' }));
  await screen.findByText(/We couldn't confirm whether checkout was created/);
  failedRead = true; fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await reportFailure();
  await waitFor(() => expect(replies).toContain('render'));
  expect(screen.getByLabelText('Amount (USD)')).toHaveProperty('value', '9.87');
  expect(screen.getByRole('button', { name: 'Continue to checkout' })).toHaveProperty('disabled', true);
  expect(calls('/wallet/topup')).toHaveLength(1);
  expect(screen.getByText(/We couldn't confirm whether checkout was created/)).toBeTruthy();
});
it('wallet declares the actual failing offset20 and installs that page without another history request', async () => {
  kind = 'wallet'; mode = 'paging20'; failedRead = false; await selectTicket(); render(<WalletFunding />);
  await screen.findByText('No recorded transactions on this page.');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await reportFailure();
  await waitFor(() => expect(replies).toContain('render'));
  expect(context!.wallet_offset).toBe(20);
  expect(screen.getByText(/Page 2\./)).toBeTruthy();
  expect(calls('/wallet/transactions').map(c => c.params)).toEqual([{ limit: 20, offset: 0 }, { limit: 20, offset: 20 }]);
});
it('a wallet read401 with a current selected ticket uses A without implicit refresh or replay', async () => {
  kind = 'wallet'; mode = 'wallet401'; await selectTicket(); render(<WalletFunding />);
  await reportFailure();
  await waitFor(() => expect(replies).toEqual(['start', 'reload', 'render']));
  expect(calls('/auth/refresh')).toHaveLength(1); expect(calls('/wallet/transactions')).toHaveLength(1);
  expect(screen.getByText('USD 12.34')).toBeTruthy();
});
it('a returned read for a different conversation never replaces the original selection or emits render', async () => {
  mode = 'badReadScope'; await selectTicket(); render(<OrderIssueReport session={session} onLeave={() => {}} />);
  await reportFailure();
  await waitFor(() => expect(replies).toContain('failed'));
  expect(replies).not.toContain('render'); expect(session.getSnapshot().proposal?.confirmation?.conversation_id).toBe(conv);
  expect(screen.queryByText('Exact restored conversation')).toBeNull();
});
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p role="alert">View could not render</p> : this.props.children; }
}
it('invalid returned message data is refused by the existing parser before rendering', async () => {
  await selectTicket();
  const real = net.adapter.getMockImplementation()!;
  net.adapter.mockImplementation(async (c: InternalAxiosRequestConfig) => {
    const response = await real(c);
    if (c.url?.endsWith('/client') && body(c).phase === 'reload') {
      // Parser failure is still a failing view, rather than a success receipt.
      response.data.data.messages = [{ id: 'bad', version: 'v1', direction: 'outbound', body: { unsafe: true } }];
    }
    return response;
  });
  render(<Boundary><OrderIssueReport session={session} onLeave={() => {}} /></Boundary>);
  await reportFailure();
  await waitFor(() => expect(replies).toContain('failed'));
  expect(replies).not.toContain('render');
});
it('an actual React error boundary prevents a receipt for otherwise valid installed data', async () => {
  await selectTicket();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  function FailingRender() {
    const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
    if (state.reply.conversation) throw new Error('Synthetic failing view render');
    return <OrderIssueReport session={session} onLeave={() => {}} />;
  }
  render(<Boundary><FailingRender /></Boundary>);
  await reportFailure();
  await screen.findByText('View could not render');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  expect(replies).toContain('reload'); expect(replies).not.toContain('render');
});

it.each(['wallet', 'support_conversation', 'order_detail'] as const)('an unrelated selected order complaint cannot supply %s recovery', async view => {
  kind = view; mode = 'unrelatedOrder'; await selectTicket();
  const original = session.getSnapshot().proposal!.confirmation;
  act(() => session.editReply('Preserve unrelated customer draft'));
  if (view === 'wallet') render(<WalletFunding />);
  else if (view === 'support_conversation') render(<OrderIssueReport session={session} onLeave={() => {}} />);
  else render(<OrderDetailPage />);
  await screen.findByRole('button', { name: 'Report Issue' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(calls('/recovery/context')).toHaveLength(0); expect(calls('/auth/refresh')).toHaveLength(0); expect(replies).toEqual([]);
  expect(session.getSnapshot().proposal!.confirmation).toBe(original);
  expect(session.getSnapshot().reply.body).toBe('Preserve unrelated customer draft');
});
it.each(['wallet', 'request_thread', 'support_conversation'] as const)('the %s report retains its own exact receipt and never borrows the unrelated order ticket', async view => {
  kind = view; await selectTicket();
  const original = session.getSnapshot().proposal!.confirmation;
  if (view === 'wallet') render(<WalletFunding />);
  if (view === 'request_thread') { window.history.replaceState(null, '', '/?response_id=' + responseId); render(<RequestConversation requestId={request} requestStatus="open" />); }
  if (view === 'support_conversation') render(<OrderIssueReport session={session} onLeave={() => {}} />);
  await reportFailure(); await waitFor(() => expect(replies).toContain('render'));
  expect(calls('/support/view-reports')).toHaveLength(1);
  expect(viewReport.view).toBe(view); expect(viewReport.report_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls('/recovery/context')[0].url).toContain('/SUP-VIEW-42/');
  expect(calls('/client').every(c => c.url?.includes('/SUP-VIEW-42/'))).toBe(true);
  expect(session.getSnapshot().proposal!.confirmation).toBe(original);
  expect(screen.getByText(/Report SUP-VIEW-42/)).toBeTruthy();
});
it('a lost standalone report response preserves its exact UUID/body for explicit retry and never executes before the receipt', async () => {
  kind = 'wallet'; mode = 'lostReport'; render(<WalletFunding />);
  fireEvent.click(await screen.findByRole('button', { name: 'Report Issue' }));
  fireEvent.click(screen.getByLabelText('I have reviewed this report and want to send it.'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and send report' }));
  await screen.findByText(/report result is unknown/);
  const first = body(calls('/support/view-reports')[0]);
  expect(calls('/recovery/context')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Retry same report' }));
  await waitFor(() => expect(replies).toContain('render'));
  expect(calls('/support/view-reports').map(body)).toEqual([first, first]);
  expect(calls('/auth/refresh')).toHaveLength(1);
});
it.each(['successor', 'unverified'] as const)('actual typed mounted wallet handles %s without new context or a second refresh', async condition => {
  kind = 'wallet'; mode = condition; render(<WalletFunding />); await reportFailure();
  await waitFor(() => expect(replies).toEqual(['start', 'reload', 'render']));
  if (condition === 'unverified') await screen.findByText(/original issue still needs support/);
  expect(calls('/auth/refresh')).toHaveLength(1); expect(calls('/recovery/context')).toHaveLength(1);
  for (const c of calls('/client')) expect(body(c)).toMatchObject({ client_epoch: context!.client_epoch, preserved: context!.preserved });
});

it('owner A to B to A during a lost report response cannot install a receipt or start old recovery', async () => {
  kind = 'wallet';
  const real = net.adapter.getMockImplementation()!;
  let release!: (value: unknown) => void;
  const held = new Promise(resolve => { release = resolve; });
  net.adapter.mockImplementation(async (c: InternalAxiosRequestConfig) => {
    const r = await real(c);
    if (c.url?.endsWith('/support/view-reports')) await held;
    return r;
  });
  render(<WalletFunding />);
  fireEvent.click(await screen.findByRole('button', { name: 'Report Issue' }));
  fireEvent.click(screen.getByLabelText('I have reviewed this report and want to send it.'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and send report' }));
  await waitFor(() => expect(calls('/support/view-reports')).toHaveLength(1));
  act(() => { advanceAuthSessionOwner(); useAuthStore.setState({ user: { id: 'other', role: 'buyer' } as User }); advanceAuthSessionOwner(); useAuthStore.setState({ user: { id: owner, role: 'buyer' } as User }); });
  await act(async () => { release(null); await held; });
  expect(calls('/recovery/context')).toHaveLength(0); expect(replies).toEqual([]);
  expect(screen.queryByText('Your view report is saved with support.')).toBeNull();
});
it('request selection A to B to A retains the earlier unknown report without reviving its response or recovery', async () => {
  kind = 'request_thread';
  const otherResponse = '00000000-0000-4000-8000-000000000027';
  const real = net.adapter.getMockImplementation()!;
  let release!: (value: unknown) => void;
  const held = new Promise(resolve => { release = resolve; });
  net.adapter.mockImplementation(async (c: InternalAxiosRequestConfig) => {
    if (c.url?.endsWith('/threads')) return response(c, { ...selection, threads: [...selection.threads, { response_id: otherResponse, can_send: true }] });
    const r = await real(c); if (c.url?.endsWith('/support/view-reports')) await held; return r;
  });
  render(<RequestConversation requestId={request} requestStatus="open" />);
  fireEvent.change(await screen.findByLabelText('Response for private conversation'), { target: { value: responseId } });
  fireEvent.click(await screen.findByRole('button', { name: 'Report Issue' }));
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Keep this report draft for response A' } });
  fireEvent.click(screen.getByLabelText('I have reviewed this report and want to send it.'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and send report' }));
  await waitFor(() => expect(calls('/support/view-reports')).toHaveLength(1));
  const select = screen.getByLabelText('Response for private conversation');
  fireEvent.change(select, { target: { value: otherResponse } });
  await screen.findByRole('button', { name: 'Report Issue' });
  fireEvent.change(select, { target: { value: responseId } });
  await screen.findByRole('button', { name: 'Report Issue' });
  await act(async () => { release(null); await held; });
  expect(calls('/recovery/context')).toHaveLength(0); expect(replies).toEqual([]);
  expect(screen.getByText('Keep this report draft for response A')).toBeTruthy();
  expect(calls('/support/view-reports')).toHaveLength(1);
});
