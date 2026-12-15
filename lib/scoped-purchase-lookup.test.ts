import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createScopedPurchaseLookup } from './scoped-purchase-lookup';

const client = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/api/client', () => ({ api: client }));

const scope = { buyerId: 'buyer-a', listingId: 'listing-a', sessionGeneration: 1 };

function order(id: string, status = 'paid', listingId = scope.listingId) {
  return { id, status, listing_id: listingId };
}

function fullPage(start = 0) {
  return Array.from({ length: 100 }, (_, index) => order(`other-${start + index}`, 'paid', 'other-listing'));
}

function queuePages(...pages: unknown[]) {
  for (const data of pages) client.get.mockResolvedValueOnce({ data });
}

function expectOffsets(...offsets: number[]) {
  expect(client.get.mock.calls).toEqual(offsets.map(offset => ['/orders/mine', { params: { limit: 100, offset } }]));
}

function deferredPage() {
  let resolve!: (response: { data: unknown }) => void;
  let reject!: (error: Error) => void;
  const response = new Promise((done, fail) => { resolve = done; reject = fail; });
  client.get.mockReturnValueOnce(response);
  return { finish: (data: unknown) => resolve({ data }), fail: () => reject(new Error('Interrupted read')) };
}

function scopedLookup() {
  const lookup = createScopedPurchaseLookup();
  lookup.setScope(scope);
  return lookup;
}

beforeEach(() => {
  client.get.mockReset();
  client.get.mockRejectedValue(new Error('Unexpected page request'));
});

describe('scoped purchase lookup', () => {
  it.each(['paid', 'delivered'])('finds a later %s order ahead of a newer created order', async status => {
    const lookup = scopedLookup();
    const first = fullPage();
    first[0] = order('new-created', 'created');
    queuePages(first, fullPage(100), [
      { ...order('protected', status), access_expired: true },
      order('other-protected', 'delivered', 'other-listing'),
    ]);

    await lookup.check();

    expectOffsets(0, 100, 200);
    expect(lookup.getResult()).toEqual({
      kind: 'protected',
      order: { id: 'protected', status, access_expired: true },
    });
  });

  it('finds a protected order at the exact page boundary', async () => {
    const lookup = scopedLookup();
    const first = fullPage();
    first[99] = order('boundary', 'delivered');
    queuePages(first);

    await lookup.check();

    expectOffsets(0);
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'boundary' } });
  });

  it('requires an empty next page to establish absence after an exact multiple', async () => {
    const lookup = scopedLookup();
    queuePages(fullPage(), fullPage(100));
    const last = deferredPage();

    const checking = lookup.check();
    await vi.waitFor(() => expectOffsets(0, 100, 200));
    expect(lookup.getResult()).toEqual({ kind: 'pending' });
    last.finish([]);
    await checking;

    expect(lookup.getResult()).toEqual({ kind: 'absent' });
  });

  it('reports an empty first page as absent and makes no read without a scope', async () => {
    const lookup = createScopedPurchaseLookup();
    await lookup.check();
    expectOffsets();
    expect(lookup.getResult()).toEqual({ kind: 'idle' });

    lookup.setScope(scope);
    queuePages([]);
    await lookup.check();

    expectOffsets(0);
    expect(lookup.getResult()).toEqual({ kind: 'absent' });
  });

  it('retains the first created match and rechecks from zero for a protected order', async () => {
    const lookup = scopedLookup();
    const first = fullPage();
    first[0] = order('new-created', 'created');
    queuePages(first, [order('older-created', 'created')]);

    await lookup.check();
    expect(lookup.getResult()).toMatchObject({ kind: 'created', order: { id: 'new-created' } });

    const recheck = deferredPage();
    const checking = lookup.check();
    expect(lookup.getResult()).toEqual({ kind: 'pending' });
    recheck.finish([order('new-created', 'paid')]);
    await checking;

    expectOffsets(0, 100, 0);
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'new-created', status: 'paid' } });
  });

  it.each([
    'in_escrow', 'pending_delivery', 'completed', 'disputed', 'resolved',
    'delivery_failed', 'partially_refunded', 'pending_fulfillment', 'fulfilled',
  ])('retains protection for %s', async status => {
    const lookup = scopedLookup();
    queuePages([order('existing', status)]);
    await lookup.check();
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { status } });
  });

  it.each(['refunded', 'cancelled', 'payment_failed'])('reports absence for %s and a protected order for another listing', async status => {
    const lookup = scopedLookup();
    queuePages([
      order('negative', status),
      order('elsewhere', 'delivered', 'other-listing'),
    ]);
    await lookup.check();
    expect(lookup.getResult()).toEqual({ kind: 'absent' });
  });

  it.each(['future_state', ' paid ', 'Paid', '__proto__', 'constructor', 'toString'])('reports unsupported status %j as unavailable', async status => {
    const lookup = scopedLookup();
    queuePages([order('unsupported', status)]);

    await lookup.check();

    expectOffsets(0);
    expect(lookup.getResult()).toEqual({ kind: 'unavailable' });
  });

  it('clears prior absence and withholds a created match when a later page has an unsupported status', async () => {
    const lookup = scopedLookup();
    queuePages([]);
    await lookup.check();
    expect(lookup.getResult()).toEqual({ kind: 'absent' });

    const first = fullPage();
    first[0] = order('created', 'created');
    queuePages(first);
    const last = deferredPage();

    const checking = lookup.check();
    await vi.waitFor(() => expectOffsets(0, 0, 100));
    expect(lookup.getResult()).toEqual({ kind: 'pending' });
    last.finish([order('unsupported', 'future_state', 'other-listing')]);
    await checking;

    expectOffsets(0, 0, 100);
    expect(lookup.getResult()).toEqual({ kind: 'unavailable' });
  });

  it('withholds absence and a partial created match after a later error, then retries from zero', async () => {
    const lookup = scopedLookup();
    const first = fullPage();
    first[0] = order('created', 'created');
    queuePages(first);
    client.get.mockRejectedValueOnce(new Error('Second page unavailable'));

    await lookup.check();
    expect(lookup.getResult()).toEqual({ kind: 'unavailable' });

    queuePages(fullPage(), [order('recovered')]);
    await lookup.check();

    expectOffsets(0, 100, 0, 100);
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'recovered' } });
  });

  it.each([
    ['a non-array response', { orders: [] }],
    ['a malformed row after a match', [order('matching'), { id: 'missing-listing' }]],
    ['a sparse page', new Array(1)],
    ['a malformed status', [{ ...order('matching'), status: null }]],
    ['an unsupported status after a protected match', [order('matching'), order('unsupported', 'future_state')]],
    ['an oversized page', [...fullPage(100), order('extra')]],
    ['a repeated page', fullPage()],
    ['partial overlap', [order('matching'), fullPage()[99]]],
    ['duplicate IDs inside a page', [order('matching'), order('matching')]],
    ['an explicitly different buyer', [{ ...order('matching'), buyer_id: 'buyer-b' }]],
  ])('reports %s on a later page as unavailable', async (_label, data) => {
    const lookup = scopedLookup();
    queuePages(fullPage(), data);

    await lookup.check();

    expectOffsets(0, 100);
    expect(lookup.getResult()).toEqual({ kind: 'unavailable' });
  });

  it('bounds paging even if the server keeps returning distinct full pages', async () => {
    const lookup = scopedLookup();
    client.get.mockImplementation((_route, { params }) => Promise.resolve({ data: fullPage(params.offset) }));

    await lookup.check();

    expectOffsets(...Array.from({ length: 20 }, (_, page) => page * 100));
    expect(lookup.getResult()).toEqual({ kind: 'unavailable' });
  });

  it.each([
    ['buyer', { ...scope, buyerId: 'buyer-b' }],
    ['listing', { ...scope, listingId: 'listing-b' }],
    ['session', { ...scope, sessionGeneration: 2 }],
  ] as const)('retires pending and recovered results on a changed %s', async (_field, nextScope) => {
    const lookup = scopedLookup();
    queuePages(fullPage());
    const oldPage = deferredPage();
    const oldCheck = lookup.check();
    await vi.waitFor(() => expectOffsets(0, 100));

    lookup.setScope(nextScope);
    expect(lookup.getResult()).toEqual({ kind: 'idle' });
    queuePages([{ ...order('new-scope', 'delivered', nextScope.listingId), buyer_id: nextScope.buyerId }]);
    await lookup.check();
    oldPage.finish([order('old-scope')]);
    await oldCheck;

    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'new-scope' } });
    lookup.setScope(scope);
    expect(lookup.getResult()).toEqual({ kind: 'idle' });

    queuePages([]);
    await lookup.check();
    expectOffsets(0, 100, 0, 0);
    expect(lookup.getResult()).toEqual({ kind: 'absent' });
    lookup.setScope(nextScope);
    expect(lookup.getResult()).toEqual({ kind: 'idle' });
  });

  it('clears on departure and ignores a completion from the same buyer’s earlier visit', async () => {
    const lookup = scopedLookup();
    const departed = deferredPage();
    const oldCheck = lookup.check();
    lookup.setScope(null);

    expect(lookup.getResult()).toEqual({ kind: 'idle' });
    lookup.setScope(scope);
    const returned = deferredPage();
    const newCheck = lookup.check();
    departed.finish(fullPage());
    await oldCheck;

    expectOffsets(0, 0);
    expect(lookup.getResult()).toEqual({ kind: 'pending' });
    returned.finish([order('current')]);
    await newCheck;
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'current' } });
  });

  it.each(['empty', 'error'] as const)('discards a superseded %s completion during a same-scope recheck', async outcome => {
    const lookup = scopedLookup();
    const superseded = deferredPage();
    const oldCheck = lookup.check();
    const current = deferredPage();
    const newCheck = lookup.check();
    if (outcome === 'empty') superseded.finish([]);
    else superseded.fail();
    await oldCheck;

    expect(lookup.getResult()).toEqual({ kind: 'pending' });
    current.finish([order('current')]);
    await newCheck;
    expectOffsets(0, 0);
    expect(lookup.getResult()).toMatchObject({ kind: 'protected', order: { id: 'current' } });
  });

  it('isolates separate lookup instances', async () => {
    const first = scopedLookup();
    const second = createScopedPurchaseLookup();
    second.setScope({ buyerId: 'buyer-b', listingId: 'listing-b', sessionGeneration: 1 });
    const firstPage = deferredPage();
    const firstCheck = first.check();

    queuePages([]);
    await second.check();
    firstPage.finish([order('first-order')]);
    await firstCheck;

    expect(first.getResult()).toMatchObject({ kind: 'protected', order: { id: 'first-order' } });
    expect(second.getResult()).toEqual({ kind: 'absent' });
  });
});
