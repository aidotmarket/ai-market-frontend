// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutHandoff } from '@/api/checkout';
import type { createHandoffOperationTracker as createTracker } from './checkout-handoff-operation-tracker';

const buyer = 'buyer-one';
const token = 'a'.repeat(42) + 'A';
const open: CheckoutHandoff = {
  handoff_id: '44fad46b-3337-45e8-8689-0ad7a951926d',
  listing_id: 'cefc8f29-6323-4807-86f8-fd6a22296e21',
  version_id: 'c4326bc0-17e9-4add-a96f-fb1ae110404d',
  status: 'open', expires_at: '2099-01-01T00:00:00Z', price_cents: 500, currency: 'USD',
  license_sha256: 'a'.repeat(64), covenant_sha256: 'b'.repeat(64), rider_sha256: 'c'.repeat(64),
};
const ids = { order_id: '8eecb289-1ca7-4861-8d58-a24048e72752', transaction_id: 'fd4fa081-297d-4c16-af6c-ab7dbf0253c2' };
const reserved = { ...open, ...ids, status: 'consumed', checkout_status: 'reserved', checkout_url: null } satisfies CheckoutHandoff;
const payable = { ...reserved, checkout_status: 'finalised', checkout_url: 'https://pay.ai.market/c/pay/test' } satisfies CheckoutHandoff;
const acceptance = {
  accept_license_sha256: open.license_sha256, accept_covenant_sha256: open.covenant_sha256,
  accept_rider_sha256: open.rider_sha256, authority_confirmed: true as const, typed_name: 'Ada Buyer',
  signer_title: 'Director', business_legal_name: 'Buyer Ltd', jurisdiction: 'ES',
};
type Review = ReturnType<ReturnType<typeof createTracker>['openReview']>;

async function reload() {
  vi.resetModules();
  const { createHandoffOperationTracker } = await import('./checkout-handoff-operation-tracker');
  return createHandoffOperationTracker();
}

let tracker: Awaited<ReturnType<typeof reload>>;
beforeEach(async () => {
  sessionStorage.clear();
  tracker = await reload();
});

function inspect(view: Review, facts: CheckoutHandoff = open) {
  const operation = view.beginInspection(true)!;
  operation.observe(facts, false);
  return operation.result;
}

describe('handoff operation ownership', () => {
  it('serializes an inspection ahead of a sibling purchase and invalidates earlier authority', () => {
    const first = tracker.openReview(buyer, token);
    const second = tracker.openReview(buyer, token);
    const firstResult = inspect(first);
    const inspection = second.beginInspection()!;
    expect(firstResult.check('retry')).toBe('blocked');
    expect(first.beginPurchase(firstResult, acceptance)).toBeUndefined();
    expect(first.beginInspection(true)).toBeUndefined();
    inspection.observe(open, false);
    expect(first.beginPurchase(firstResult, acceptance)).toBeUndefined();
    expect(second.beginPurchase(firstResult, acceptance)).toBeUndefined();
    expect(second.beginPurchase(inspection.result, acceptance)).toBeDefined();
  });

  it('serializes a purchase ahead of inspections including after the owner departs', async () => {
    const first = tracker.openReview(buyer, token);
    const second = tracker.openReview(buyer, token);
    const purchase = first.beginPurchase(inspect(first), acceptance)!;
    first.release();
    expect(second.beginInspection(true)).toBeUndefined();
    expect(tracker.openReview('other-buyer', token).beginInspection()).toBeDefined();
    purchase.observe({ ...ids, checkout_url: null });
    expect(purchase.check('order')).toBe('blocked');
    expect(inspect(second, payable).check('order')).toBe('order-only');
    const restored = (await reload()).openReview(buyer, token);
    expect(inspect(restored, payable).check('payment')).toBe('order-only');
  });

  it('never begins purchase from a settled, non-payable, expired, or mismatched observation', () => {
    const view = tracker.openReview(buyer, token);
    const initial = inspect(view);
    expect(view.beginPurchase(initial, { ...acceptance, accept_rider_sha256: null })).toBeUndefined();
    expect(view.beginPurchase(inspect(view, { ...open, expires_at: '2000-01-01T00:00:00Z' }), acceptance)).toBeUndefined();
    expect(view.beginPurchase(inspect(view, payable), acceptance)).toBeUndefined();
    expect(view.beginPurchase(inspect(view, { ...payable, checkout_url: null }), acceptance)).toBeUndefined();
  });

  it('requires an explicit matching inspection after lost POST and blocks a new binding', async () => {
    const view = tracker.openReview(buyer, token);
    view.beginPurchase(inspect(view, reserved), acceptance)!.markUncertain();
    const restored = (await reload()).openReview(buyer, token);
    expect(restored.beginInspection()).toBeUndefined();
    expect(inspect(restored, open).check('retry')).toBe('blocked');
    expect(inspect(restored, { ...reserved, order_id: '73c90b54-bffc-4d02-884d-f965621b9c84' }).check('retry')).toBe('blocked');
    const result = inspect(restored, reserved);
    expect(result.check('retry')).toBe('none');
    expect(restored.beginPurchase(result, acceptance)).toBeDefined();
  });

  it('refuses a conflicting non-payable receipt and keeps reconciliation after a module reset', async () => {
    const view = tracker.openReview(buyer, token);
    const purchase = view.beginPurchase(inspect(view, reserved), acceptance)!;
    purchase.observe({ ...ids, checkout_url: null, transaction_id: '1ae3298a-7b6f-4d0f-9ab4-eea31b0d13db' });
    expect(purchase.check('order')).toBe('blocked');
    const restored = (await reload()).openReview(buyer, token);
    expect(restored.status()).toBe('reconcile');
    expect(restored.beginInspection(true)).toBeUndefined();
  });

  it('cannot release a pending terminal constraint with a temporary refusal', async () => {
    const view = tracker.openReview(buyer, token);
    const purchase = view.beginPurchase(inspect(view), acceptance)!;
    purchase.markUnresolved();
    purchase.markUncertain();
    expect(view.beginInspection(true)).toBeUndefined();
    expect((await reload()).openReview(buyer, token).status()).toBe('reconcile');
  });

  it('blocks actions and further requests when previously observed session evidence disappears', () => {
    const view = tracker.openReview(buyer, token);
    const result = inspect(view, payable);
    sessionStorage.clear();
    expect(result.check('payment')).toBe('blocked');
    expect(tracker.openReview(buyer, token).beginInspection(true)).toBeUndefined();
    expect(view.status()).toBe('reconcile');
  });

  it('restores a correctable open form with new authority and keeps the original permission stale', () => {
    const view = tracker.openReview(buyer, token);
    const original = inspect(view);
    const purchase = view.beginPurchase(original, acceptance)!;
    const corrected = purchase.rejectOpenPurchase()!;
    expect(view.beginPurchase(original, acceptance)).toBeUndefined();
    expect(corrected.check('retry')).toBe('none');
    expect(view.beginPurchase(corrected, { ...acceptance, typed_name: 'Ada Buyer Smith' })).toBeDefined();
  });
});
