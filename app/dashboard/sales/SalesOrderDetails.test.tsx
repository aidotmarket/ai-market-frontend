// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SellerOrder } from '@/types';
import SalesOrderDetails from './SalesOrderDetails';

const client = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/api/client', () => ({ api: client }));

const order: SellerOrder = {
  id: 'sale-1', order_number: 'SALE-001', listing_id: 'listing-1', listing_title: 'Test dataset',
  buyer_email: 'buyer@example.com', amount_cents: 100000, seller_amount_cents: 95000,
  status: 'delivered', needs_action: false, created_at: null, paid_at: null,
  delivered_at: null, completed_at: null,
};
const autoConfirm = '2026-11-26T12:00:00Z';
const confirmed = '2026-11-25T12:00:00Z';

function expandDetails(button: HTMLElement) {
  const panelId = button.getAttribute('aria-controls')!;
  expect(panelId).toBeTruthy();
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById(panelId)).toBeNull();

  fireEvent.click(button);

  expect(button.getAttribute('aria-expanded')).toBe('true');
  const panel = document.getElementById(panelId);
  expect(panel).not.toBeNull();
  return within(panel!);
}

function renderAndExpand(sale: SellerOrder = order) {
  render(<SalesOrderDetails order={sale} />);
  expect(client.get).not.toHaveBeenCalled();
  return expandDetails(screen.getByRole('button', { name: 'Order details' }));
}

describe('Sales order details', () => {
  beforeEach(() => {
    client.get.mockReset().mockResolvedValue({ data: {
      id: order.id, status: 'delivered', auto_confirm_at: autoConfirm, confirmed_at: null,
    } });
  });
  afterEach(cleanup);

  it('reads only the expanded sale and shows its expected date while awaiting confirmation', async () => {
    render(<>
      <SalesOrderDetails order={order} />
      <SalesOrderDetails order={{ ...order, id: 'sale-2' }} />
    </>);
    expect(client.get).not.toHaveBeenCalled();

    const [first, second] = screen.getAllByRole('button', { name: 'Order details' });
    const secondPanelId = second.getAttribute('aria-controls')!;
    expect(secondPanelId).toBeTruthy();
    expect(secondPanelId).not.toBe(first.getAttribute('aria-controls'));
    const expanded = expandDetails(first);
    expect((await expanded.findByRole('time')).getAttribute('datetime')).toBe(autoConfirm);
    expect(expanded.getByText('Expected auto-confirmation')).toBeTruthy();
    expect(expanded.queryByText('Confirmed')).toBeNull();
    expect(second.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(secondPanelId)).toBeNull();
    expect(client.get).toHaveBeenCalledExactlyOnceWith('/orders/sale-1', expect.objectContaining({
      fetchOptions: { cache: 'no-store' }, signal: expect.any(AbortSignal),
    }));
  });

  it('aborts in-flight reads when the panel collapses or unmounts', () => {
    client.get.mockReturnValue(new Promise(() => {}));
    const { unmount } = render(<SalesOrderDetails order={order} />);
    const button = screen.getByRole('button', { name: 'Order details' });
    expect(client.get).not.toHaveBeenCalled();

    expect(expandDetails(button).getByRole('status').textContent).toBe('Loading order details…');
    const firstSignal: AbortSignal = client.get.mock.calls[0][1].signal;
    expect(firstSignal.aborted).toBe(false);

    fireEvent.click(button);

    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeNull();
    expect(firstSignal.aborted).toBe(true);

    expect(expandDetails(button).getByRole('status').textContent).toBe('Loading order details…');
    expect(client.get).toHaveBeenCalledTimes(2);
    const secondSignal: AbortSignal = client.get.mock.calls[1][1].signal;
    expect(secondSignal.aborted).toBe(false);
    unmount();
    expect(secondSignal.aborted).toBe(true);
  });

  it.each(['delivered', 'completed'] as const)('shows only the actual date when confirmed with status %s', async (status) => {
    client.get.mockResolvedValue({ data: { id: order.id, status, auto_confirm_at: autoConfirm, confirmed_at: confirmed } });
    const expanded = renderAndExpand({ ...order, status });
    expect((await expanded.findByRole('time')).getAttribute('datetime')).toBe(confirmed);
    expect(expanded.getByText('Confirmed')).toBeTruthy();
    expect(expanded.queryByText('Expected auto-confirmation')).toBeNull();
  });

  it.each(['disputed', 'refunded', 'completed'])('hides a stale expected date when the order is now %s', async (status) => {
    client.get.mockResolvedValue({ data: { id: order.id, status, auto_confirm_at: autoConfirm, confirmed_at: null } });
    const expanded = renderAndExpand();
    await expanded.findByText('No confirmation date available.');
    expect(expanded.queryByRole('time')).toBeNull();
    expect(expanded.queryByText('Expected auto-confirmation')).toBeNull();
    expect(expanded.queryByText('Confirmed')).toBeNull();
  });

  it('reports that no automatic confirmation date is scheduled for a delivered order', async () => {
    client.get.mockResolvedValue({ data: { id: order.id, status: 'delivered', auto_confirm_at: null } });
    const expanded = renderAndExpand();
    await expanded.findByText('No automatic confirmation date is scheduled for this order');
    expect(expanded.queryByRole('time')).toBeNull();
  });

  const paidOrder = {
    ...order, amount_cents: 2500, seller_amount_cents: 2375, paid_at: '2026-11-18T12:00:00Z',
  };

  it.each([
    [109, 'A card processing fee applies to this sale’s payout.'],
    [0, 'No card processing fee applies to this sale’s payout.'],
  ])('shows frozen card fee recovery of %s cents and the posted net payout', async (recovery, copy) => {
    client.get.mockResolvedValueOnce({ data: { id: order.id, status: 'completed', confirmed_at: confirmed } })
      .mockResolvedValueOnce({ data: { seller_statement: {
        R: recovery, fee_snapshot_state: 'frozen', net_transfer_cents: 2266,
        provider_ids: { transfer_id: 'transfer-private' },
      } } });
    const expanded = renderAndExpand({ ...paidOrder, status: 'completed' });
    expect(await expanded.findByText(copy)).toBeTruthy();
    expect(expanded.getByText('Net payout transferred')).toBeTruthy();
    expect(expanded.getByText('$22.66')).toBeTruthy();
    expect(expanded.queryByText('transfer-private')).toBeNull();
    expect(client.get).toHaveBeenCalledWith('/orders/sale-1/money-statement', expect.objectContaining({
      fetchOptions: { cache: 'no-store' }, signal: expect.any(AbortSignal),
    }));
  });

  it('shows a known fee without treating an unposted transfer as a zero payout', async () => {
    client.get.mockResolvedValueOnce({ data: { id: order.id, status: 'delivered', auto_confirm_at: autoConfirm } })
      .mockResolvedValueOnce({ data: { seller_statement: {
        R: 109, fee_snapshot_state: 'frozen', net_transfer_cents: 0, provider_ids: { transfer_id: null },
      } } });
    const expanded = renderAndExpand(paidOrder);
    expect(await expanded.findByText('A card processing fee applies to this sale’s payout.')).toBeTruthy();
    expect(expanded.getByText('Net payout transfers after delivery is confirmed, and the transferred amount will appear here.')).toBeTruthy();
    expect(expanded.queryByText('Net payout will appear here once your payout transfer is posted.')).toBeNull();
    expect(expanded.queryByText('Net payout transferred')).toBeNull();
    expect(expanded.queryByText('$0.00')).toBeNull();
    expect(expanded.queryByText('$23.75')).toBeNull();
    expect(expanded.getByText('Expected auto-confirmation')).toBeTruthy();
  });

  it('tells sellers a completed sale is waiting on its payout transfer instead of showing zero', async () => {
    client.get.mockResolvedValueOnce({ data: { id: order.id, status: 'completed', confirmed_at: confirmed } })
      .mockResolvedValueOnce({ data: { seller_statement: {
        R: 109, fee_snapshot_state: 'frozen', net_transfer_cents: 0, provider_ids: { transfer_id: null },
      } } });
    const expanded = renderAndExpand({ ...paidOrder, status: 'completed' });
    expect(await expanded.findByText('Net payout will appear here once your payout transfer is posted.')).toBeTruthy();
    expect(expanded.queryByText('Net payout transfers after delivery is confirmed, and the transferred amount will appear here.')).toBeNull();
    expect(expanded.queryByText('Net payout transferred')).toBeNull();
    expect(expanded.queryByText('$0.00')).toBeNull();
    expect(expanded.queryByText('$23.75')).toBeNull();
  });

  it.each(['refunded', 'disputed'] as const)(
    'does not promise a payout transfer for a %s sale with an unposted transfer',
    async (status) => {
      client.get.mockResolvedValueOnce({ data: { id: order.id, status, confirmed_at: null } })
        .mockResolvedValueOnce({ data: { seller_statement: {
          R: 109, fee_snapshot_state: 'frozen', net_transfer_cents: 0, provider_ids: { transfer_id: null },
        } } });
      const expanded = renderAndExpand({ ...paidOrder, status });
      expect(await expanded.findByText('Net payout amount unavailable.')).toBeTruthy();
      expect(expanded.queryByText(/Net payout transfers after delivery/)).toBeNull();
      expect(expanded.queryByText(/once your payout transfer is posted/)).toBeNull();
      expect(expanded.queryByText('Net payout transferred')).toBeNull();
      expect(expanded.queryByText('$0.00')).toBeNull();
      expect(expanded.queryByText('$23.75')).toBeNull();
    },
  );

  it.each([
    ['delivered', '404', { response: { status: 404 } }],
    ['delivered', 'network error', new Error('Network failure')],
    ['completed', '404', { response: { status: 404 } }],
    ['completed', 'network error', new Error('Network failure')],
  ] as const)('shows a neutral payout line for a %s sale when the money statement read fails (%s)', async (status, _label, error) => {
    client.get.mockResolvedValueOnce({ data: { id: order.id, status, auto_confirm_at: null, confirmed_at: null } })
      .mockRejectedValueOnce(error);
    const expanded = renderAndExpand({ ...paidOrder, status });
    expect(await expanded.findByText('Any applicable card processing fee is deducted at payout.')).toBeTruthy();
    expect(expanded.getByText('Net payout amount unavailable.')).toBeTruthy();
    expect(expanded.queryByText(/Net payout transfers after delivery/)).toBeNull();
    expect(expanded.queryByText(/once your payout transfer is posted/)).toBeNull();
    expect(expanded.queryByText('$0.00')).toBeNull();
    expect(expanded.queryByText('$23.75')).toBeNull();
  });

  it('shows the pending delivery instruction without fetching order or transaction data', () => {
    const expanded = renderAndExpand({ ...paidOrder, status: 'pending_delivery', needs_action: true });
    expect(expanded.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe('/docs/claude');
    expect(expanded.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/docs/claude']);
    expect(expanded.getByText(/mark this order as delivered through your connected AI assistant/).textContent)
      .toBe('After you deliver the files, mark this order as delivered through your connected AI assistant, such as '
        + 'Claude. Orders can’t be marked as delivered from this dashboard page or from website chat.');
    expect(expanded.getByText(
      'Once the order is marked as delivered, its confirmation timing and net payout details will appear here. '
        + 'Delivery is confirmed by the buyer (or automatically after the 7-day inspection window when scheduled); '
        + 'subject to checks and any hold under the Terms, standard Stripe payouts release 48 hours after confirmation '
        + '(at least 30 days after buyer confirmation for international USDC payouts), less any actual Stripe card '
        + 'processing fee.',
    )).toBeTruthy();
    expect(expanded.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(client.get).not.toHaveBeenCalled();
  });

  it('does not promise net payout details for a free pending delivery order', () => {
    const expanded = renderAndExpand({
      ...order, status: 'pending_delivery', needs_action: true, amount_cents: 0, seller_amount_cents: 0, paid_at: null,
    });
    expect(expanded.getByText('Once the order is marked as delivered, its confirmation timing will appear here.')).toBeTruthy();
    expect(expanded.queryByText(/net payout/i)).toBeNull();
    expect(expanded.queryByText(/Stripe payouts release/i)).toBeNull();
    expect(client.get).not.toHaveBeenCalled();
  });

  it('omits delivery instructions when the sale does not need action', () => {
    render(<SalesOrderDetails order={{ ...order, status: 'pending_delivery' }} />);
    expect(screen.queryByRole('button', { name: 'Order details' })).toBeNull();
    expect(client.get).not.toHaveBeenCalled();
  });

  it('shows a failed order read and clears the error on retry', async () => {
    client.get.mockRejectedValueOnce(new Error('Network failure'));
    const expanded = renderAndExpand();
    await expanded.findByText(/couldn't load your order details/);
    expect(expanded.queryByText(/mark this order as delivered/)).toBeNull();

    fireEvent.click(expanded.getByRole('button', { name: 'Try again' }));
    expect((await expanded.findByRole('time')).getAttribute('datetime')).toBe(autoConfirm);
    expect(expanded.queryByText(/couldn't load your order details/)).toBeNull();
    expect(client.get.mock.calls.map(([path]) => path)).toEqual(['/orders/sale-1', '/orders/sale-1']);
  });
});
