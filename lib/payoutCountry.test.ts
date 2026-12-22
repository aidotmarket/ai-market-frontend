import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { needsInternationalPayout, payoutCountryName, payoutCountryNotice } from './payoutCountry';
import { PUBLIC_PAYOUT_COUNTRIES, STRIPE_PAYS_SELLERS } from './stripeSellerCountries';

const field = (country: string | null, notSupported: boolean) => ({
  country, supported: notSupported ? false : true, support: notSupported ? 'no' : 'yes',
  code: notSupported ? 'STRIPE_COUNTRY_NOT_SUPPORTED' : null,
  action_code: notSupported ? 'REQUEST_INTERNATIONAL_PAYOUT' : null,
});

describe('payout country', () => {
  it.each([undefined, null, 'REQUEST_INTERNATIONAL_PAYOUT', {}, field('US', false),
    { ...field(null, false), support: 'unknown', supported: null }])('does not ask for a request for %j', value => {
    expect(needsInternationalPayout(value)).toBe(false);
  });

  it('asks for a request only on the backend action code', () => {
    expect(needsInternationalPayout(field('HK', true))).toBe(true);
  });

  it.each([
    ['HK', 'Hong Kong'], ['CN', 'China'], ['JP', 'Japan'], ['hk', 'Hong Kong'], ['IN', 'India'],
    ['PH', 'the Philippines'], ['AE', 'the United Arab Emirates'], ['BS', 'the Bahamas'], ['ph', 'the Philippines'],
  ])('names %s as %s', (code, name) => {
    expect(payoutCountryName(code)).toBe(name);
    expect(payoutCountryNotice(field(code, true)))
      .toBe(`Stripe can't send payouts from our US account to a Stripe account in ${name}.`);
  });

  it.each([null, '', 'ZZ', 'AA', 'HKG', '12', 7])('falls back to "your country" for %j', code => {
    expect(payoutCountryName(code)).toBeNull();
    expect(payoutCountryNotice({ country: code })).toBe("Stripe can't send payouts from our US account to a Stripe account in your country.");
  });
});

// General copy shared by seller and public pages, so the two cannot differ.
describe('where Stripe pays sellers', () => {
  const countries = 'Stripe pays sellers in the US, Canada, the UK, Switzerland, Norway, Liechtenstein, Australia, Singapore and the European Union.';

  it('uses the exact list and promises only a request', () => {
    expect(STRIPE_PAYS_SELLERS).toBe(countries);
    expect(PUBLIC_PAYOUT_COUNTRIES).toBe(`${countries} Sellers elsewhere can request an international payout.`);
  });

  it('is written once and imported by the seller and public pages', () => {
    const root = join(__dirname, '..');
    const read = (path: string) => readFileSync(join(root, path), 'utf8');
    for (const path of ['app/dashboard/InternationalPayoutRequest.tsx', 'app/sell-data/page.tsx', 'app/page.tsx']) {
      expect(read(path)).toMatch(/from '@\/lib\/stripeSellerCountries'/);
      expect(read(path)).not.toMatch(/Liechtenstein|most of Europe/);
    }
    expect(read('lib/stripeSellerCountries.ts')).not.toMatch(/payout_country|payoutCountry|REQUEST_INTERNATIONAL_PAYOUT/);
  });
});

// The country and the payout refusal are seller-only: no buyer or public module may read them.
describe('payout country stays on seller pages', () => {
  const root = join(__dirname, '..');
  const sellerOnly = new Set([
    'lib/payoutCountry.ts',
    'api/seller.ts',
    'app/dashboard/InternationalPayoutRequest.tsx',
    'app/dashboard/page.tsx',
    'app/dashboard/stripe-return/page.tsx',
  ]);
  const sources = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' || name.startsWith('.') ? [] : sources(path);
    return /\.(tsx?|mjs|js)$/.test(name) && !/\.(test|spec)\./.test(name) ? [path] : [];
  });
  const files = ['app', 'components', 'lib', 'api', 'hooks', 'store', 'types'].flatMap(dir => sources(join(root, dir)));

  it('finds source files', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it.each([
    /payout_country/,
    /payoutCountry/,
    /InternationalPayoutRequest/,
    /REQUEST_INTERNATIONAL_PAYOUT|STRIPE_COUNTRY_NOT_SUPPORTED/,
  ])('only seller dashboard modules use %s', pattern => {
    const users = files.map(path => relative(root, path)).filter(path => pattern.test(readFileSync(join(root, path), 'utf8')));
    expect(users.filter(path => !sellerOnly.has(path))).toEqual([]);
  });

  it('reads seller payouts only from signed-in dashboard pages', () => {
    const users = files.map(path => relative(root, path))
      .filter(path => /from '@\/api\/seller'/.test(readFileSync(join(root, path), 'utf8')));
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter(path => !path.startsWith('app/dashboard/'))).toEqual([]);
  });
});
