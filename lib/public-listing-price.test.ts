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
  for (const value of ['0', '0.00', '0,00', '249,99']) expect(belowPublicListingFloor(value)).toBe(true);
  for (const value of ['', 'NaN', '-1', '250.001']) expect(belowPublicListingFloor(value)).toBe(false);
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

it.each(Object.values(publicListingPriceCopy))('distinguishes the exact storage refusal from public admission', copy => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  const detail = { code: 'price_below_minimum', minimum: '25.00', currency: 'USD' };
  const refusal = (overrides = {}, status = 422) => ({ response: { status, data: { detail: { ...detail, ...overrides } } } });
  expect(publicPriceRefusal(refusal(), copy)).toBe(copy.storageMinimum);
  expect(publicPriceRefusal(refusal(), copy, 'readOnly')).toBe(copy.priceReasons.storageMinimum);
  expect(publicPriceRefusal(refusal({ currency: 'EUR' }), copy)).toBeUndefined();
  expect(publicPriceRefusal(refusal({ minimum: '25,00' }), copy)).toBeUndefined();
  expect(publicPriceRefusal(refusal({ minimum: 25 }), copy)).toBeUndefined();
  expect(publicPriceRefusal(refusal({}, 409), copy)).toBeUndefined();
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
  expect(publicPriceRefusal(refusal(), copy)).toBeUndefined();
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

// PublicCommercialPriceError at backend 522c4de15a93, wrapped in FastAPI's detail object.
const writerRefusal = (overrides: Record<string, unknown> = {}, status = 422) => ({
  response: { status, data: { detail: {
    code: 'public_price_below_minimum',
    message: 'Set the public commercial price to at least USD $250.00, then review and retry.',
    field: 'price', currency: 'USD', minimum_cents: 25_000, ...overrides,
  } } },
});

it.each([
  ['public_price_below_minimum', 'price', 'belowMinimum'],
  ['public_price_invalid', 'price', 'amountFormat'],
  ['public_price_invalid', 'price_cents', 'integerCents'],
  ['public_price_currency_unsupported', 'currency', 'unsupportedCurrency'],
  ['public_price_confirmation_required', 'price', 'confirmationRequired'],
  ['public_effective_price_unproven', 'price', 'effectivePriceUnproven'],
] as const)('uses specific guidance for %s on %s in every existing locale', (code, field, key) => {
  for (const copy of Object.values(publicListingPriceCopy)) {
    const error = writerRefusal({ code, field });
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    expect(publicPriceRefusal(error, copy)).toBe(copy[key]);
    expect(publicPriceRefusal(error, copy, 'readOnly')).toBe(copy.priceReasons[key]);
    if (key !== 'belowMinimum') expect(publicPriceRefusal(error, copy)).not.toBe(copy.belowMinimum);
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
    expect(publicPriceRefusal(error, copy)).toBeUndefined();
    expect(publicPriceRefusal(error, copy, 'readOnly')).toBeUndefined();
  }
});

it.each([
  { minimum_cents: '25000' }, { minimum_cents: 2500 }, { currency: 'EUR' },
  { field: 'subscription_price_monthly' }, { code: 'unknown_price_error' },
])('leaves unrecognized 422 fields to the caller (%j)', detail => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  expect(publicPriceRefusal(writerRefusal(detail), publicListingPriceCopy.en)).toBeUndefined();
});

it('does not interpret the writer code outside its HTTP 422 envelope', () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  expect(publicPriceRefusal(writerRefusal({}, 409), publicListingPriceCopy.en)).toBeUndefined();
  expect(publicPriceRefusal({ response: { status: 422, data: writerRefusal().response.data.detail } }, publicListingPriceCopy.en)).toBeUndefined();
});
