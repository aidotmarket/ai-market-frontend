// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutHandoff } from '@/api/checkout';
import { checkoutReplayKey, clearCheckoutReplay, saveCheckoutReplay } from './checkout-replay';
import { createHandoffReceiptConstraints } from './checkout-handoff-receipt-constraints';

const buyer = 'test-buyer-private-id';
const token = 'test-private-handoff-token';
const url = 'https://checkout.stripe.com/pay/test-private-payment';
const open: CheckoutHandoff = {
  handoff_id: 'handoff-one',
  listing_id: 'listing-one',
  version_id: 'version-one',
  status: 'open',
  expires_at: '2099-01-01T00:00:00Z',
  price_cents: 500,
  currency: 'USD',
  license_sha256: 'a'.repeat(64),
  covenant_sha256: 'b'.repeat(64),
  rider_sha256: null,
};
const ids = { order_id: 'order-one', transaction_id: 'transaction-one' };
const reserved: CheckoutHandoff = { ...open, ...ids, status: 'consumed', checkout_status: 'reserved' };
const payable: CheckoutHandoff = { ...reserved, checkout_status: 'finalised', checkout_url: url };
const purchase = { ...ids, checkout_url: url };
const scope = () => createHandoffReceiptConstraints(buyer, token);

async function reload() {
  vi.resetModules();
  const { createHandoffReceiptConstraints: create } = await import('./checkout-handoff-receipt-constraints');
  return create(buyer, token);
}

beforeEach(() => sessionStorage.clear());

describe('handoff receipt constraints', () => {
  it('keeps reserved identity after a lost POST and an inspection failure', async () => {
    scope().observeInspection(reserved);
    // Neither failure yields a server observation. Recreate the module with the same session storage.
    const restored = await reload();
    expect(restored.observeInspection(open)('retry')).toBe('blocked');
    expect(restored.observeInspection({ ...payable, order_id: 'order-two', transaction_id: 'transaction-two' })('payment')).toBe('blocked');
    expect(restored.observeInspection(payable)('payment')).toBe('none');
    expect(restored.observePurchase(open, purchase)('payment')).toBe('none');
  });

  it.each([
    ['order', { order_id: 'order-two' }],
    ['transaction', { transaction_id: 'transaction-two' }],
    ['handoff', { handoff_id: 'handoff-two' }],
    ['listing', { listing_id: 'listing-two' }],
    ['version', { version_id: 'version-two' }],
    ['amount', { price_cents: 501 }],
    ['currency', { currency: 'EUR' }],
    ['license', { license_sha256: 'c'.repeat(64) }],
    ['covenant', { covenant_sha256: 'c'.repeat(64) }],
    ['rider', { rider_sha256: 'c'.repeat(64) }],
  ] satisfies [string, Partial<CheckoutHandoff>][])('rejects a changed %s in GET and POST after reload', async (_field, change) => {
    scope().observeInspection(reserved);
    const restored = await reload();
    const contradictory = { ...payable, ...change };
    expect(restored.observeInspection(contradictory)('payment')).toBe('blocked');
    expect(restored.observePurchase(contradictory, contradictory)('payment')).toBe('blocked');
    expect(restored.observeInspection(payable)('payment')).toBe('none');
  });

  it('keeps POST identity and explicit non-payment after acceptance is cleared', async () => {
    const initial = scope();
    initial.observeInspection(open);
    const replayKey = checkoutReplayKey(buyer, open.listing_id, open.version_id, token);
    saveCheckoutReplay(replayKey, {
      acceptance: {
        accept_license_sha256: open.license_sha256, accept_covenant_sha256: open.covenant_sha256,
        accept_rider_sha256: open.rider_sha256,
        authority_confirmed: true, typed_name: 'Test Signer', signer_title: 'Test Role',
        business_legal_name: 'Test Company', jurisdiction: 'ES',
      },
    });
    expect(initial.observePurchase(open, { ...purchase, checkout_url: null })('payment')).toBe('order-only');
    clearCheckoutReplay(replayKey);

    const restored = await reload();
    expect(sessionStorage.getItem(replayKey)).toBeNull();
    expect(restored.observeInspection(payable)('payment')).toBe('order-only');
    expect(restored.observePurchase(open, purchase)('retry')).toBe('order-only');
    expect(restored.observePurchase(open, { ...purchase, transaction_id: 'transaction-two' })('payment')).toBe('blocked');
    expect(restored.observeInspection({ ...payable, order_id: undefined })('payment')).toBe('blocked');
    expect(restored.observeInspection(open)('retry')).toBe('blocked');
  });

  it.each([
    { checkout_status: 'finalised', checkout_url: null },
    { checkout_status: 'failed' },
    { checkout_status: 'refunded' },
    { checkout_status: 'payment_conflict' },
  ] as const)('keeps irreversible GET observations across reload (%o)', async outcome => {
    scope().observeInspection({ ...payable, ...outcome });
    const restored = await reload();
    expect(restored.observeInspection(payable)('payment')).toBe('order-only');
    expect(restored.observePurchase(open, purchase)('payment')).toBe('order-only');
  });

  it('keeps identity after payable POST while requiring a fresh complete result', async () => {
    const initial = scope();
    initial.observeInspection(open);
    initial.observePurchase(open, purchase);
    const restored = await reload();
    expect(restored.observeInspection({ ...reserved, checkout_url: null })('retry')).toBe('blocked');
    expect(restored.observePurchase(open, { checkout_url: url })('payment')).toBe('blocked');
    expect(restored.observeInspection({ ...payable, transaction_id: 'transaction-two' })('payment')).toBe('blocked');
    expect(restored.observeInspection(payable)('payment')).toBe('none');
  });

  it('keeps partial identity and treats reserved null URL as temporary', async () => {
    scope().observeInspection({ ...reserved, transaction_id: undefined, checkout_url: null });
    const restored = await reload();
    expect(restored.observeInspection({ ...payable, order_id: 'order-two' })('payment')).toBe('blocked');
    expect(restored.observeInspection(payable)('payment')).toBe('none');
  });

  it('merges late sibling evidence without losing or weakening the first binding', async () => {
    const first = scope();
    const lateSibling = scope();
    const retry = first.observeInspection(open);
    const externallyRecreated = await reload();
    const payment = externallyRecreated.observeInspection(payable);
    expect(retry('retry')).toBe('blocked');
    expect(lateSibling.observePurchase(open, { ...purchase, order_id: 'order-two', checkout_url: null })('payment')).toBe('blocked');
    expect(payment('payment')).toBe('none');

    lateSibling.observePurchase(open, { ...purchase, checkout_url: null });
    expect(payment('payment')).toBe('order-only');
    expect(first.observeInspection(open)('retry')).toBe('blocked');
    expect(first.observeInspection(payable)('payment')).toBe('order-only');
    expect((await reload()).observeInspection(payable)('payment')).toBe('order-only');
  });

  it('separates buyer and handoff scopes and stores only digests and disposition', () => {
    const response = {
      ...payable, handoff_token: token, typed_name: 'Test Signer', authorization: 'Bearer test-credential',
      checkout_url: url,
    };
    scope().observeInspection(response);
    expect(sessionStorage.length).toBe(1);
    const key = sessionStorage.key(0)!;
    expect(key).toMatch(/^checkout-handoff-receipt:v1:[a-f0-9]{64}$/);
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({
      terms: expect.stringMatching(/^[a-f0-9]{64}$/),
      order: expect.stringMatching(/^[a-f0-9]{64}$/),
      transaction: expect.stringMatching(/^[a-f0-9]{64}$/),
      disposition: 'settled',
    });
    const otherReceipt = { ...payable, order_id: 'order-two' };
    expect(createHandoffReceiptConstraints('other-buyer', token).observeInspection(otherReceipt)('payment')).toBe('none');
    expect(createHandoffReceiptConstraints(buyer, 'other-handoff').observeInspection(otherReceipt)('payment')).toBe('none');
    expect(scope().observeInspection(otherReceipt)('payment')).toBe('blocked');
  });

  it('requires an inspection to bind a new session and blocks a check whose evidence disappears', () => {
    const initial = scope();
    expect(initial.observePurchase(open, purchase)('payment')).toBe('blocked');
    expect(sessionStorage.length).toBe(0);
    const payment = initial.observeInspection(payable);
    expect(payment('payment')).toBe('none');
    sessionStorage.clear();
    expect(payment('payment')).toBe('blocked');
  });

  it.each(['null', '{', '{"terms":"invalid","disposition":"open"}'])('blocks without replacing malformed stored evidence (%s)', raw => {
    scope().observeInspection(open);
    const key = sessionStorage.key(0)!;
    sessionStorage.setItem(key, raw);
    expect(scope().observeInspection(payable)('payment')).toBe('blocked');
    expect(scope().observePurchase(open, purchase)('retry')).toBe('blocked');
    expect(sessionStorage.getItem(key)).toBe(raw);
  });

  it('blocks when storage is unavailable on first observation', () => {
    const store = { getItem: vi.fn(() => { throw new Error('storage unavailable'); }), setItem: vi.fn() };
    expect(createHandoffReceiptConstraints(buyer, token, store).observeInspection(payable)('payment')).toBe('blocked');
  });

  it.each(['getItem', 'setItem'] as const)('blocks sibling checks after %s fails while recording non-payment', method => {
    const store = {
      getItem: vi.fn(sessionStorage.getItem.bind(sessionStorage)),
      setItem: vi.fn(sessionStorage.setItem.bind(sessionStorage)),
    };
    const keeper = createHandoffReceiptConstraints(buyer, token, store);
    const earlier = keeper.observeInspection(payable);
    store[method].mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    expect(keeper.observePurchase(open, { ...purchase, checkout_url: null })('payment')).toBe('blocked');
    expect(earlier('payment')).toBe('blocked');
    expect(createHandoffReceiptConstraints(buyer, token, store).observeInspection(payable)('payment')).toBe('blocked');
  });
});
