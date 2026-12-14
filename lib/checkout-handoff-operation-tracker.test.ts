import { describe, expect, it, vi } from 'vitest';
import type { CheckoutHandoff } from '@/api/checkout';
import { createHandoffOperationTracker, type HandoffAcceptance } from './checkout-handoff-operation-tracker';

const open = {
  status: 'open', handoff_id: 'handoff-a', listing_id: 'listing-a', version_id: 'version-a',
  price_cents: 1200, currency: 'USD', license_sha256: 'a'.repeat(64),
  covenant_sha256: 'b'.repeat(64), rider_sha256: 'c'.repeat(64), expires_at: '2099-01-01T00:00:00Z',
} satisfies CheckoutHandoff;
const ids = { order_id: 'order-a', transaction_id: 'transaction-a' };
const processing = { ...open, ...ids, status: 'consumed', checkout_status: 'provider_unknown' } satisfies CheckoutHandoff;
const finalised = { ...processing, checkout_status: 'finalised', checkout_url: null } satisfies CheckoutHandoff;
const payable = { ...finalised, checkout_url: 'https://pay.ai.market/test' };
const acceptance: HandoffAcceptance = {
  listingId: open.listing_id, versionId: open.version_id, acceptance: {
    accept_license_sha256: open.license_sha256, accept_covenant_sha256: open.covenant_sha256,
    accept_rider_sha256: open.rider_sha256, typed_name: 'Ada Buyer', signer_title: 'Director',
    business_legal_name: 'Buyer Ltd', jurisdiction: 'GB', authority_confirmed: true,
  },
};

type Review = ReturnType<ReturnType<typeof createHandoffOperationTracker>['openReview']>;

function inspect(review: Review, facts: CheckoutHandoff, saved?: HandoffAcceptance) {
  const operation = review.beginInspection()!;
  expect(operation).toBeDefined();
  operation.finish({ facts }, saved);
  return operation;
}

function claim(observation: CheckoutHandoff = open) {
  const tracker = createHandoffOperationTracker();
  const openReview = () => tracker.openReview('buyer-a', 'token-a');
  const review = openReview();
  const source = inspect(review, observation);
  expect(source.result()).toBe('checkout');
  return { tracker, openReview, review, source };
}

describe('one operation per handoff claim', () => {
  it.each([open, processing])('blocks purchase and other inspections while inspecting $status', facts => {
    const { review, source, openReview } = claim(facts);
    const sibling = openReview();
    const check = sibling.beginInspection()!;
    expect(review.isBusy()).toBe(true);
    expect(source.result()).toBeUndefined();
    expect(review.beginPurchase(source, acceptance)).toBeUndefined();
    expect(review.beginInspection()).toBeUndefined();
    check.finish({ facts });
    expect(check.result()).toBe('checkout');
    expect(review.beginPurchase(source, acceptance)).toBeUndefined();
    expect(source.result()).toBeUndefined();
  });

  it.each([open, processing])('blocks inspection and other purchases while buying from $status', facts => {
    const { review, source, openReview } = claim(facts);
    const purchase = review.beginPurchase(source, acceptance)!;
    const sibling = openReview();
    const later = openReview();
    expect(sibling.beginInspection()).toBeUndefined();
    expect(later.beginInspection()).toBeUndefined();
    expect(review.beginPurchase(source, acceptance)).toBeUndefined();
    expect(purchase.result()).toBeUndefined();

    purchase.finish({ facts: payable });
    expect(purchase.result()).toBeUndefined();
    expect(review.needsExplicitCheck()).toBe(true);
    expect(inspect(later, { ...finalised, order_id: 'wrong' }).result()).toBeUndefined();
    expect(inspect(later, finalised).result()).toBe('order');
    expect(source.result()).toBeUndefined();
    expect(purchase.result()).toBeUndefined();
  });

  it('lets an uncontested purchase finish and invalidates it synchronously on the next inspection', () => {
    const { review, source, openReview } = claim();
    const purchase = review.beginPurchase(source, acceptance)!;
    purchase.finish({ facts: payable });
    expect(purchase.result()).toBe('checkout');
    const sibling = openReview();
    const check = sibling.beginInspection()!;
    expect(purchase.result()).toBeUndefined();
    check.finish({ facts: finalised });
    expect(check.result()).toBe('order');
  });

  it('preserves pending work after release and isolates buyer and token scopes', () => {
    const { review, source, openReview, tracker } = claim(processing);
    const purchase = review.beginPurchase(source, acceptance)!;
    review.release();
    const sibling = openReview();
    expect(sibling.beginInspection()).toBeUndefined();
    for (const independent of [tracker.openReview('buyer-a', 'token-b'), tracker.openReview('buyer-b', 'token-a')]) {
      expect(inspect(independent, { ...processing, order_id: 'independent' }).result()).toBe('checkout');
    }
    purchase.finish({ refusal: 'transient' });
    purchase.finish({ facts: ids });
    expect(purchase.result()).toBeUndefined();
    expect(inspect(sibling, processing).result()).toBe('checkout');
  });

  it('notifies all active siblings at both transitions', () => {
    const tracker = createHandoffOperationTracker();
    const notify = vi.fn();
    const first = tracker.openReview('buyer', 'token', notify);
    const next = tracker.openReview('buyer', 'token');
    const inspection = next.beginInspection()!;
    expect(notify).toHaveBeenCalledTimes(1);
    inspection.finish({ facts: open });
    expect(notify).toHaveBeenCalledTimes(2);
    first.release();
    next.beginInspection();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

const changed = {
  handoff_id: 'other-handoff', listing_id: 'other-listing', version_id: 'other-version', price_cents: 1300,
  currency: 'EUR', license_sha256: 'd'.repeat(64), covenant_sha256: 'd'.repeat(64), rider_sha256: null,
  order_id: 'other-order', transaction_id: 'other-transaction',
};

describe('matching receipts', () => {
  it.each(['ordinary remount', 'lost purchase'].flatMap(scenario => Object.entries(changed)
    .flatMap(([field, value]) => [value, undefined].map(change => ({ scenario, field, change })))))(
    'rejects $field = $change after $scenario and accepts matching status',
    ({ scenario, field, change }) => {
      const { review, source, openReview } = claim(processing);
      if (scenario === 'lost purchase') review.beginPurchase(source, acceptance)!.finish({ refusal: 'transient' });
      review.release();
      const next = openReview();
      expect(inspect(next, { ...processing, [field]: change }).result()).toBeUndefined();
      expect(inspect(next, processing).result()).toBe('checkout');
      expect(source.result()).toBeUndefined();
    },
  );

  it('requires a bound receipt following a lost open purchase, then remembers the IDs it has learned', () => {
    const { review, source, openReview } = claim();
    const purchase = review.beginPurchase(source, acceptance)!;
    review.release();
    purchase.finish({ refusal: 'transient' });
    const next = openReview();
    expect(inspect(next, open).result()).toBe('unresolved');
    expect(inspect(next, { ...processing, transaction_id: undefined }).result()).toBe('unresolved');
    expect(inspect(next, { ...processing, order_id: 'other-order' }).result()).toBeUndefined();
    expect(inspect(next, processing).result()).toBe('checkout');
  });

  it.each(['transient', 'correctable', 'binding-changed'] as const)(
    'preserves a lost claim across a later %s inspection and expiry', refusal => {
      const { review, source, openReview } = claim();
      review.beginPurchase(source, acceptance)!.finish({ refusal: 'transient' });
      review.beginInspection()!.finish({ refusal });
      expect(inspect(review, { ...open, status: 'expired' }).result()).toBe('expired');
      review.release();
      const next = openReview();
      expect(next.needsExplicitCheck()).toBe(true);
      expect(inspect(next, open).result()).toBe('unresolved');
      expect(next.getAcceptance()).toEqual(acceptance);
      expect(inspect(next, processing).result()).toBe('checkout');
    },
  );

  it('makes a real binding conflict terminal and accepts a matching non-payable final receipt', () => {
    const { review, openReview } = claim(processing);
    review.beginInspection()!.finish({ refusal: 'binding-changed' });
    review.release();
    const next = openReview();
    expect(inspect(next, processing).result()).toBeUndefined();
    expect(inspect(next, { ...finalised, transaction_id: 'contradiction' }).result()).toBeUndefined();
    expect(inspect(next, { ...finalised, checkout_url: 'https://pay.ai.market/test' }).result()).toBeUndefined();
    expect(inspect(next, finalised).result()).toBe('order');
    expect(next.getRefusal()).toBe('terminal');
  });

  it('requires fresh matching status after a first binding refusal with only saved acceptance', () => {
    const review = createHandoffOperationTracker().openReview('buyer-a', 'token-a');
    review.beginInspection()!.finish({ refusal: 'binding-changed' }, acceptance);
    expect(inspect(review, open).result()).toBe('unresolved');
    expect(inspect(review, { ...processing, license_sha256: 'd'.repeat(64) }).result()).toBeUndefined();
    expect(inspect(review, { ...processing, transaction_id: undefined }).result()).toBe('unresolved');
    expect(inspect(review, processing).result()).toBe('checkout');
  });

  it('keeps a non-payable claim closed to replay after conflicting receipts', () => {
    const { review, openReview } = claim(processing);
    expect(inspect(review, finalised, acceptance).result()).toBe('order');
    const sibling = openReview();
    expect(inspect(sibling, processing, acceptance).result()).toBe('order');
    const receipt = inspect(sibling, { ...finalised, checkout_url: 'https://pay.ai.market/test' }, acceptance);
    expect(receipt.result()).toBe('order');
    expect(sibling.getAcceptance()).toBeUndefined();
    expect(sibling.beginPurchase(receipt, acceptance)).toBeUndefined();
  });

  it('records non-payment before allowing departure and keeps checking the captured terms and IDs', () => {
    const { review, source, openReview } = claim();
    const purchase = review.beginPurchase(source, acceptance)!;
    purchase.finish({ facts: { ...ids, checkout_url: null } });
    expect(purchase.result()).toBe('order');
    expect(review.getAcceptance()).toBeUndefined();

    const next = openReview();
    for (const [field, value] of Object.entries(changed)) {
      expect(inspect(next, { ...payable, [field]: value }).result()).toBeUndefined();
    }
    expect(inspect(next, payable).result()).toBe('order');
    next.beginInspection()!.finish({ refusal: 'terminal' });
    next.beginInspection()!.finish({ refusal: 'transient' });
    expect(inspect(next, finalised).result()).toBe('order');
    expect(inspect(next, payable).result()).toBe('order');
    expect(next.getRefusal()).toBe('terminal');
  });

  it('keeps an authoritative terminal restriction when it follows a lost purchase and precedes a transient refusal', () => {
    const { review, source, openReview } = claim(processing);
    review.beginPurchase(source, acceptance)!.finish({ refusal: 'transient' });
    review.beginInspection()!.finish({ refusal: 'terminal' });
    review.release();

    const next = openReview();
    next.beginInspection()!.finish({ refusal: 'transient' });
    expect(next.getAcceptance()).toBeUndefined();
    expect(inspect(next, payable).result()).toBeUndefined();
    expect(inspect(next, finalised).result()).toBe('order');
    expect(inspect(next, payable).result()).toBe('order');
  });

  it.each([
    { ...ids, checkout_url: undefined },
    { ...ids, checkout_url: 'https://evil.test/pay' },
    { ...ids, transaction_id: undefined, checkout_url: null },
    { ...ids, order_id: undefined, checkout_url: null },
    { ...ids, transaction_id: 'other-transaction', checkout_url: null },
    { ...ids, order_id: 'other-order', checkout_url: null },
  ])('requires explicit payment evidence and both matching IDs before settling a POST: %j', facts => {
    const { review, source, openReview } = claim(processing);
    const purchase = review.beginPurchase(source, acceptance)!;
    purchase.finish({ facts });
    expect(purchase.result()).toBeUndefined();
    expect(review.getAcceptance()).toEqual(acceptance);
    expect(inspect(openReview(), payable).result()).toBe('checkout');
  });

  it('lets an authoritative pre-purchase correction reopen only after fresh open status', () => {
    const { review, source } = claim();
    const purchase = review.beginPurchase(source, acceptance)!;
    purchase.finish({ refusal: 'correctable' });
    expect(purchase.result()).toBeUndefined();
    expect(source.result()).toBeUndefined();
    expect(review.getAcceptance()).toBeUndefined();
    expect(inspect(review, { ...open, version_id: 'changed-version' }).result()).toBeUndefined();
    expect(inspect(review, open).result()).toBe('checkout');
    expect(review.getAcceptance()).toBeUndefined();
  });
});
