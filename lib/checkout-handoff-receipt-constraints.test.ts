// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutHandoff } from '@/api/checkout';
import { checkoutReplayKey, clearCheckoutReplay, saveCheckoutReplay } from './checkout-replay';
import type { createHandoffReceiptConstraints as createConstraints } from './checkout-handoff-receipt-constraints';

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
  held_agreement: null,
};
const ids = { order_id: 'order-one', transaction_id: 'transaction-one' };
const reserved: CheckoutHandoff = { ...open, ...ids, status: 'consumed', checkout_status: 'reserved' };
const payable: CheckoutHandoff = { ...reserved, checkout_status: 'finalised', checkout_url: url };
const purchase = { ...ids, checkout_url: url };
let createHandoffReceiptConstraints: typeof createConstraints;
const blocked = () => 'blocked' as const;

function observations(keeper: ReturnType<typeof createConstraints>) {
  return {
    ...keeper,
    observeInspection: (facts: CheckoutHandoff) => keeper.beginInspection()?.observe(facts) ?? blocked,
    observePurchase: (terms: CheckoutHandoff, receipt: Pick<CheckoutHandoff, 'order_id' | 'transaction_id' | 'checkout_url'>) =>
      keeper.beginPurchase(terms)?.observe(receipt) ?? blocked,
  };
}
const scope = () => observations(createHandoffReceiptConstraints(buyer, token));

async function reload() {
  vi.resetModules();
  const { createHandoffReceiptConstraints: create } = await import('./checkout-handoff-receipt-constraints');
  return observations(create(buyer, token));
}

beforeEach(async () => {
  sessionStorage.clear();
  vi.resetModules();
  ({ createHandoffReceiptConstraints } = await import('./checkout-handoff-receipt-constraints'));
});

describe('handoff receipt constraints', () => {
  it('recovers ordinary uncertainty with a fresh matching inspection after reload', async () => {
    const keeper = scope();
    keeper.observeInspection(reserved);
    keeper.beginPurchase(open)!.markUncertain();
    keeper.beginInspection()!.markUncertain();
    const restored = await reload();
    expect(restored.beginPurchase(open)).toBeUndefined();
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

  it('keeps the first binding across sibling operations and rejects stale checks', async () => {
    const first = scope();
    const lateSibling = scope();
    const retry = first.observeInspection(open);
    const externallyRecreated = await reload();
    const payment = externallyRecreated.observeInspection(payable);
    expect(retry('retry')).toBe('blocked');
    expect(lateSibling.observePurchase(open, { ...purchase, order_id: 'order-two', checkout_url: null })('payment')).toBe('blocked');
    expect(payment('payment')).toBe('blocked');
    expect(first.observeInspection(payable)('payment')).toBe('none');

    lateSibling.observePurchase(open, { ...purchase, checkout_url: null });
    expect(payment('payment')).toBe('blocked');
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
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      state: 'ready',
      evidence: {
        terms: expect.stringMatching(/^[a-f0-9]{64}$/),
        order: expect.stringMatching(/^[a-f0-9]{64}$/),
        transaction: expect.stringMatching(/^[a-f0-9]{64}$/),
        disposition: 'settled',
      },
    });
    const otherReceipt = { ...payable, order_id: 'order-two' };
    expect(createHandoffReceiptConstraints('other-buyer', token).beginInspection()!.observe(otherReceipt)('payment')).toBe('none');
    expect(createHandoffReceiptConstraints(buyer, 'other-handoff').beginInspection()!.observe(otherReceipt)('payment')).toBe('none');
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
    expect(scope().observeInspection(open)('retry')).toBe('none');
    expect(payment('payment')).toBe('blocked');
    expect(scope().observeInspection(payable)('payment')).toBe('none');
    expect(payment('payment')).toBe('blocked');
  });

  it.each([undefined, '', ' ', 'https://other.invalid/pay'])('blocks finalised GET and POST with URL %s', checkout_url => {
    const keeper = scope();
    const getCheck = keeper.beginInspection()!.observe({ ...payable, checkout_url });
    expect(getCheck('payment')).toBe('blocked');
    expect(getCheck('retry')).toBe('blocked');
    const key = sessionStorage.key(0)!;
    expect(sessionStorage.getItem(key)).not.toContain('settled');

    expect(keeper.observeInspection(reserved)('retry')).toBe('none');
    const postCheck = keeper.beginPurchase(open)!.observe({ ...ids, checkout_url });
    expect(postCheck('payment')).toBe('blocked');
    expect(postCheck('retry')).toBe('blocked');
    expect(sessionStorage.getItem(key)).not.toContain('settled');
  });

  it('blocks both actions for an unknown checkout status', () => {
    const inspect = scope().observeInspection({ ...reserved, checkout_status: 'disputed' as CheckoutHandoff['checkout_status'] });
    expect(inspect('payment')).toBe('blocked');
    expect(inspect('retry')).toBe('blocked');
  });

  it('blocks earlier and subsequent checks when acquiring storage fails during preflight', () => {
    const earlier = scope().observeInspection(payable);
    expect(earlier('payment')).toBe('none');
    const getter = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('storage unavailable'); });
    try {
      expect(scope().beginInspection()).toBeUndefined();
    } finally {
      getter.mockRestore();
    }
    expect(earlier('payment')).toBe('blocked');
    expect(scope().observeInspection(payable)('payment')).toBe('blocked');
    expect(createHandoffReceiptConstraints(buyer, 'independent').beginInspection()!.observe(payable)('payment')).toBe('none');
  });

  it.each(['getter', 'getItem', 'setItem'] as const)('blocks payment and replay after %s fails while saving terminal evidence', async method => {
    const keeper = scope();
    const earlier = keeper.observeInspection(payable);
    expect(earlier('payment')).toBe('none');
    const operation = keeper.beginPurchase(open)!;
    expect(earlier('payment')).toBe('blocked');
    expect(keeper.beginInspection()).toBeUndefined();
    const key = sessionStorage.key(0)!;
    const pending = sessionStorage.getItem(key);
    expect(JSON.parse(pending!)).toMatchObject({ state: 'pending', evidence: { disposition: 'settled' } });
    const failure = method === 'getter'
      ? vi.spyOn(window, 'sessionStorage', 'get')
      : vi.spyOn(Storage.prototype, method);
    failure.mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    try {
      expect(operation.observe({ ...purchase, checkout_url: null })('payment')).toBe('blocked');
    } finally {
      failure.mockRestore();
    }
    operation.markUncertain();
    expect(sessionStorage.getItem(key)).toBe(pending);
    expect(earlier('payment')).toBe('blocked');
    expect(scope().beginInspection()).toBeUndefined();
    const restored = await reload();
    expect(restored.observeInspection(payable)('payment')).toBe('blocked');
    expect(restored.observePurchase(open, purchase)('retry')).toBe('blocked');
    expect(sessionStorage.getItem(key)).toBe(pending);
  });

  it.each(['null', '{', '{"terms":"invalid","disposition":"open"}'])('blocks without replacing malformed stored evidence (%s)', raw => {
    scope().observeInspection(open);
    const key = sessionStorage.key(0)!;
    sessionStorage.setItem(key, raw);
    expect(scope().observeInspection(payable)('payment')).toBe('blocked');
    expect(scope().observePurchase(open, purchase)('retry')).toBe('blocked');
    expect(sessionStorage.getItem(key)).toBe(raw);
  });

  it('requires reconciliation for a payable record created without the pending protocol', async () => {
    scope().observeInspection(payable);
    const key = sessionStorage.key(0)!;
    const legacy = JSON.stringify(JSON.parse(sessionStorage.getItem(key)!).evidence);
    sessionStorage.setItem(key, legacy);
    const restored = await reload();
    expect(restored.beginInspection()).toBeUndefined();
    expect(restored.beginPurchase(open)).toBeUndefined();
    expect(sessionStorage.getItem(key)).toBe(legacy);
  });

  it('keeps an unexpected response without binding facts pending', async () => {
    const keeper = scope();
    keeper.observeInspection(open);
    const operation = keeper.beginInspection()!;
    expect(operation.observe({ ...payable, handoff_id: '' })('payment')).toBe('blocked');
    operation.markUncertain();
    const restored = await reload();
    expect(restored.beginInspection()).toBeUndefined();
    expect(restored.beginPurchase(open)).toBeUndefined();
  });

  it('blocks when storage is unavailable on first observation', () => {
    const store = { getItem: vi.fn(() => { throw new Error('storage unavailable'); }), setItem: vi.fn() };
    expect(createHandoffReceiptConstraints(buyer, token, store).beginInspection()).toBeUndefined();
    expect(store.setItem).not.toHaveBeenCalled();
  });

  it.each(['throw', 'discard'] as const)('refuses to start when the pending write can %s', async mode => {
    const store = {
      getItem: vi.fn(sessionStorage.getItem.bind(sessionStorage)),
      setItem: vi.fn(sessionStorage.setItem.bind(sessionStorage)),
    };
    const keeper = observations(createHandoffReceiptConstraints(buyer, token, store));
    const earlier = keeper.observeInspection(payable);
    store.setItem.mockImplementationOnce(() => {
      if (mode === 'throw') throw new Error('storage unavailable');
    });
    expect(keeper.beginPurchase(open)).toBeUndefined();
    expect(earlier('payment')).toBe('blocked');
    // The failed preflight exposed no receipt. A new module can use fresh matching evidence.
    expect((await reload()).observeInspection(payable)('payment')).toBe('none');
  });

  it('requires reconciliation if newly learned identity could not be saved', async () => {
    const keeper = scope();
    expect(keeper.observeInspection(open)('retry')).toBe('none');
    const operation = keeper.beginInspection()!;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    try {
      expect(operation.observe(reserved)('retry')).toBe('blocked');
    } finally {
      write.mockRestore();
    }
    const restored = await reload();
    expect(restored.observeInspection({ ...payable, order_id: 'order-two' })('payment')).toBe('blocked');
    expect(restored.observeInspection(open)('retry')).toBe('blocked');
  });
});
