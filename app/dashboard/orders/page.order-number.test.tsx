// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OrdersListPage from './page';

const ordersApi = vi.hoisted(() => ({ getMyOrders: vi.fn() }));
const transactionsApi = vi.hoisted(() => ({ getMyTransactions: vi.fn() }));
vi.mock('@/api/orders', () => ordersApi);
vi.mock('@/api/transactions', () => transactionsApi);
vi.mock('@/components/orders/OrderVersionAccessSummary', () => ({ default: () => null }));

const base = {
  listing_id: 'listing-1', listing_title: 'Shared prefix purchase', seller_name: 'Seller',
  amount: 12, status: 'fulfilled', created_at: '2026-08-20T00:00:00Z', updated_at: null,
};

beforeEach(() => { transactionsApi.getMyTransactions.mockResolvedValue([]); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('shows distinct order numbers for orders sharing a UUID prefix in the desktop table and mobile cards', async () => {
  ordersApi.getMyOrders.mockResolvedValue([
    { ...base, id: '7d662d0e-0000-4000-8000-00000000d1d1', order_number: 'ORD-2026-E2EB01D1' },
    { ...base, id: '7d662d0e-0000-4000-8000-00000000c1c1', order_number: 'ORD-2026-E2EB01C1' },
  ]);
  const { container } = render(<OrdersListPage />);
  const table = await screen.findByRole('table');
  const desktop = within(table);
  expect(desktop.getByRole('link', { name: 'ORD-2026-E2EB01D1' }).getAttribute('href')).toBe('/dashboard/orders/7d662d0e-0000-4000-8000-00000000d1d1');
  expect(desktop.getByRole('link', { name: 'ORD-2026-E2EB01C1' }).getAttribute('href')).toBe('/dashboard/orders/7d662d0e-0000-4000-8000-00000000c1c1');
  const mobile = within(container.querySelector<HTMLElement>('.md\\:hidden')!);
  expect(mobile.getByText('ORD-2026-E2EB01D1')).toBeTruthy();
  expect(mobile.getByText('ORD-2026-E2EB01C1')).toBeTruthy();
  expect(screen.queryByText('#7d662d0e')).toBeNull();
});

it('falls back to the short UUID prefix when order_number is absent', async () => {
  ordersApi.getMyOrders.mockResolvedValue([{ ...base, id: '7d662d0e-0000-4000-8000-00000000d1d1' }]);
  render(<OrdersListPage />);
  await screen.findByRole('table');
  expect(screen.getAllByText('#7d662d0e')).toHaveLength(2);
});
