// @vitest-environment jsdom
// Purchased evidence is exercised through its real component/transport suite.
vi.mock('@/components/orders/PurchasedLicenseDisplay', () => ({default: () => <div data-purchased-evidence /> }));

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateReadOptions } from '@/api/privateReads';

const privateSupport = vi.hoisted(() => ({ openReportIssue: vi.fn() }));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAI: () => privateSupport }));
const client = vi.hoisted(() => ({ get: vi.fn() }));
const navigation = vi.hoisted(() => ({ id: 'synthetic-order' }));
vi.mock('@/api/client', () => ({ api: client }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: navigation.id }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/store/auth', () => ({
  useAuthStore: <T,>(selector: (state: { user: { id: string } }) => T) => selector({ user: { id: 'buyer-1' } }),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/TermsGate', () => ({
  useTermsGate: () => ({ ensureTermsAccepted: vi.fn(), TermsGatePrompt: () => null, checkingTerms: false }),
}));
vi.mock('@/components/orders/GatewayDeliverySection', () => ({ default: () => null }));
import OrderDetailPage from './page';

const retained = {
  id: 'synthetic-order', buyer_id: 'buyer-1', seller_id: 'seller-1', listing_id: 'listing-1',
  status: 'completed', currency: 'USD', created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z', access_expired: false,
  access_expires_at: null, purchased_version: null, newer_version_available: false,
  access_url: null, download_count: 0,
};

const cases = [
  { name: 'non-workspace canonical backend response', fields: { workspace_delivery: false, amount_cents: 12345, listing_snapshot: { title: 'Canonical purchase' } }, title: 'Canonical purchase', price: '$123.45' },
  { name: 'workspace canonical control', fields: { workspace_delivery: true, amount_cents: 12345, listing_snapshot: { title: 'Workspace purchase' } }, title: 'Workspace purchase', price: '$123.45' },
  { name: 'legacy response', fields: { workspace_delivery: false, amount: 12.34, listing_title: 'Legacy purchase' }, title: 'Legacy purchase', price: '$12.34' },
  { name: 'canonical zero over legacy amount', fields: { workspace_delivery: false, amount_cents: 0, amount: 99, listing_snapshot: { title: 'Zero purchase' } }, title: 'Zero purchase', price: '$0.00' },
  { name: 'encoded route id', id: 'order/with ?#%', fields: { amount_cents: 12345, listing_snapshot: { title: 'Encoded purchase' } }, title: 'Encoded purchase', price: '$123.45' },
];

describe('mounted order detail through the real order adapter', () => {
  beforeEach(() => {
    client.get.mockReset();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it.each(cases)('renders $name', async ({ fields, title, price, id }) => {
    navigation.id = id ?? retained.id;
    const path = `/orders/${encodeURIComponent(navigation.id)}`;
    const data = Object.freeze({ ...retained, ...fields, id: navigation.id });
    client.get.mockImplementation((url: string) => {
      if (url === path) return Promise.resolve({ data });
      if (url === `${path}/events`) return Promise.resolve({ data: [] });
      if (url === `${path}/access`) return Promise.resolve({ data: { can_download: false } });
      throw new Error(`Unexpected API request: ${url}`);
    });

    render(<OrderDetailPage />);
    await screen.findByText(`Order #${navigation.id.slice(0, 8)}`);
    expect.soft(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect.soft(screen.getByText('Amount Paid').nextElementSibling?.textContent).toBe(price);
    expect.soft(screen.queryByText('$NaN')).toBeNull();
    expect(client.get.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
    expect(client.get).toHaveBeenCalledWith(`${path}/events`, privateReadOptions);
    if (fields.workspace_delivery) {
      expect(screen.getByRole('button', { name: 'Continue to download' })).toBeTruthy();
      expect(client.get).not.toHaveBeenCalledWith(`${path}/access`, privateReadOptions);
    } else {
      await waitFor(() => expect(client.get).toHaveBeenCalledWith(`${path}/access`, privateReadOptions));
      expect(screen.queryByRole('button', { name: 'Continue to download' })).toBeNull();
    }
    expect(data).toEqual({ ...retained, ...fields, id: navigation.id });
  });
});

describe('order detail order reference', () => {
  beforeEach(() => {
    client.get.mockReset();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const serve = (data: Record<string, unknown>) => {
    const path = `/orders/${encodeURIComponent(navigation.id)}`;
    client.get.mockImplementation((url: string) => {
      if (url === path) return Promise.resolve({ data });
      if (url === `${path}/events`) return Promise.resolve({ data: [] });
      if (url === `${path}/access`) return Promise.resolve({ data: { can_download: false } });
      throw new Error(`Unexpected API request: ${url}`);
    });
  };

  it.each([
    ['7d662d0e-0000-4000-8000-00000000d1d1', 'ORD-2026-E2EB01D1'],
    ['7d662d0e-0000-4000-8000-00000000c1c1', 'ORD-2026-E2EB01C1'],
  ])('shows the backend order number for %s instead of the shared UUID prefix', async (id, orderNumber) => {
    navigation.id = id;
    serve({ ...retained, id, order_number: orderNumber, amount_cents: 100, listing_snapshot: { title: 'Shared prefix purchase' } });
    render(<OrderDetailPage />);
    expect(await screen.findByText(`Order ${orderNumber}`)).toBeTruthy();
    expect(screen.queryByText('Order #7d662d0e')).toBeNull();
  });

  it('uses the order number in the heading when there is no listing title', async () => {
    navigation.id = '7d662d0e-0000-4000-8000-00000000d1d1';
    serve({ ...retained, id: navigation.id, order_number: 'ORD-2026-E2EB01D1', amount_cents: 100, listing_title: '' });
    render(<OrderDetailPage />);
    await screen.findByText('Amount Paid');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Order ORD-2026-E2EB01D1');
  });

  it('falls back to the short UUID prefix when order_number is absent', async () => {
    navigation.id = '7d662d0e-0000-4000-8000-00000000d1d1';
    serve({ ...retained, id: navigation.id, amount_cents: 100, listing_snapshot: { title: 'Legacy purchase' } });
    render(<OrderDetailPage />);
    expect(await screen.findByText('Order #7d662d0e')).toBeTruthy();
  });
});
