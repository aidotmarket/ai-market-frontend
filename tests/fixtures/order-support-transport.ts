import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { expect, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { confirmed, conversation, proposal } from '@/tests/support-fixtures';
import type { RecoveryContext, RecoveryKind } from '@/api/support-recovery';
import type { User } from '@/types';

export const ORDER_SUPPORT_IDS = {
  order: '00000000-0000-4000-8000-000000000010', owner: '00000000-0000-4000-8000-000000000020',
  conv: '00000000-0000-4000-8000-000000000021', responseId: '00000000-0000-4000-8000-000000000022',
  request: '00000000-0000-4000-8000-000000000023', op: '00000000-0000-4000-8000-000000000024',
  read: '00000000-0000-4000-8000-000000000025', reportConv: '00000000-0000-4000-8000-000000000026',
  freshId: '00000000-0000-4000-8000-000000000028',
} as const;
export const ORDER_SUPPORT_TOKEN = 'synthetic.' + btoa(JSON.stringify({ exp: 4102444800 })) + '.original';
export const ORDER_SUPPORT_ROTATED_TOKEN = ORDER_SUPPORT_TOKEN + '-rotated';
export const ORDER_SUPPORT_SELECTION = { contract: 'request-thread-v1', request_id: ORDER_SUPPORT_IDS.request, side: 'buyer', availability: 'enabled', threads: [{ response_id: ORDER_SUPPORT_IDS.responseId, can_send: true }] };
export const ORDER_SUPPORT_THREAD_HISTORY = { contract: 'request-thread-v1', request_id: ORDER_SUPPORT_IDS.request, response_id: ORDER_SUPPORT_IDS.responseId, can_send: true, items: [{ id: 'returned-message', request_id: ORDER_SUPPORT_IDS.request, response_id: ORDER_SUPPORT_IDS.responseId, role: 'seller', content: 'Exact restored thread', state: 'sent' }], next_cursor: null };
export const ORDER_SUPPORT_BALANCE = { user_id: ORDER_SUPPORT_IDS.owner, balance_cents: 1234, currency: 'USD' };
export const ORDER_SUPPORT_TRANSACTIONS = { transactions: [], total: 0, has_more: false };

export const currentSupportConversation = () => conversation({ conversation_id: ORDER_SUPPORT_IDS.conv, messages: [{ id: 'actual-new-message', version: 'v2', direction: 'outbound', body: 'Exact restored conversation' }] });
export const requestBody = (c: InternalAxiosRequestConfig) => typeof c.data === 'string' ? JSON.parse(c.data) : c.data;
export function syntheticFail(c: InternalAxiosRequestConfig, status = 503): never {
  throw new AxiosError('synthetic refusal', 'ERR_BAD_RESPONSE', c, null, { config: c, status, statusText: 'Refused', headers: {}, data: {} });
}
export function syntheticResponse(c: InternalAxiosRequestConfig, data: unknown) { return { config: c, data, status: 200, statusText: 'OK', headers: {} }; }

export interface OrderSupportStateBinding {
  orderId: () => string; getKind: () => RecoveryKind; getContext: () => RecoveryContext | null;
  setContext: (next: RecoveryContext | null) => void; getMode: () => string; getFailedRead: () => boolean;
  setFailedRead: (next: boolean) => void; getViewReport: () => any; setViewReport: (next: any) => void; replies: string[];
}
export interface OrderSupportRouteHandlers {
  onCustomerMessages?: (c: InternalAxiosRequestConfig) => unknown;
  onCustomerReceipts?: (c: InternalAxiosRequestConfig) => unknown;
  onConversation?: (c: InternalAxiosRequestConfig) => unknown;
}

export function installOrderSupportTransport(adapter: ReturnType<typeof vi.fn>, binding: OrderSupportStateBinding, handlers: OrderSupportRouteHandlers = {}) {
  const { owner, conv, request, op, read, reportConv } = ORDER_SUPPORT_IDS;
  const token = ORDER_SUPPORT_TOKEN, rotated = ORDER_SUPPORT_ROTATED_TOKEN;
  const ownConv = () => binding.getKind() === 'order_detail' ? conv : reportConv;
  const calls = (suffix: string) => adapter.mock.calls.map(([c]) => c as InternalAxiosRequestConfig).filter(c => c.url?.endsWith(suffix));
  const dataForView = () => {
    const kind = binding.getKind(), mode = binding.getMode();
    if (kind === 'support_conversation') return mode === 'badReadScope' ? { ...currentSupportConversation(), conversation_id: request } : currentSupportConversation();
    if (kind === 'request_thread') return { selection: ORDER_SUPPORT_SELECTION, history: ORDER_SUPPORT_THREAD_HISTORY };
    if (kind === 'wallet') return { balance: ORDER_SUPPORT_BALANCE, transactions: ORDER_SUPPORT_TRANSACTIONS };
    return { id: binding.orderId(), buyer_id: owner, seller_id: 'seller', listing_id: 'listing', amount_cents: 500,
      listing_title: 'Exact restored order', status: 'pending_fulfillment', created_at: '2026-11-07T00:00:00Z', updated_at: null, workspace_delivery: false };
  };

  advanceAuthSessionOwner();
  useAuthStore.setState({ user: { id: owner, role: 'buyer' } as User, token, isAuthenticated: true, hydrated: true, isLoading: false });
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 500, height: 100, top: 0, left: 0, bottom: 100, right: 500, x: 0, y: 0, toJSON: () => ({}) });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  window.history.replaceState(null, '', '/');
  axios.defaults.adapter = adapter as unknown as typeof axios.defaults.adapter;
  adapter.mockReset();
  adapter.mockImplementation(async (c: InternalAxiosRequestConfig) => {
    const url = c.url ?? '', kind = binding.getKind(), mode = binding.getMode(), context = binding.getContext(), failedRead = binding.getFailedRead();
    if (url.endsWith('/auth/refresh')) { if (mode === 'refresh429') syntheticFail(c, 429); return syntheticResponse(c, { access_token: rotated }); }
    if (url.endsWith('/issue-reports/proposals')) return syntheticResponse(c, proposal({ conversation_id: conv, confirmation: confirmed({ conversation_id: conv, original: kind === 'order_detail' && mode !== 'unrelatedOrder' ? { category: 'other', description: 'Order view failed', failed_operation: mode === 'renderOrder' ? 'order_detail:render_failed' : 'order_detail:normal_read_failed' } : { category: 'download_delivery', description: 'My order file was not delivered' } }) }));
    if (url.endsWith('/support/view-reports')) {
      const report = requestBody(c); binding.setViewReport(report);
      if (mode === 'lostReport' && calls('/support/view-reports').length === 1) throw new Error('lost report response');
      return syntheticResponse(c, { public_ref: 'SUP-VIEW-42', conversation_id: reportConv, received_at: '2026-11-07T00:00:00Z', status: 'in_progress', next_action: 'Support is reviewing.',
        original: { category: 'other', description: report.description, failed_operation: report.view + ':' + report.failure }, email_state: 'pending',
        acknowledgement: { id: 'view-ack', version: 'v1', direction: 'outbound', body: 'Your view report is saved with support.' } });
    }
    if (url.endsWith('/recovery/context')) { const next = requestBody(c) as RecoveryContext; binding.setContext(next); return syntheticResponse(c, { context_id: next.context_id, state: 'context_retained', revision: next.expected_revision }); }
    if (url.endsWith('/recovery/current') && mode === 'route401') syntheticFail(c, 401);
    if (url.endsWith('/recovery/current')) return syntheticResponse(c, { ticket_context: { expected_revision: context && mode === 'successor' ? 13 : 12, symptom_message_id: read, conversation_id: ownConv() },
      action: context && mode !== 'waiting' ? { operation_id: op, state: 'admitted_waiting_client', execute_once: false, refresh_count: 1, reload_count: 1, view: kind } : null,
      context_id: context && mode === 'successor' ? reportConv : context?.context_id, client_epoch: context?.client_epoch });
    if (url.endsWith('/client')) {
      if (mode === 'route401') syntheticFail(c, 401);
      const s = requestBody(c); binding.replies.push(s.phase);
      expect(c.headers.get('X-CSRF-Token')).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(s)).not.toContain(token);
      if (s.phase === 'start' && mode === 'lostStart') throw new Error('lost start');
      const r = { operation_id: op, view: kind, refresh_count: 1, reload_count: 1, execute_once: s.phase === 'start',
        state: s.phase === 'start' ? 'attempt_started' : s.phase === 'reload' ? 'read_observed' : s.phase === 'render' ? mode === 'unverified' ? 'view_loaded_original_unverified' : 'verified_view_loaded' : s.phase };
      if (s.phase === 'reload') { binding.setFailedRead(false); return syntheticResponse(c, { ...r, data: dataForView(), read_id: read, content_digest: 'c'.repeat(64) }); }
      return syntheticResponse(c, { ...r, ...(s.phase === 'render' ? { evidence_ref: read } : {}) });
    }
    if (url.endsWith('/auth/me')) return syntheticResponse(c, { id: mode === 'wrongWalletOwner' && c.headers.get('Authorization') === `Bearer ${rotated}` ? 'other' : owner, status: 'active' });
    if (url.endsWith('/wallet/balance')) return syntheticResponse(c, ORDER_SUPPORT_BALANCE);
    if (url.endsWith('/wallet/transactions')) {
      if (mode === 'wallet401' && failedRead) syntheticFail(c, 401);
      if (failedRead || (mode === 'paging20' && c.params.offset === 20)) syntheticFail(c);
      return syntheticResponse(c, { ...ORDER_SUPPORT_TRANSACTIONS, has_more: mode === 'paging20', total: mode === 'paging20' ? 41 : 0 });
    }
    if (url.endsWith('/wallet/topup')) throw new Error('unknown checkout result');
    if (url.endsWith('/customer-messages')) return handlers.onCustomerMessages ? handlers.onCustomerMessages(c) : (() => { throw new Error('unknown reply result'); })();
    if (url.endsWith('/customer-receipts') && handlers.onCustomerReceipts) return handlers.onCustomerReceipts(c);
    if (url.endsWith('/threads')) return syntheticResponse(c, ORDER_SUPPORT_SELECTION);
    if (url.endsWith('/messages')) { if (failedRead) syntheticFail(c); return syntheticResponse(c, ORDER_SUPPORT_THREAD_HISTORY); }
    if (url.endsWith('/events')) return syntheticResponse(c, []);
    if (url.endsWith('/orders/' + binding.orderId())) { if (failedRead) syntheticFail(c); return syntheticResponse(c, mode === 'renderOrder' ? { ...dataForView(), listing_title: { invalidReactChild: true } } : dataForView()); }
    if (url.endsWith('/conversation')) { if (handlers.onConversation) return handlers.onConversation(c); if (failedRead) syntheticFail(c); return syntheticResponse(c, currentSupportConversation()); }
    throw new Error('Unexpected synthetic network route: ' + url);
  });
}
