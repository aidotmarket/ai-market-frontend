import { expect, it } from 'vitest';
import { isStripeCheckoutUrl, referencePrice, sponsoredCategoryKey } from './sponsoredSlots';

it.each([
  ['Healthcare and Life Sciences', 'healthcare-life-sciences'],
  ['  Healthcare & Life Sciences  ', 'healthcare-life-sciences'],
  ['AI & Machine Learning', 'ai-machine-learning'],
  ['financial-data', 'financial-data'],
  ['Unknown category', ''],
])('prefills the sponsored category for %s', (category, expected) => {
  expect(sponsoredCategoryKey(category)).toBe(expected);
});

it.each([
  'http://checkout.stripe.com',
  'https://stripe.com',
  'https://evilstripe.com',
  'https://checkout.stripe.com.evil.example',
  'https://checkout.stripe.com@evil.example',
  'https://user@checkout.stripe.com',
  '//checkout.stripe.com',
  'javascript:alert(1)',
  'not a URL',
])('rejects %s', value => {
  expect(isStripeCheckoutUrl(value)).toBe(false);
});

it.each(['https://checkout.stripe.com/c/pay/123', 'https://pay.stripe.com/abc'])('allows %s', value => {
  expect(isStripeCheckoutUrl(value)).toBe(true);
});

it.each([
  ['category', 1, ['$129', '$229', '$399']],
  ['category', 2, ['$89', '$159', '$279']],
  ['global', 1, ['$249', '$449', '$799']],
  ['global', 2, ['$179', '$319', '$579']],
] as const)('shows the 1A prices for %s slot %i', (scope, slot, prices) => {
  expect(([7, 14, 30] as const).map(days => referencePrice(scope, slot, days))).toEqual(prices);
});
