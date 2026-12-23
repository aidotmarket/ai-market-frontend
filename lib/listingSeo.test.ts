import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_TITLE_LENGTH,
  META_DESCRIPTION_MAX_LENGTH,
  META_DESCRIPTION_MIN_LENGTH,
  TITLE_TEMPLATE_SUFFIX,
  canonicalListingRedirect,
  isSafeCanonicalSlug,
  listingMetaDescription,
  listingSeoTitle,
  truncateOnWordBoundary,
} from './listingSeo';

const words = (text: string) => text.replace(/…$/u, '').split(' ');

function expectWholeWords(result: string, source: string) {
  const sourceWords = new Set(source.split(/\s+/));
  for (const word of words(result).slice(0, -1)) expect(sourceWords.has(word) || sourceWords.has(`${word},`)).toBe(true);
  const last = words(result).at(-1)!;
  expect(source.split(/\s+/).some(word => word === last || word.replace(/[,;:.!?]+$/u, '') === last)).toBe(true);
}

describe('truncateOnWordBoundary', () => {
  it('keeps short text untouched', () => {
    expect(truncateOnWordBoundary('  Short   text ', 20)).toBe('Short text');
  });

  it('cuts on a word boundary and counts the ellipsis', () => {
    const result = truncateOnWordBoundary('alpha beta gamma delta epsilon', 17);
    expect(result).toBe('alpha beta gamma…');
    expect(result.length).toBeLessThanOrEqual(17);
  });

  it('never ends with "..." or a split word', () => {
    const source = 'Comprehensive maritime vessel positions with port calls, draught, destination and ETA';
    for (let max = 19; max < source.length; max += 7) {
      const result = truncateOnWordBoundary(source, max);
      expect(result.length).toBeLessThanOrEqual(max);
      expect(result).not.toMatch(/\.\.\.$/);
      expectWholeWords(result, source);
    }
  });

  it('drops trailing punctuation before the ellipsis', () => {
    expect(truncateOnWordBoundary('one two, three four five', 10)).toBe('one two…');
  });
});

describe('listingSeoTitle', () => {
  it('keeps the rendered document title within 65 characters', () => {
    const title = 'Global Maritime AIS Vessel Positions, Port Calls and Voyage Events Dataset 2019-2025';
    const seo = listingSeoTitle(title);
    expect((seo + TITLE_TEMPLATE_SUFFIX).length).toBeLessThanOrEqual(MAX_DOCUMENT_TITLE_LENGTH);
    expect(seo.endsWith('…')).toBe(true);
    expectWholeWords(seo, title);
  });

  it('leaves short titles unchanged and never returns empty', () => {
    expect(listingSeoTitle('US Census Demographics 2024')).toBe('US Census Demographics 2024');
    expect(listingSeoTitle('')).toBe('Dataset');
  });
});

describe('listingMetaDescription', () => {
  const long = 'Daily retail price observations for 40,000 grocery products across 1,200 stores in the United States, '
    + 'including promotions, unit sizes, brand, category hierarchy and store geography, updated every morning.';

  it('truncates long copy to 140-160 chars on a word boundary', () => {
    const result = listingMetaDescription(long);
    expect(result.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_LENGTH);
    expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toMatch(/\.\.\.$/);
    expectWholeWords(result, long);
  });

  it('pads short copy with marketplace context into the 140-160 range', () => {
    const result = listingMetaDescription('Approved coverage and source notes', {category: 'Business'});
    expect(result.startsWith('Approved coverage and source notes. Business data listed on ai.market')).toBe(true);
    expect(result.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_LENGTH);
    expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
  });

  it('never pads with claims that are false for listings that cannot be bought or lack a schema or licence', () => {
    // Pending-terms, held and paused listings use this padding too, and many have no schema or licence.
    for (const source of ['x', 'Approved coverage and source notes', 'Hourly vessel tracks']) {
      for (const category of [null, 'Business']) {
        const result = listingMetaDescription(source, {category});
        expect(result.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_LENGTH);
        expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
        const padding = result.slice(source.length).toLowerCase();
        for (const claim of ['buy', 'schema', 'licen', 'peer-to-peer', 'free', 'available']) {
          expect(padding).not.toContain(claim);
        }
      }
    }
  });

  it('keeps whole seller sentences rather than cutting off a licence limit', () => {
    const first = 'Hourly air quality readings from 900 municipal sensors across Europe, with station metadata.';
    const limit = 'Commercial use is permitted for internal analytics only and never for resale or redistribution.';
    const result = listingMetaDescription(`${first} ${limit}`);
    expect(result).not.toContain('Commercial use');
    expect(result.startsWith(`${first} Listed on ai.market`)).toBe(true);
    expect(result.length).toBeGreaterThanOrEqual(META_DESCRIPTION_MIN_LENGTH);
    expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
    // Samples and public references are never padded; they fall back to the word-boundary cut.
    expect(listingMetaDescription(`${first} ${limit}`, {pad: false}))
      .toBe(truncateOnWordBoundary(`${first} ${limit}`, META_DESCRIPTION_MAX_LENGTH));
  });

  it('ends at a sentence when whole sentences already fill 140-160 chars', () => {
    const first = 'Daily retail prices for 40,000 grocery products across 1,200 US stores, with promotions and unit sizes.';
    const second = 'Brand, category and store geography are included.';
    const result = listingMetaDescription(`${first} ${second} Commercial use excludes resale to data brokers.`);
    expect(result).toBe(`${first} ${second}`);
  });

  it('keeps copy that is already 140-160 chars', () => {
    const exact = 'x'.repeat(10) + ' ' + 'word '.repeat(27).trim();
    expect(exact.length).toBeGreaterThanOrEqual(140);
    expect(listingMetaDescription(exact)).toBe(exact);
  });

  it('strips Markdown and keeps empty copy empty', () => {
    expect(listingMetaDescription('## Coverage\n**Approved** [notes](https://example.org)')).toMatch(/^Coverage Approved notes\. /);
    expect(listingMetaDescription('')).toBe('');
    expect(listingMetaDescription(null)).toBe('');
  });
});

describe('canonicalListingRedirect', () => {
  const legacy = 'seller-d0ea196e-1234-4abc-8def-0123456789ab';
  const canonical = 'us-county-business-patterns-2024-d0ea196e';

  it('redirects a legacy seller-<uuid> slug to the canonical slug', () => {
    expect(canonicalListingRedirect(legacy, canonical)).toBe(`/listings/${canonical}`);
  });

  it('preserves the requested version', () => {
    expect(canonicalListingRedirect(legacy, canonical, 'v 2')).toBe(`/listings/${canonical}?version=v+2`);
  });

  it('does not redirect canonical, encoded-canonical or slug-less responses', () => {
    expect(canonicalListingRedirect(canonical, canonical)).toBeNull();
    expect(canonicalListingRedirect(encodeURIComponent(canonical), canonical)).toBeNull();
    expect(canonicalListingRedirect(legacy, undefined)).toBeNull();
    expect(canonicalListingRedirect('%E0%A4%A', 'x')).toBe('/listings/x');
  });

  it('does not loop on a canonical slug that contains a percent sign', () => {
    // The redirect target encodes "%" as "%25"; the next request may carry the param decoded or encoded.
    expect(canonicalListingRedirect('x%41', 'x%41')).toBeNull();
    expect(canonicalListingRedirect('x%2541', 'x%41')).toBeNull();
    expect(canonicalListingRedirect('100%-data', '100%-data')).toBeNull();
  });

  it('rejects dot-segments, slashes and control characters in canonical slugs', () => {
    expect(isSafeCanonicalSlug('.')).toBe(false);
    expect(isSafeCanonicalSlug('..')).toBe(false);
    expect(isSafeCanonicalSlug('a/b')).toBe(false);
    expect(isSafeCanonicalSlug('a\\b')).toBe(false);
    expect(isSafeCanonicalSlug('bad\nslug')).toBe(false);
    expect(canonicalListingRedirect(legacy, '..')).toBeNull();
    expect(canonicalListingRedirect(legacy, '.')).toBeNull();
    expect(canonicalListingRedirect(legacy, '../admin')).toBeNull();
  });

  it('preserves valid BCP-47 lang alongside version and drops invalid lang values', () => {
    expect(canonicalListingRedirect(legacy, canonical, null, 'es')).toBe(`/listings/${canonical}?lang=es`);
    expect(canonicalListingRedirect(legacy, canonical, 'v2', 'zh-Hans')).toBe(`/listings/${canonical}?version=v2&lang=zh-Hans`);
    expect(canonicalListingRedirect(legacy, canonical, 'v2', 'not valid!')).toBe(`/listings/${canonical}?version=v2`);
  });
});
