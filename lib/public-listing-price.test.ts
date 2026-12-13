import {afterEach, expect, it, vi} from 'vitest';
import {belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy, publicPriceRefusal} from './public-listing-price';

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['249.99', 24999], ['250', 25000], ['250.00', 25000], ['000250.10', 25010],
  ['0.00', 0], ['999999.99', 99999999], ['1000000.00', undefined],
  ['249.999', undefined], ['1e3', undefined], ['Infinity', undefined],
  ['250\n', undefined], ['-0.01', undefined], ['250 EUR', undefined], ['', undefined],
])('validates %s in exact USD cents', (price, cents) => {
  expect(listingPriceCents(price)).toBe(cents);
});

it('defaults off and rolls back without changing a stored or entered price', () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', undefined);
  const price = '249.99';
  expect(publicListingFloorEnabled()).toBe(false);
  expect(belowPublicListingFloor(price)).toBe(false);
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  expect(belowPublicListingFloor(price)).toBe(true);
  expect(belowPublicListingFloor('250.00')).toBe(false);
  expect(belowPublicListingFloor('0')).toBe(false);
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
  expect(belowPublicListingFloor(price)).toBe(false);
  expect(listingPriceCents(price)).toBe(24999);
});

it('uses localized guidance for explicit pricing refusals and leaves unrelated conflicts alone', () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  for (const copy of Object.values(publicListingPriceCopy)) {
    const refusal = {response: {status: 409, data: {detail: {message: 'Effective price must be at least $250.'}}}};
    expect(publicPriceRefusal(refusal, copy)).toBe(copy.refusal);
    expect(publicPriceRefusal({response: {status: 409, data: {detail: 'Source changed'}}}, copy)).toBeUndefined();
  }
});

it('accepts a Spanish decimal comma without treating grouping separators as price digits', () => {
  expect(listingPriceCents('249,99', 'es')).toBe(24999);
  expect(listingPriceCents('250,00', 'es')).toBe(25000);
  expect(listingPriceCents('1.000,00', 'es')).toBeUndefined();
  expect(listingPriceCents('249,99', 'en')).toBeUndefined();
});
