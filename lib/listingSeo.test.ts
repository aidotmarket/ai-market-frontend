import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_TITLE_LENGTH,
  MAX_LISTING_TITLE_LENGTH,
  META_DESCRIPTION_MAX_LENGTH,
  TITLE_TEMPLATE_SUFFIX,
  canonicalListingRedirect,
  isSafeCanonicalSlug,
  listingMetaDescription,
  listingSeoTitle,
  truncateOnWordBoundary,
} from './listingSeo';

// A high surrogate not followed by a low one, or a low one not preceded by a high one (non-unicode regex).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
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

  it('cuts long copy to 160 chars on a word boundary, ending in "…"', () => {
    const result = listingMetaDescription(long);
    expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toMatch(/\.\.\.$/);
    expectWholeWords(result, long);
  });

  it('keeps short copy short and adds nothing the seller did not write', () => {
    expect(listingMetaDescription('Approved coverage and source notes')).toBe('Approved coverage and source notes');
    expect(listingMetaDescription('x')).toBe('x');
  });

  it('never drops a licence limit after an abbreviation without marking the cut', () => {
    // Council MEDIUM 1 inputs: "U.S.", "e.g." and "approx." are not sentence ends.
    const inputs = [
      'Tick-level quotes for 4,000 equities listed on major exchanges. Commercial use is permitted in the U.S. '
        + 'only for licensed broker-dealers and never for redistribution to any third party.',
      'Licensed for use by U.S. persons only, e.g. registered investment advisers, and not for redistribution '
        + 'to retail clients, data vendors or any affiliate outside the licensed entity.',
      'Sensor readings, approx. 5 million rows of hourly temperature, humidity and pressure from industrial sites, '
        + 'licensed for internal research only and never for resale.',
    ];
    for (const input of inputs) {
      const result = listingMetaDescription(input);
      expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
      if (result !== input) expect(result.endsWith('…')).toBe(true);
      expect(input.startsWith(result.replace(/…$/u, ''))).toBe(true);
      expect(result).not.toContain('ai.market');
    }
  });

  it('strips Markdown and keeps empty copy empty', () => {
    expect(listingMetaDescription('## Coverage\n**Approved** [notes](https://example.org)')).toBe('Coverage Approved notes');
    expect(listingMetaDescription('')).toBe('');
    expect(listingMetaDescription(null)).toBe('');
  });
});

describe('text without word boundaries', () => {
  const zh = '本数据集包含中国三十一个省级行政区二零一五年至二零二四年的逐日空气质量监测数据，涵盖细颗粒物、可吸入颗粒物、二氧化硫、二氧化氮、臭氧和一氧化碳等主要污染物浓度，以及监测站点的经纬度、海拔和所属城市信息。';

  it('cuts a long zh-Hans description by characters within the limit and never empty', () => {
    const source = zh.repeat(2);
    expect(source.length).toBeGreaterThan(META_DESCRIPTION_MAX_LENGTH);
    const result = listingMetaDescription(source);
    expect(result.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_LENGTH);
    expect(result.length).toBeGreaterThan(META_DESCRIPTION_MAX_LENGTH - 5);
    expect(result.endsWith('…')).toBe(true);
    expect(source.startsWith(result.slice(0, -1))).toBe(true);
  });

  it('cuts a long zh-Hans title within the limit and never to "Dataset"', () => {
    const title = zh.slice(0, 60);
    const seo = listingSeoTitle(title);
    expect((seo + TITLE_TEMPLATE_SUFFIX).length).toBeLessThanOrEqual(MAX_DOCUMENT_TITLE_LENGTH);
    expect(seo).not.toBe('Dataset');
    expect(seo.length).toBeGreaterThan(MAX_LISTING_TITLE_LENGTH - 5);
    expect(seo.endsWith('…')).toBe(true);
    expect(title.startsWith(seo.slice(0, -1))).toBe(true);
  });

  it('cuts by characters after a short Latin prefix rather than keeping only the prefix', () => {
    const result = listingMetaDescription(`2024 ${zh.repeat(2)}`);
    expect(result.length).toBeGreaterThan(META_DESCRIPTION_MAX_LENGTH - 5);
  });

  it('cuts one very long token by characters', () => {
    const result = truncateOnWordBoundary('a'.repeat(100), 20);
    expect(result).toBe(`${'a'.repeat(19)}…`);
  });

  it('never splits a surrogate pair or a combined character', () => {
    for (const unit of ['😀', '👩‍👩‍👧', 'e\u0301', '🇨🇳']) {
      for (let max = 2; max < 30; max++) {
        const result = truncateOnWordBoundary(unit.repeat(40), max);
        expect(result.length).toBeLessThanOrEqual(max);
        expect(result.endsWith('…')).toBe(true);
        expect(result).not.toMatch(LONE_SURROGATE);
        expect(result.slice(0, -1).split(unit).every(part => part === '')).toBe(true);
      }
    }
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
});
