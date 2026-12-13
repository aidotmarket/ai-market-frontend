import {afterEach, expect, it, vi} from 'vitest';
import {belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy, publicPriceRefusal} from './public-listing-price';

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['249.99', 24999], ['250', 25000], ['250.00', 25000], ['000250.10', 25010],
  ['0.00', 0], ['999999.99', 99999999], ['1000000.00', 100000000],
  ['249.999', undefined], ['1e3', undefined], ['Infinity', undefined],
  ['250\n', undefined], ['-0.01', undefined], ['250 EUR', undefined], ['', undefined],
  ['249,99', 24999], ['250,0', 25000], ['0,07', 7], ['999999,99', 99999999],
  ['1,000', undefined], ['1.000,00', undefined], ['1,000.00', undefined],
  ['99,,50', undefined], ['99,', undefined], ['99, 50', undefined],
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

it.each([
  { minimum: '250.00', currency: 'USD', publicFloor: true },
  { minimum: '25.00', currency: 'USD', publicFloor: false },
  { minimum: '250.00', currency: 'EUR', publicFloor: false },
  { minimum: '250.01', currency: 'USD', publicFloor: false },
  { minimum: undefined, currency: 'USD', publicFloor: false },
])('classifies a structured 422 for $minimum $currency', ({ minimum, currency, publicFloor }) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  const copy = publicListingPriceCopy.en;
  const refusal = { response: { status: 422, data: { detail: { code: 'price_below_minimum', minimum, currency } } } };
  expect(publicPriceRefusal(refusal, copy)).toBe(publicFloor ? copy.refusal : undefined);
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
  expect(publicPriceRefusal(refusal, copy)).toBeUndefined();
});

it('leaves other 422 price errors to the caller’s existing error handling', () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  const error = {
    response: { status: 422, data: { detail: [
      { loc: ['body', 'price'], type: 'value_error', msg: 'Paid listings must be at least $25; free listings must be $0' },
    ] } },
  };
  expect(publicPriceRefusal(error, publicListingPriceCopy.en)).toBeUndefined();
});

it.each([
  { status: 422, code: 'public_price_below_minimum', currency: 'USD', minimum_cents: 25000, floor: true },
  { status: 422, code: 'public_price_below_minimum', currency: 'USD', minimum_cents: 25000, floor: true,
    message: 'Set the public commercial price to at least USD $250.00, then review and retry.' },
  { status: 422, code: 'public_price_below_minimum', currency: 'USD', minimum_cents: '25000', floor: false },
  { status: 422, code: 'public_price_below_minimum', currency: 'USD', minimum_cents: 2500, floor: false },
  { status: 422, code: 'public_price_below_minimum', currency: 'EUR', minimum_cents: 25000, floor: false },
  { status: 422, code: 'public_price_invalid', currency: 'USD', minimum_cents: 25000, floor: false },
  { status: 422, code: 'public_effective_price_unproven', currency: 'USD', minimum_cents: 25000, floor: false },
  { status: 409, code: 'public_price_below_minimum', currency: 'USD', minimum_cents: 25000, floor: false },
])('classifies the WIP 422 contract ($status $code $currency $minimum_cents)', ({status, floor, ...detail}) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  const copy = publicListingPriceCopy.en;
  const refusal = { response: { status, data: { detail } } };
  expect(publicPriceRefusal(refusal, copy)).toBe(floor ? copy.refusal : undefined);
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
  expect(publicPriceRefusal(refusal, copy)).toBeUndefined();
});
