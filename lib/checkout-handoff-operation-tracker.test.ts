import { describe, expect, it } from 'vitest';
import { createHandoffOperationTracker } from './checkout-handoff-operation-tracker';
import { checkoutReplayKey } from './checkout-replay';

const open = {
  status: 'open', handoff_id: 'handoff-a', listing_id: 'listing-a', version_id: 'version-a',
  price_cents: 1200, currency: 'USD', expires_at: '2099-01-01T00:00:00Z', license_sha256: 'a'.repeat(64),
  covenant_sha256: 'b'.repeat(64), rider_sha256: 'c'.repeat(64),
} as const;
const ids = { order_id: 'order-a', transaction_id: 'transaction-a' };
const processing = { ...open, ...ids, status: 'consumed', checkout_status: 'provider_unknown' } as const;
const payable = { ...processing, checkout_status: 'finalised', checkout_url: 'https://pay.example.test/checkout' };

function reviewClaim(observation: typeof open | typeof processing = processing) {
  const tracker = createHandoffOperationTracker();
  const review = tracker.openReview('buyer-a', 'token-a');
  const inspection = review.beginInspection();
  inspection.finish({ facts: observation });
  expect(inspection.canUseResult()).toBe(true);
  review.setRecoverableClaim(true);
  return { tracker, review };
}

const orders = (['purchase', 'inspection'] as const).flatMap(startFirst =>
  (['purchase', 'inspection'] as const).map(finishFirst => ({ startFirst, finishFirst })));
const results = ['agree', 'terminal', 'transient', 'binding-changed'] as const;

describe('consumed handoff recovery', () => {
  it.each(orders.flatMap(order => results.map(result => ({ ...order, result }))))(
    'starts $startFirst first and settles $finishFirst first when inspection returns $result',
    async ({ startFirst, finishFirst, result }) => {
      const { review } = reviewClaim();
      const earlyInspection = startFirst === 'inspection' ? review.beginInspection() : undefined;
      const purchase = review.beginPurchase();
      const inspection = earlyInspection ?? review.beginInspection();
      const finish = {
        purchase: () => purchase.finish({ facts: payable }),
        inspection: () => inspection.finish(result === 'agree' ? { facts: payable } : { refusal: result }),
      };
      let redirects = 0;
      const navigation = review.waitForIdle().then(() => {
        if (purchase.canUseResult()) redirects++;
      });

      finish[finishFirst]();
      await Promise.resolve();
      expect(redirects).toBe(0);
      expect(purchase.canUseResult()).toBe(false);
      expect(inspection.canUseResult()).toBe(false);

      finish[finishFirst === 'purchase' ? 'inspection' : 'purchase']();
      await navigation;
      expect(redirects).toBe(result === 'agree' ? 1 : 0);
      expect(inspection.canUseResult()).toBe(result === 'agree');

      if (result !== 'agree') {
        const recheck = review.beginInspection();
        recheck.finish({ facts: processing });
        expect(recheck.canUseResult()).toBe(result === 'transient');
        expect(purchase.canUseResult()).toBe(false);
      }
    },
  );

  it.each(['terminal', 'transient', 'binding-changed'] as const)(
    'withholds a payable inspection while the retry is pending and after its %s refusal', refusal => {
      const { review } = reviewClaim();
      const inspection = review.beginInspection();
      const purchase = review.beginPurchase();
      inspection.finish({ facts: payable });
      expect(inspection.canUseResult()).toBe(false);
      purchase.finish({ refusal });
      expect(inspection.canUseResult()).toBe(false);
      expect(purchase.canUseResult()).toBe(false);
    },
  );

  it('waits for all overlapping inspections, including one started during the wait', async () => {
    const { review } = reviewClaim();
    const first = review.beginInspection();
    const purchase = review.beginPurchase();
    const second = review.beginInspection();
    purchase.finish({ facts: payable });
    let idle = false;
    const waiting = review.waitForIdle().then(() => { idle = true; });
    first.finish({ facts: payable });
    const third = review.beginInspection();
    second.finish({ facts: payable });
    await Promise.resolve();
    await Promise.resolve();
    expect(idle).toBe(false);
    expect(second.canUseResult()).toBe(false);
    expect(purchase.canUseResult()).toBe(false);
    third.finish({ refusal: 'terminal' });
    await waiting;
    expect(purchase.canUseResult()).toBe(false);
    expect(second.canUseResult()).toBe(false);
  });

  it('revalidates a purchase result against identifiers learned from an outstanding receipt', () => {
    const review = createHandoffOperationTracker().openReview('buyer-a', 'token-with-unbound-receipt');
    const initial = review.beginInspection();
    initial.finish({ facts: { ...processing, order_id: undefined, transaction_id: undefined } });
    const purchase = review.beginPurchase();
    const inspection = review.beginInspection();
    purchase.finish({ facts: { order_id: ids.order_id } });
    expect(purchase.canUseResult()).toBe(false);
    inspection.finish({ facts: payable });
    expect(purchase.canUseResult()).toBe(false);
    expect(inspection.canUseResult()).toBe(true);
  });

  it.each([{ order_id: undefined }, { transaction_id: undefined }])(
    'blocks a consumed purchase response missing a known identifier %j', change => {
      const { review } = reviewClaim();
      const purchase = review.beginPurchase();
      purchase.finish({ facts: { ...payable, ...change } });
      expect(purchase.canUseResult()).toBe(false);
    },
  );

  it.each(orders)('rechecks identity when $finishFirst settles first after starting $startFirst first',
    ({ startFirst, finishFirst }) => {
      const { review } = reviewClaim();
      const earlyInspection = startFirst === 'inspection' ? review.beginInspection() : undefined;
      const purchase = review.beginPurchase();
      const inspection = earlyInspection ?? review.beginInspection();
      const finish = {
        purchase: () => purchase.finish({ facts: { ...payable, order_id: 'other-order' } }),
        inspection: () => inspection.finish({ facts: payable }),
      };
      finish[finishFirst]();
      expect(purchase.canUseResult()).toBe(false);
      expect(inspection.canUseResult()).toBe(false);
      finish[finishFirst === 'purchase' ? 'inspection' : 'purchase']();
      expect(purchase.canUseResult()).toBe(false);
      expect(inspection.canUseResult()).toBe(false);
    });
});

describe('open-to-consumed binding race', () => {
  it.each(orders.flatMap(order => ['success', 'lost response'].map(result => ({ ...order, result }))))(
    'requires a fresh bound receipt after purchase $result when $startFirst starts first and $finishFirst settles first',
    ({ startFirst, finishFirst, result }) => {
      const { review } = reviewClaim(open);
      const earlyInspection = startFirst === 'inspection' ? review.beginInspection() : undefined;
      const purchase = review.beginPurchase();
      const inspection = earlyInspection ?? review.beginInspection();
      const stale = review.beginInspection();
      const finish = {
        purchase: () => purchase.finish(result === 'success' ? { facts: ids } : { refusal: 'transient' }),
        inspection: () => inspection.finish({ refusal: 'binding-changed' }),
      };
      finish[finishFirst]();
      expect(purchase.canUseResult()).toBe(false);
      finish[finishFirst === 'purchase' ? 'inspection' : 'purchase']();
      stale.finish({ facts: payable });
      expect(purchase.canUseResult()).toBe(false);
      expect(stale.canUseResult()).toBe(false);

      const missingBinding = review.beginInspection();
      missingBinding.finish({ facts: { ...processing, transaction_id: undefined } });
      expect(missingBinding.canUseResult()).toBe(false);
      const fresh = review.beginInspection();
      fresh.finish({ facts: processing });
      expect(fresh.canUseResult()).toBe(true);
      expect(purchase.canUseResult()).toBe(false);
    });

  it.each(orders.flatMap(order => [
    { ...order, result: 'lost response', outcome: { refusal: 'transient' } as const },
    { ...order, result: 'success with identifiers', outcome: { facts: ids } },
    { ...order, result: 'success without identifiers', outcome: { facts: {} } },
  ]))(
    'withholds premature receipts after a binding refusal and $result when $startFirst starts first and $finishFirst settles first',
    ({ startFirst, finishFirst, outcome }) => {
      const { review } = reviewClaim(open);
      const earlyInspection = startFirst === 'inspection' ? review.beginInspection() : undefined;
      const purchase = review.beginPurchase();
      const inspection = earlyInspection ?? review.beginInspection();
      const stale = review.beginInspection();
      inspection.finish({ refusal: 'binding-changed' });
      stale.finish({ facts: { ...processing, order_id: 'stale-order' } });
      expect(stale.canUseResult()).toBe(false);

      const mismatched = review.beginInspection();
      const premature = review.beginInspection();
      const withheld = () => {
        expect(mismatched.canUseResult()).toBe(false);
        expect(premature.canUseResult()).toBe(false);
        expect(purchase.canUseResult()).toBe(false);
      };
      const finish = {
        purchase: () => purchase.finish(outcome),
        inspection: () => {
          mismatched.finish({ facts: { ...processing, order_id: 'other-order' } });
          premature.finish({ facts: processing });
        },
      };
      withheld();
      finish[finishFirst]();
      withheld();
      finish[finishFirst === 'purchase' ? 'inspection' : 'purchase']();
      withheld();

      const openAgain = review.beginInspection();
      openAgain.finish({ facts: open });
      expect(openAgain.canUseResult()).toBe(false);
      const fresh = review.beginInspection();
      fresh.finish({ facts: processing });
      expect(fresh.canUseResult()).toBe(true);
      withheld();
    },
  );

  it.each(['receipt', 'refusal'].flatMap(startFirst =>
    ['receipt', 'refusal'].flatMap(finishFirst =>
      [false, true].map(lost => ({ startFirst, finishFirst, lost })))))(
    'recovers overlapping inspections when $startFirst starts first, $finishFirst settles first, and prior purchase loss is $lost',
    ({ startFirst, finishFirst, lost }) => {
      const { review } = reviewClaim(open);
      if (lost) review.beginPurchase().finish({ refusal: 'transient' });
      const first = review.beginInspection();
      const second = review.beginInspection();
      const [receipt, refusal] = startFirst === 'receipt' ? [first, second] : [second, first];
      const finishReceipt = () => receipt.finish({ facts: payable });
      const finishRefusal = () => refusal.finish({ refusal: 'binding-changed' });
      const [finish, finishLast] = finishFirst === 'receipt' ? [finishReceipt, finishRefusal] : [finishRefusal, finishReceipt];
      const withheld = () => {
        expect(receipt.canUseResult()).toBe(false);
        expect(refusal.canUseResult()).toBe(false);
      };

      withheld();
      finish();
      withheld();
      finishLast();
      withheld();
      for (const facts of [open, { ...processing, price_cents: 1300 }, { ...processing, transaction_id: undefined }]) {
        const invalid = review.beginInspection();
        invalid.finish({ facts });
        expect(invalid.canUseResult()).toBe(false);
      }
      const fresh = review.beginInspection();
      fresh.finish({ facts: payable });
      expect(fresh.canUseResult()).toBe(true);
      withheld();
    });

  it('keeps a binding refusal terminal when its inspection started after consumption', () => {
    const { tracker, review } = reviewClaim(open);
    const older = review.beginInspection();
    review.beginInspection().finish({ facts: processing });
    const conflict = review.beginInspection();
    expect(conflict.canUseResult()).toBe(false);
    conflict.finish({ refusal: 'binding-changed' });
    older.finish({ refusal: 'binding-changed' });
    expect(older.canUseResult()).toBe(false);
    expect(conflict.canUseResult()).toBe(false);
    review.release();

    const remount = tracker.openReview('buyer-a', 'token-a');
    const fresh = remount.beginInspection();
    fresh.finish({ facts: payable });
    expect(fresh.canUseResult()).toBe(false);
  });

  it.each([true, false])('recovers a known-open inspection binding refusal after a lost response: %s', lost => {
    const { tracker, review } = reviewClaim(open);
    if (lost) review.beginPurchase().finish({ refusal: 'transient' });
    review.beginInspection().finish({ refusal: 'binding-changed' });
    review.release();

    const remount = tracker.openReview('buyer-a', 'token-a');
    for (const change of [
      { listing_id: 'other-listing' }, { version_id: 'other-version' }, { transaction_id: undefined }, { order_id: undefined },
    ]) {
      const invalid = remount.beginInspection();
      invalid.finish({ facts: { ...processing, ...change } });
      expect(invalid.canUseResult()).toBe(false);
    }
    const fresh = remount.beginInspection();
    fresh.finish({ facts: processing });
    expect(fresh.canUseResult()).toBe(true);
  });

  it.each(orders)('requires a fully bound post-loss receipt when $startFirst starts first and $finishFirst settles first',
    ({ startFirst, finishFirst }) => {
      const { review } = reviewClaim(open);
      const earlyInspection = startFirst === 'inspection' ? review.beginInspection() : undefined;
      const purchase = review.beginPurchase();
      const inspection = earlyInspection ?? review.beginInspection();
      const finish = {
        purchase: () => purchase.finish({ refusal: 'transient' }),
        inspection: () => inspection.finish({ facts: open }),
      };
      finish[finishFirst]();
      expect(inspection.canUseResult()).toBe(false);
      finish[finishFirst === 'purchase' ? 'inspection' : 'purchase']();
      expect(inspection.canUseResult()).toBe(false);

      for (const facts of [open, { ...processing, order_id: undefined }, { ...processing, transaction_id: undefined }]) {
        const invalid = review.beginInspection();
        invalid.finish({ facts });
        expect(invalid.canUseResult()).toBe(false);
      }
      const fresh = review.beginInspection();
      fresh.finish({ facts: processing });
      expect(fresh.canUseResult()).toBe(true);
    });
});

const factChanges = {
  handoff_id: 'other-handoff', listing_id: 'other-listing', version_id: 'other-version', price_cents: 1300,
  currency: 'EUR', license_sha256: 'd'.repeat(64), covenant_sha256: 'd'.repeat(64), rider_sha256: null,
  order_id: 'other-order', transaction_id: 'other-transaction',
};
const mismatches = Object.keys(factChanges).flatMap(field => [
  { field, scenario: 'changed', change: { [field]: factChanges[field as keyof typeof factChanges] } },
  { field, scenario: 'missing', change: { [field]: undefined } },
]);

describe('post-loss recovery', () => {
  it.each(mismatches)('rejects a $scenario $field after a lost consumed purchase response', ({ change }) => {
    const { review } = reviewClaim();
    review.beginPurchase().finish({ refusal: 'transient' });
    const invalid = review.beginInspection();
    invalid.finish({ facts: { ...processing, ...change } });
    expect(invalid.canUseResult()).toBe(false);
    const fresh = review.beginInspection();
    fresh.finish({ facts: processing });
    expect(fresh.canUseResult()).toBe(true);
  });

  it.each(['terminal', 'binding-changed'] as const)('keeps a purchase %s refusal across lost responses and remounts',
    refusal => {
      const { tracker, review } = reviewClaim(open);
      const lost = review.beginPurchase();
      review.beginPurchase().finish({ refusal });
      lost.finish({ refusal: 'transient' });
      review.beginInspection().finish({ refusal: 'binding-changed' });
      review.release();

      const remount = tracker.openReview('buyer-a', 'token-a');
      const fresh = remount.beginInspection();
      fresh.finish({ facts: processing });
      expect(fresh.canUseResult()).toBe(false);
    });
});

describe('recoverable handoff identity', () => {
  it.each(['ordinary remount', 'same-buyer view transition'].flatMap(view =>
    mismatches.map(mismatch => ({ ...mismatch, view }))))(
    'rejects $scenario $field after a $view without a preceding refusal', ({ change, view }) => {
      const { tracker, review } = reviewClaim();
      review.release();
      if (view === 'same-buyer view transition') {
        const other = tracker.openReview('buyer-a', 'token-b');
        const inspection = other.beginInspection();
        inspection.finish({ facts: { ...open, handoff_id: 'handoff-b' } });
        expect(inspection.canUseResult()).toBe(true);
        other.release();
      }
      const remount = tracker.openReview('buyer-a', 'token-a');
      const recovery = remount.beginInspection();
      recovery.finish({ facts: { ...processing, ...change } });
      expect(recovery.canUseResult()).toBe(false);
      const receipt = remount.beginInspection();
      receipt.finish({ facts: { ...payable, ...change } });
      expect(receipt.canUseResult()).toBe(false);
      const matching = remount.beginInspection();
      matching.finish({ facts: processing });
      expect(matching.canUseResult()).toBe(true);
    },
  );

  it.each([
    { order_id: 'other-order' }, { transaction_id: 'other-transaction' },
    { order_id: undefined }, { transaction_id: undefined }, { price_cents: 1300 }, { currency: 'EUR' }, {},
  ])('revalidates %j after unmount and a lost consumed retry response', change => {
    const { tracker, review } = reviewClaim();
    const purchase = review.beginPurchase();
    review.release();
    purchase.finish({ refusal: 'transient' });
    const remount = tracker.openReview('buyer-a', 'token-a');
    const recovery = remount.beginInspection();
    recovery.finish({ facts: { ...processing, ...change } });
    expect(recovery.canUseResult()).toBe(Object.keys(change).length === 0);
  });

  it('learns identifiers from the first matching consumed receipt after a lost open purchase response', () => {
    const { tracker, review } = reviewClaim(open);
    const purchase = review.beginPurchase();
    review.release();
    purchase.finish({ refusal: 'transient' });
    const replacement = tracker.openReview('buyer-a', 'token-a');
    const matching = replacement.beginInspection();
    matching.finish({ facts: processing });
    expect(matching.canUseResult()).toBe(true);
    replacement.release();
    const remount = tracker.openReview('buyer-a', 'token-a');
    const changed = remount.beginInspection();
    changed.finish({ facts: { ...processing, transaction_id: 'other-transaction' } });
    expect(changed.canUseResult()).toBe(false);
  });

  it('shares pending refusals across same-claim views and isolates other buyer and handoff scopes', () => {
    const { tracker, review } = reviewClaim();
    const purchase = review.beginPurchase();
    const replacement = tracker.openReview('buyer-a', 'token-a');
    review.release();
    const same = replacement.beginInspection();
    same.finish({ facts: payable });
    expect(same.canUseResult()).toBe(false);
    const independent = [tracker.openReview('buyer-a', 'token-b'), tracker.openReview('buyer-b', 'token-a')]
      .map(view => {
        const check = view.beginInspection();
        check.finish({ facts: { ...payable, order_id: 'other-order' } });
        expect(check.canUseResult()).toBe(true);
        return check;
      });
    purchase.finish({ refusal: 'terminal' });
    expect(same.canUseResult()).toBe(false);
    expect(independent.every(check => check.canUseResult())).toBe(true);
    expect(() => tracker.openReview('buyer-a', '')).toThrow();
  });

  it('allows the replay lifecycle to release a claim after an unmounted request settles', () => {
    const { tracker, review } = reviewClaim();
    const purchase = review.beginPurchase();
    review.release();
    purchase.finish({ refusal: 'terminal' });
    review.setRecoverableClaim(false);
    const remount = tracker.openReview('buyer-a', 'token-a');
    const inspection = remount.beginInspection();
    inspection.finish({ facts: payable });
    expect(inspection.canUseResult()).toBe(true);
    remount.setRecoverableClaim(true);
    remount.release();
    review.setRecoverableClaim(false);
    const latest = tracker.openReview('buyer-a', 'token-a');
    const changed = latest.beginInspection();
    changed.finish({ facts: { ...payable, order_id: 'changed-order' } });
    expect(changed.canUseResult()).toBe(false);
  });

  it.each([true, false])('ignores a released sibling clearing the claim while the replacement is mounted: %s',
    clearWhileMounted => {
      const { tracker, review } = reviewClaim();
      const sibling = tracker.openReview('buyer-a', 'token-a');
      review.release();
      if (clearWhileMounted) review.setRecoverableClaim(false);
      sibling.release();
      if (!clearWhileMounted) review.setRecoverableClaim(false);

      const remount = tracker.openReview('buyer-a', 'token-a');
      const changed = remount.beginInspection();
      changed.finish({ facts: { ...payable, order_id: 'changed-order' } });
      expect(changed.canUseResult()).toBe(false);
    });

  it.each([true, false])('ignores a mounted older sibling clearing the claim when the older view releases first: %s', olderFirst => {
    const { tracker, review } = reviewClaim();
    const sibling = tracker.openReview('buyer-a', 'token-a');
    review.setRecoverableClaim(false);
    const [first, last] = olderFirst ? [review, sibling] : [sibling, review];
    first.release();
    last.release();

    const remount = tracker.openReview('buyer-a', 'token-a');
    const changed = remount.beginInspection();
    changed.finish({ facts: { ...payable, order_id: 'changed-order' } });
    expect(changed.canUseResult()).toBe(false);
    const matching = remount.beginInspection();
    matching.finish({ facts: payable });
    expect(matching.canUseResult()).toBe(true);
  });

  it.each([true, false])('lets the last surviving view retire the claim with its purchase still pending: %s', clearBeforeSettlement => {
    const { tracker, review } = reviewClaim();
    const sibling = tracker.openReview('buyer-a', 'token-a');
    sibling.beginInspection().finish({ refusal: 'binding-changed' });
    sibling.release();
    const stillRefused = review.beginInspection();
    stillRefused.finish({ facts: payable });
    expect(stillRefused.canUseResult()).toBe(false);
    const purchase = review.beginPurchase();
    review.release();
    if (clearBeforeSettlement) review.setRecoverableClaim(false);
    purchase.finish({ facts: ids });
    if (!clearBeforeSettlement) review.setRecoverableClaim(false);
    expect(purchase.canUseResult()).toBe(false);

    const remount = tracker.openReview('buyer-a', 'token-a');
    const fresh = remount.beginInspection();
    fresh.finish({ facts: { ...payable, order_id: 'changed-order' } });
    expect(fresh.canUseResult()).toBe(true);
  });

  it('cleans up after claim release, the last view and pending work', () => {
    const { tracker, review } = reviewClaim();
    const prior = review.beginInspection();
    prior.finish({ facts: payable });
    const pending = review.beginPurchase();
    review.setRecoverableClaim(false);
    review.release();
    review.release();
    expect(prior.canUseResult()).toBe(false);
    const replacement = tracker.openReview('buyer-a', 'token-a');
    const mismatch = replacement.beginInspection();
    mismatch.finish({ facts: { ...processing, order_id: 'other-order' } });
    expect(mismatch.canUseResult()).toBe(false);
    replacement.release();
    pending.finish({ refusal: 'terminal' });
    const fresh = tracker.openReview('buyer-a', 'token-a');
    pending.finish({ refusal: 'terminal' });
    const check = fresh.beginInspection();
    check.finish({ facts: { ...processing, order_id: 'other-order' } });
    expect(check.canUseResult()).toBe(true);
  });
});

it.each(['receipt', 'refusal'] as const)('preserves a saved binding claim when a sibling %s settles first', first => {
  const review = createHandoffOperationTracker().openReview('buyer-a', 'token-a');
  review.restoreSavedClaims(new Map([[checkoutReplayKey('buyer-a', open.listing_id, open.version_id, 'token-a'), {
    accept_license_sha256: open.license_sha256, accept_covenant_sha256: open.covenant_sha256,
    accept_rider_sha256: open.rider_sha256, authority_confirmed: true, typed_name: 'Ada Buyer',
    signer_title: 'Director', business_legal_name: 'Buyer Ltd', jurisdiction: 'GB',
  }]]));
  const refusal = review.beginInspection(false);
  const receipt = review.beginInspection(false);
  const settle = {
    refusal: () => refusal.finish({ refusal: 'binding-changed' }),
    receipt: () => receipt.finish({ facts: processing, receipt: 'processing' }),
  };

  settle[first]();
  settle[first === 'receipt' ? 'refusal' : 'receipt']();
  expect(receipt.access()).toBeUndefined();
  expect(review.getRefusal()).toBe('binding');
  const conflicting = review.beginInspection();
  conflicting.finish({ facts: { ...processing, order_id: 'changed-order' }, receipt: 'processing' });
  expect(conflicting.access()).toBeUndefined();
  expect(review.getRefusal()).toBe('terminal');

  const matching = review.beginInspection();
  matching.finish({ facts: payable, receipt: 'finalised' });
  expect(matching.access()).toBeUndefined();
});

it('never retires a purchase gate with an elapsed open observation', () => {
  const { review } = reviewClaim(open);
  review.beginPurchase().finish({ refusal: 'gate' });
  const elapsed = review.beginInspection();
  elapsed.finish({ facts: { ...open, expires_at: '2000-01-01T00:00:00Z' } });
  expect(elapsed.access()).toBeUndefined();
  expect(elapsed.rejectedAcceptance()).toBe(false);
  expect(review.getRefusal()).toBe('purchase-gate');
  expect(review.hasRecoverableClaim()).toBe(true);
});
