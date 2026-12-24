// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { AxiosError } from 'axios';
import wire from '@/tests/fixtures/s1922-backend-wire.json';
import OrderDetailPage from '@/app/dashboard/orders/[id]/page';
import PurchaseEvidence, { PURCHASED_DESCRIPTION_CHECKED } from '@/components/orders/PurchaseEvidence';
import { ORIGINAL_SNAPSHOT_KEPT } from '@/components/orders/PurchasedLicenseDisplay';
import { DELIVERY_NOTICES, REDACTED_NOTICE, UNAVAILABLE_NOTICE, WITHDRAWN_NOTICE } from '@/lib/order-purchase-evidence';
import type { BuyerOrderDetail } from '@/types';

const ports = vi.hoisted(() => ({ get: vi.fn(), report: vi.fn(), gateway: vi.fn(), userId: 'buyer-1', orderId: 'order-1' }));
vi.mock('@/api/client', () => ({ api: { get: ports.get } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: ports.orderId }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/store/auth', () => ({ authSessionIdentity: () => ports.userId, useAuthStore: (select: (value: unknown) => unknown) => select({ user: { id: ports.userId } }) }));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAI: () => ({ openReportIssue: ports.report }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/TermsGate', () => ({ useTermsGate: () => ({
  ensureTermsAccepted: async (action: () => unknown) => action(), TermsGatePrompt: () => null, checkingTerms: false,
}) }));
vi.mock('@/components/orders/GatewayDeliverySection', () => ({ default: ({ onPresenceChange }: { onPresenceChange: (present: boolean) => void }) => {
  ports.gateway();
  useEffect(() => onPresenceChange(false), [onPresenceChange]);
  return <div>Gateway delivery check</div>;
} }));

const html = '<article><h1>Purchased v1</h1><p>Original seller evidence.</p></article>';
const approved = { state: 'approved' as const, approval_id: 'approval-v1', listing_version_id: 'version-v1',
  render_hash: bytesToHex(sha256(new TextEncoder().encode(html))), rendered_html: html, notice: null };
const base: BuyerOrderDetail = { id: 'order-1', listing_id: 'listing-1', listing_title: 'Purchased v1',
  buyer_id: 'buyer-1', seller_id: 'seller-1', seller_name: null, amount: 25, status: 'completed',
  created_at: '2026-11-01T00:00:00Z', updated_at: null, workspace_delivery: true, access_expired: false,
  purchased_presentation: approved, listing_notice: WITHDRAWN_NOTICE, delivery_access_state: 'within_order_terms' };

function documentResponse(text = 'Accepted document A (retired)', contentType = 'text/plain') {
  const bytes = new TextEncoder().encode(text);
  return { data: bytes.buffer, headers: { 'content-type': contentType, 'cache-control': 'private, no-store',
    'x-license-source-sha256': bytesToHex(sha256(bytes)) } };
}
function noDocument(detail = 'No recorded licence document is available', status = 404, code?: string) {
  return Object.assign(new AxiosError('Document refused'), { response: { status,
    data: new TextEncoder().encode(JSON.stringify({ detail, code })).buffer } });
}
function install(order: BuyerOrderDetail = base, doc: () => Promise<unknown> = async () => documentResponse()) {
  ports.get.mockImplementation((path: string) => {
    if (path === `/orders/${order.id}`) return Promise.resolve({ data: order });
    if (path === `/orders/${order.id}/events`) return Promise.resolve({ data: [{ id: 'paid', event_type: 'paid', created_at: base.created_at }] });
    if (path === `/orders/${order.id}/license-display`) return Promise.reject(noDocument());
    if (path === `/orders/${order.id}/license-document`) return doc();
    if (path === `/orders/${order.id}/access`) return Promise.resolve({ data: { can_download: true, delivery_type: 'reference', download_urls: [{ url: 'https://storage.example/file', filename: 'v1.csv' }] } });
    throw new Error(`Unexpected API request ${path}`);
  });
}
beforeEach(() => {
  ports.get.mockReset(); ports.report.mockReset(); ports.gateway.mockReset(); ports.userId = 'buyer-1'; ports.orderId = 'order-1';
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected fetch'); }));
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:accepted'), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('purchase notices and frozen evidence', () => {
  it.each([
    ['paused', null], ['hidden', null], ['withdrawn', WITHDRAWN_NOTICE], ['restricted', DELIVERY_NOTICES.restricted],
  ])('renders the purchased version after %s without reading a public listing', async (state, notice) => {
    install({ ...base, listing_notice: notice, delivery_access_state: state === 'restricted' ? state : 'within_order_terms' });
    render(<OrderDetailPage />);
    const frame = await screen.findByTitle('Listing description for the purchased version');
    expect(frame.getAttribute('srcdoc')).toBe(html);
    expect(frame.getAttribute('sandbox')).toBe('');
    if (notice) expect(screen.getByText(notice)).toBeTruthy();
    expect(await screen.findByText('Accepted document A (retired)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Original licence record' }).getAttribute('href')).toBe('/dashboard/orders/order-1/license-record');
    expect(screen.getByText('Amount Paid').nextElementSibling?.textContent).toBe('$25.00');
    expect(screen.getByText('Payment received')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Report a problem' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Report Issue' })).toBeNull();
    expect(ports.report).not.toHaveBeenCalled();
    expect(ports.get.mock.calls.every(([path]) => path.startsWith('/orders/'))).toBe(true);
  });

  it('uses the exact redaction notice and keeps delivery available', async () => {
    install({ ...base, purchased_presentation: { ...approved, state: 'redacted', rendered_html: null, notice: REDACTED_NOTICE } });
    render(<OrderDetailPage />);
    expect(await screen.findByText(REDACTED_NOTICE)).toBeTruthy();
    expect(screen.queryByTitle('Listing description for the purchased version')).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue to download' })).toBeTruthy();
    expect(await screen.findByText('Accepted document A (retired)')).toBeTruthy();
  });

  it('shows both backend notices without a description for an order with no licence entitlement', async () => {
    const notice = 'Removed by ai.market.';
    const presentation = { state: 'unavailable' as const, notice: 'Listing description is unavailable for this order.' };
    install({ ...base, status: 'cancelled', listing_title: 'Taken-down purchased listing',
      purchased_presentation: presentation, listing_notice: notice, delivery_access_state: 'restricted' },
    async () => { throw noDocument(undefined, 404, 'STANDARD_LICENSE_NO_DOCUMENT'); });
    render(<OrderDetailPage />);
    expect(await screen.findByText('Taken-down purchased listing')).toBeTruthy();
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByText(presentation.notice)).toBeTruthy();
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Delivery unavailable' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Listing description at purchase' })).toBeNull();
    expect(screen.queryByTitle('Listing description for the purchased version')).toBeNull();
    expect(screen.queryByTitle('Original seller evidence for purchased version')).toBeNull();
  });

  it.each([
    ['unpaid', 'created'], ['cancelled', 'cancelled'], ['revoked', 'completed'], ['fully refunded', 'refunded'],
  ] as const)('keeps gated licence metadata on a %s order without any description preview', async (_entitlement, status) => {
    const f = wire.purchased[0];
    const display = { ...f, retained_presentation: { ...f.retained_presentation!,
      presentation: { ...f.retained_presentation!.presentation, rendered_html: null } } };
    const order = { ...base, id: f.order_id, listing_id: f.listing_id, status,
      purchased_presentation: { state: 'unavailable' as const, notice: 'Listing description is unavailable for this order.' },
      listing_notice: 'Removed by ai.market.', delivery_access_state: 'restricted' };
    ports.orderId = order.id;
    install(order, async () => { throw noDocument(undefined, 404, 'STANDARD_LICENSE_NO_DOCUMENT'); });
    const get = ports.get.getMockImplementation()!;
    ports.get.mockImplementation((path: string, ...args: unknown[]) => path === `/orders/${order.id}/license-display`
      ? Promise.resolve({ data: display, headers: { 'cache-control': 'private, no-store' } }) : get(path, ...args));
    const view = render(<OrderDetailPage />);
    expect(await screen.findByText(f.instrument_display!.license_label!)).toBeTruthy();
    expect(screen.getByText(f.instrument_display!.notice)).toBeTruthy();
    expect(screen.getByText(f.retained_presentation!.notice)).toBeTruthy();
    expect(screen.getByText(ORIGINAL_SNAPSHOT_KEPT)).toBeTruthy();
    const snapshotValue = within(await screen.findByRole('region', { name: 'Order technical details' })).getByText(f.original_snapshot_hash);
    expect(screen.getAllByText(f.original_snapshot_hash)).toEqual([snapshotValue]);
    expect(snapshotValue.closest('details')?.open).toBe(false);
    expect(view.container.querySelector('iframe')).toBeNull();
    expect(screen.queryByText('Purchased licence display is unavailable. Your original licence record and purchase access remain available separately.')).toBeNull();
  });

  it.each([undefined, null])('shows the unavailable sentence for a pre-C3 order with absent evidence fields: %s', missing => {
    render(<PurchaseEvidence order={{ ...base, purchased_presentation: missing, listing_notice: missing }} />);
    expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeTruthy();
    expect(screen.queryByTitle('Listing description for the purchased version')).toBeNull();
  });

  it.each([
    null,
    { state: 'unavailable' as const, notice: UNAVAILABLE_NOTICE },
    { ...approved, render_hash: '0'.repeat(64) },
    { ...approved, listing_version_id: null },
    { ...approved, state: 'unavailable' as const },
  ])('fails closed for unavailable or damaged presentation %o', presentation => {
    render(<PurchaseEvidence order={{ ...base, purchased_presentation: presentation }} />);
    expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeTruthy();
    expect(screen.queryByTitle('Listing description for the purchased version')).toBeNull();
  });

  it('keeps the purchased standard instrument alongside the C3 evidence without a missing-document sentence', async () => {
    const display = wire.purchased[0];
    const order = { ...base, id: display.order_id, listing_id: display.listing_id };
    ports.orderId = order.id;
    install(order, async () => { throw noDocument(undefined, 404, 'STANDARD_LICENSE_NO_DOCUMENT'); });
    const get = ports.get.getMockImplementation()!;
    ports.get.mockImplementation((path: string, ...args: unknown[]) => path === `/orders/${order.id}/license-display`
      ? Promise.resolve({ data: display, headers: { 'cache-control': 'private, no-store' } }) : get(path, ...args));
    render(<OrderDetailPage />);
    expect(await screen.findByText(display.instrument_display!.license_label!)).toBeTruthy();
    expect(screen.getByText(display.instrument_display!.notice)).toBeTruthy();
    expect(screen.getByText(ORIGINAL_SNAPSHOT_KEPT)).toBeTruthy();
    const snapshotValue = within(await screen.findByRole('region', { name: 'Order technical details' })).getByText(display.original_snapshot_hash);
    expect(screen.getAllByText(display.original_snapshot_hash)).toEqual([snapshotValue]);
    expect(snapshotValue.closest('details')?.open).toBe(false);
    expect(screen.getAllByTitle('Listing description for the purchased version')).toHaveLength(1);
    expect(screen.queryByTitle('Original seller evidence for purchased version')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Original licence record' })).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Loading accepted licence document…')).toBeNull());
    expect(screen.queryByText('No recorded licence document is available')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Accepted licence document' })).toBeNull();
  });

  it.each(['NO_RECORDED_DOCUMENT', undefined])('shows the pre-snapshot state for code %s without creating document content', async code => {
    install({ ...base, purchased_presentation: { state: 'unavailable', notice: UNAVAILABLE_NOTICE } }, async () => { throw noDocument(undefined, 404, code); });
    render(<OrderDetailPage />);
    expect(await screen.findByText('No recorded licence document is available')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download accepted licence' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue to download' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Original licence record' })).toBeTruthy();
  });

  it('preserves the seller order view with private evidence and the seller licence record', async () => {
    ports.userId = 'seller-1'; install(); render(<OrderDetailPage />);
    expect(await screen.findByTitle('Listing description for the purchased version')).toBeTruthy();
    expect(await screen.findByText('Accepted document A (retired)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Original licence record' }).getAttribute('href')).toBe('/dashboard/sales/order-1/license-record');
    expect(screen.queryByRole('button', { name: 'Continue to download' })).toBeNull();
    expect(ports.gateway).not.toHaveBeenCalled();
    expect(screen.queryByText(WITHDRAWN_NOTICE)).toBeNull();
    expect(screen.getByText('Withdrawn')).toBeTruthy();
  });
});

describe('delivery_access_state gates every delivery UI', () => {
  for (const workspace of [true, false]) {
    it.each(['within_order_terms', 'restricted', 'destroyed', 'unavailable', 'future_state'])('handles %s with workspace=' + workspace, async state => {
      install({ ...base, workspace_delivery: workspace, delivery_access_state: state,
        listing_notice: state === 'restricted' || state === 'destroyed' ? DELIVERY_NOTICES[state] : null });
      render(<OrderDetailPage />);
      await screen.findByText('Order #order-1');
      const allowed = state === 'within_order_terms';
      if (allowed) {
        expect(await screen.findByRole('button', { name: workspace ? 'Continue to download' : 'Download v1.csv' })).toBeTruthy();
        expect(ports.gateway).toHaveBeenCalled();
      } else {
        expect(screen.getByRole('heading', { name: 'Delivery unavailable' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Continue to download|Download v1.csv/ })).toBeNull();
        expect(ports.gateway).not.toHaveBeenCalled();
        expect(ports.get.mock.calls.some(([path]) => path.endsWith('/access'))).toBe(false);
      }
      expect(await screen.findByText('Accepted document A (retired)')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Original licence record' })).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Report a problem' })).toBeTruthy();
    });
  }
  it.each(['restricted', 'destroyed', 'unavailable'])('does not mount pending Workspace recovery when %s', async state => {
    install({ ...base, status: 'pending_delivery', delivery_access_state: state });
    render(<OrderDetailPage />);
    await screen.findByRole('heading', { name: 'Delivery unavailable' });
    expect(ports.get.mock.calls.some(([path]) => /prepare|delivery|access/.test(path))).toBe(false);
    expect(screen.queryByRole('button', { name: /Retry|download/i })).toBeNull();
  });
});

describe('accepted document through the order', () => {
  it('views document A and downloads A with the exact order-bound download=0|1 contract', async () => {
    install();
    const create = vi.fn(() => 'blob:accepted'); const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<OrderDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download accepted licence' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const reads = ports.get.mock.calls.filter(([path]) => path.endsWith('/license-document'));
    expect(reads.map(([, options]) => options.params)).toEqual([{ download: 0 }, { download: 1 }]);
    for (const [, options] of reads) expect(options).toMatchObject({ adapter: 'fetch', fetchOptions: { cache: 'no-store' }, responseType: 'arraybuffer' });
    expect(ports.get.mock.calls.some(([path]) => path.startsWith('/listings/'))).toBe(false);
  });

  it('reads the accepted PDF and revokes its private object URL on unmount', async () => {
    install(base, async () => documentResponse('%PDF-1.4 Accepted document A', 'application/pdf'));
    const view = render(<OrderDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Read accepted licence PDF' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('object')?.getAttribute('data')).toBe('blob:accepted');
    expect(dialog.querySelector('object')?.getAttribute('type')).toBe('application/pdf');
    expect(screen.getByRole('link', { name: 'Open in new tab' }).getAttribute('href')).toBe('blob:accepted');
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:accepted');
  });

  it.each(['missing bytes', 'forbidden', 'other missing document', 'document unavailable', 'unknown code', 'non-JSON body', 'hash mismatch', 'public cache'])('renders %s as unavailable without inventing a pre-snapshot state', async reason => {
    install(base, async () => {
      if (reason === 'missing bytes') throw noDocument('Licence document unavailable', 503);
      if (reason === 'forbidden') throw noDocument('Access denied', 403);
      if (reason === 'other missing document') throw noDocument('Licence document not found');
      if (reason === 'document unavailable') throw noDocument(undefined, 404, 'DOCUMENT_UNAVAILABLE');
      if (reason === 'unknown code') throw noDocument(undefined, 404, 'UNKNOWN_DOCUMENT');
      if (reason === 'non-JSON body') throw Object.assign(new AxiosError('Proxy error'), { response: { status: 404, data: new TextEncoder().encode('<html>Not found</html>').buffer } });
      const value = documentResponse();
      if (reason === 'hash mismatch') value.headers['x-license-source-sha256'] = '0'.repeat(64);
      else value.headers['cache-control'] = 'public, max-age=600';
      return value;
    });
    render(<OrderDetailPage />);
    expect(await screen.findByText('We could not load your licence document just now. Contact support for a copy.')).toBeTruthy();
    expect(screen.queryByText('No recorded licence document is available')).toBeNull();
    expect(screen.queryByText('Accepted document A (retired)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download accepted licence' })).toBeNull();
  });

  it('discards a late accepted-document response when the account changes', async () => {
    let finish!: (value: unknown) => void;
    install(base, () => new Promise(resolve => { finish = resolve; }));
    const view = render(<OrderDetailPage />);
    await waitFor(() => expect(ports.get.mock.calls.some(([path]) => path.endsWith('/license-document'))).toBe(true));
    expect(screen.getByText('Loading accepted licence document…')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Accepted licence document' })).toBeNull();
    const signal = ports.get.mock.calls.find(([path]) => path.endsWith('/license-document'))![1].signal as AbortSignal;
    ports.userId = 'other-user';
    view.rerender(<OrderDetailPage />);
    await act(async () => finish(documentResponse('Private accepted text')));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('Private accepted text')).toBeNull();
  });
});

describe('order page reading order', () => {
  const before = (first: Element, second: Element) =>
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  it('puts the summary, then the download, then actions, licence, description and technical details', async () => {
    install({ ...base, workspace_delivery: false, listing_notice: null });
    const view = render(<OrderDetailPage />);
    const download = await screen.findByRole('button', { name: 'Download v1.csv' });
    const description = await screen.findByTitle('Listing description for the purchased version');
    const licence = await screen.findByText('Accepted document A (retired)');
    const technical = await screen.findByRole('region', { name: 'Order technical details' });
    const title = screen.getByRole('heading', { level: 1 });
    expect(title.textContent).toBe('Purchased v1');
    for (const label of ['Seller', 'Amount Paid', 'Purchase Date']) before(screen.getByText(label), download);
    before(screen.getByText('Completed'), download);
    before(title, download);
    before(download, screen.getByRole('heading', { name: 'Actions' }));
    before(screen.getByRole('heading', { name: 'Actions' }), screen.getByRole('region', { name: 'Report a problem' }));
    before(screen.getByRole('region', { name: 'Report a problem' }), licence);
    before(licence, description);
    before(description, technical);
    const sections = Array.from(view.container.querySelectorAll('[data-order-section]'), (node) => node.getAttribute('data-order-section'));
    expect(sections).toEqual(['summary', 'download', 'actions', 'licence', 'description', 'technical']);
  });

  it.each(['restricted', 'destroyed', 'unavailable'] as const)('keeps a %s delivery notice prominent and first after the summary', async (state) => {
    install({ ...base, workspace_delivery: false, delivery_access_state: state,
      listing_notice: state === 'unavailable' ? null : DELIVERY_NOTICES[state] });
    const view = render(<OrderDetailPage />);
    const alert = (await screen.findByRole('heading', { name: 'Delivery unavailable' })).closest('[role="alert"]')!;
    expect(alert).toBeTruthy();
    expect(within(alert as HTMLElement).getByText(DELIVERY_NOTICES[state])).toBeTruthy();
    expect(screen.getAllByText(DELIVERY_NOTICES[state])).toHaveLength(1);
    expect(screen.getAllByRole('heading', { name: 'Delivery unavailable' })).toHaveLength(1);
    const downloadArea = view.container.querySelector('[data-order-section="download"]')!;
    expect(downloadArea.firstElementChild).toBe(alert);
    before(screen.getByText('Amount Paid'), alert);
    before(alert, screen.getByRole('heading', { name: 'Actions' }));
    before(alert, await screen.findByText('Accepted document A (retired)'));
    before(alert, await screen.findByTitle('Listing description for the purchased version'));
    expect(screen.queryByRole('button', { name: /Continue to download|Download v1.csv/ })).toBeNull();
  });

  it('keeps the exact version and description values inside closed Technical details', async () => {
    install({ ...base, listing_notice: null });
    render(<OrderDetailPage />);
    await screen.findByTitle('Listing description for the purchased version');
    expect(screen.getByText(PURCHASED_DESCRIPTION_CHECKED)).toBeTruthy();
    const technical = screen.getByRole('region', { name: 'Order technical details' });
    const details = technical.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(within(technical).getByText('Technical details').tagName).toBe('SUMMARY');
    for (const value of [approved.render_hash, approved.listing_version_id]) {
      expect(screen.getAllByText(value)).toEqual([within(details).getByText(value)]);
    }
    const visible = document.body.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details').forEach((node) => node.remove());
    expect(visible.textContent).not.toContain(approved.render_hash);
    expect(visible.textContent).not.toMatch(/hash|digest|render/i);
  });

  it('keeps the unavailable warning and no technical values when the description does not match', async () => {
    install({ ...base, listing_notice: null, purchased_presentation: { ...approved, render_hash: 'f'.repeat(64) } });
    render(<OrderDetailPage />);
    expect(await screen.findByText(UNAVAILABLE_NOTICE)).toBeTruthy();
    expect(screen.queryByText(PURCHASED_DESCRIPTION_CHECKED)).toBeNull();
    expect(screen.queryByTitle('Listing description for the purchased version')).toBeNull();
    expect(screen.queryByText('f'.repeat(64))).toBeNull();
    expect(screen.queryByRole('region', { name: 'Order technical details' })).toBeNull();
  });

  const licenceSection = (container: HTMLElement) => container.querySelector('[data-order-section="licence"]')!;

  it('says a mismatched description once, as an alert under the summary and before Actions and the licence', async () => {
    install({ ...base, workspace_delivery: false, listing_notice: null, purchased_presentation: { ...approved, render_hash: 'f'.repeat(64) } });
    const view = render(<OrderDetailPage />);
    await screen.findByRole('button', { name: 'Download v1.csv' });
    await screen.findByText('Accepted document A (retired)');
    const [notice] = screen.getAllByText(UNAVAILABLE_NOTICE);
    expect(screen.getAllByText(UNAVAILABLE_NOTICE)).toHaveLength(1);
    const alert = notice.closest('[data-notice="evidence-unavailable"]')!;
    expect(alert.getAttribute('role')).toBe('status');
    expect(alert.className).toContain('bg-red-50');
    expect(alert.className).toContain('border-red-200');
    expect(alert.closest('[data-order-section]')?.getAttribute('data-order-section')).toBe('notices');
    before(screen.getByText('Amount Paid'), alert);
    before(alert, screen.getByRole('button', { name: 'Download v1.csv' }));
    before(alert, screen.getByRole('heading', { name: 'Actions' }));
    before(alert, licenceSection(view.container));
    const sections = Array.from(view.container.querySelectorAll('[data-order-section]'), (node) => node.getAttribute('data-order-section'));
    expect(sections).toEqual(['summary', 'notices', 'download', 'actions', 'licence']);
    expect(screen.queryByRole('region', { name: 'Purchased listing evidence' })).toBeNull();
  });

  it.each([
    ['an unavailable record', { state: 'unavailable' as const, notice: UNAVAILABLE_NOTICE }, UNAVAILABLE_NOTICE],
    ['an order with no entitlement', { state: 'unavailable' as const, notice: 'Listing description is unavailable for this order.' }, 'Listing description is unavailable for this order.'],
    ['a response without a presentation', undefined, UNAVAILABLE_NOTICE],
  ])('shows the notice for %s in amber, not in the red of a mismatch', async (_case, presentation, text) => {
    install({ ...base, workspace_delivery: false, listing_notice: null, purchased_presentation: presentation });
    render(<OrderDetailPage />);
    await screen.findByText(text);
    await screen.findByRole('button', { name: 'Download v1.csv' });
    expect(screen.getAllByText(text)).toHaveLength(1);
    const notice = screen.getByText(text).closest('[data-notice="evidence-unavailable"]')!;
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.closest('[data-order-section]')?.getAttribute('data-order-section')).toBe('notices');
    expect(notice.className).toContain('bg-amber-50');
    expect(notice.className).not.toContain('bg-red-50');
    expect(notice.className).not.toContain('border-red-200');
  });

  it.each([['buyer-1', WITHDRAWN_NOTICE], ['seller-1', 'Withdrawn']])('says the withdrawn listing once under the summary for %s, before Actions and the licence', async (user, text) => {
    ports.userId = user;
    install({ ...base, workspace_delivery: false });
    const view = render(<OrderDetailPage />);
    await screen.findByTitle('Listing description for the purchased version');
    await screen.findByText('Accepted document A (retired)');
    expect(screen.getAllByText(text)).toHaveLength(1);
    expect(screen.queryByText(user === 'buyer-1' ? 'Withdrawn' : WITHDRAWN_NOTICE)).toBeNull();
    const notice = screen.getByText(text);
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.className).toContain('bg-amber-50');
    expect(notice.closest('[data-order-section]')?.getAttribute('data-order-section')).toBe('notices');
    before(screen.getByText('Amount Paid'), notice);
    const downloadArea = view.container.querySelector('[data-order-section="download"]');
    if (downloadArea) before(notice, downloadArea);
    before(notice, screen.getByRole('heading', { name: 'Actions' }));
    before(notice, licenceSection(view.container));
    const description = view.container.querySelector('[data-order-section="description"]')!;
    expect(description.textContent).not.toContain(text);
  });

  it('keeps the withdrawn notice and the unavailable alert together and once when both apply', async () => {
    install({ ...base, purchased_presentation: { ...approved, render_hash: 'f'.repeat(64) } });
    const view = render(<OrderDetailPage />);
    await screen.findByText('Accepted document A (retired)');
    expect(screen.getAllByText(WITHDRAWN_NOTICE)).toHaveLength(1);
    expect(screen.getAllByText(UNAVAILABLE_NOTICE)).toHaveLength(1);
    const notices = view.container.querySelector('[data-order-section="notices"]')!;
    expect(within(notices as HTMLElement).getByText(WITHDRAWN_NOTICE)).toBeTruthy();
    expect(within(notices as HTMLElement).getByText(UNAVAILABLE_NOTICE)).toBeTruthy();
    expect(view.container.querySelector('[data-order-section="description"]')).toBeNull();
  });

  it('makes Actions an h2 after the h1 with no skipped level', async () => {
    ports.userId = 'seller-1';
    install({ ...base, status: 'created', listing_notice: null });
    const view = render(<OrderDetailPage />);
    await screen.findByText('Accepted document A (retired)');
    expect(screen.getByRole('heading', { name: 'Actions' }).tagName).toBe('H2');
    const levels = Array.from(view.container.querySelectorAll('h1, h2, h3, h4, h5, h6'), (node) => Number(node.tagName[1]));
    expect(levels[0]).toBe(1);
    levels.forEach((level, index) => { if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1] + 1); });
  });

  it('renders no download area when there is nothing to download or say there', async () => {
    ports.userId = 'seller-1';
    install({ ...base, status: 'created', listing_notice: null });
    const view = render(<OrderDetailPage />);
    await screen.findByText('Accepted document A (retired)');
    expect(view.container.querySelector('[data-order-section="download"]')).toBeNull();
    expect(view.container.querySelector('[data-order-section="notices"]')).toBeNull();
    const sections = Array.from(view.container.querySelectorAll('[data-order-section]'), (node) => node.getAttribute('data-order-section'));
    expect(sections).toEqual(['summary', 'actions', 'licence', 'description', 'technical']);
  });
});
