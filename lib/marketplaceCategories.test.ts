import { describe, expect, it } from 'vitest';
import {
  FALLBACK_MARKETPLACE_CATEGORIES,
  formatMarketplaceCategoryName,
  getMarketplaceCategories,
  parseRequestCategories,
} from './marketplaceCategories';

describe('parseRequestCategories', () => {
  it('normalizes known names and values while preserving free-form spelling and first-seen order', () => {
    expect(parseRequestCategories(' Maritime  telemetry , Real  Estate, , RETAIL, REAL-ESTATE, Maritime  telemetry, maritime  telemetry, '))
      .toEqual(['Maritime  telemetry', 'real-estate', 'retail', 'maritime  telemetry']);
  });

  it('returns an empty list when there are no categories', () => {
    expect(parseRequestCategories(' , , ')).toEqual([]);
  });
});

describe('getMarketplaceCategories', () => {
  it('keeps only categories with public inventory and preserves their counts', () => {
    const categories = getMarketplaceCategories({
      Finance: 0,
      healthcare: 2,
      'natural-language-processing': 1,
    });

    expect(categories.map(({ name, value, count }) => ({ name, value, count }))).toEqual([
      { name: 'Healthcare', value: 'healthcare', count: 2 },
      {
        name: 'Natural language processing',
        value: 'natural-language-processing',
        count: 1,
      },
    ]);
  });

  it('sums matching labels and filters by the canonical slug even for legacy-only facets', () => {
    const categories = getMarketplaceCategories({
      'Life Sciences / Structural Biology': 3,
      'Healthcare & Life Sciences': 2,
      'healthcare-life-sciences': 4,
      science: 8,
    });
    expect(categories.map(({name, value, count}) => ({name, value, count}))).toEqual([
      {name: 'Healthcare & Life Sciences', value: 'healthcare-life-sciences', count: 9},
      {name: 'Environmental & Climate', value: 'environmental-climate', count: 8},
    ]);
  });

  it('keeps distinct unknown filter values even when their labels match', () => {
    const categories = getMarketplaceCategories({'future-category': 5, future_category: 2});
    expect(categories.map(({name, value, count}) => ({name, value, count}))).toEqual([
      {name: 'Future category', value: 'future-category', count: 5},
      {name: 'Future category', value: 'future_category', count: 2},
    ]);
  });

  it('uses the one full static catalog when facet data is unavailable', () => {
    const categories = getMarketplaceCategories(null);

    expect(categories).toHaveLength(FALLBACK_MARKETPLACE_CATEGORIES.length);
    expect(categories.map(({ value }) => value)).toEqual(
      FALLBACK_MARKETPLACE_CATEGORIES.map(({ value }) => value),
    );
    expect(categories.every(({ count }) => count === null)).toBe(true);
  });

  it('does not render categories whose available facet count is zero', () => {
    expect(getMarketplaceCategories({ finance: 0, retail: 0 })).toEqual([]);
  });
});

it.each([
  ['financial-data', 'Financial Data'],
  ['alternative-data', 'Alternative Data'],
  ['consumer-retail', 'Consumer & Retail'],
  ['healthcare-life-sciences', 'Healthcare & Life Sciences'],
  ['geospatial-location', 'Geospatial & Location'],
  ['environmental-climate', 'Environmental & Climate'],
  ['technology-web', 'Technology & Web'],
  ['government-public', 'Government & Public'],
  ['energy-utilities', 'Energy & Utilities'],
  ['transportation-logistics', 'Transportation & Logistics'],
  ['real-estate-property', 'Real Estate & Property'],
  ['ai-machine-learning', 'AI & Machine Learning'],
  ['Healthcare & Life Sciences', 'Healthcare & Life Sciences'],
  ['Life Sciences / Structural Biology', 'Healthcare & Life Sciences'],
  ['science', 'Environmental & Climate'],
  ['future-category', 'Future category'],
  ['finance', 'Finance'],
])('labels category %s', (slug, label) => {
  expect(formatMarketplaceCategoryName(slug)).toBe(label);
});

it('formats listing category codes and unknown categories for customers', () => {
  expect(formatMarketplaceCategoryName('ai-machine-learning')).toBe('AI & Machine Learning');
  expect(formatMarketplaceCategoryName('other')).toBe('Other');
  expect(formatMarketplaceCategoryName('climate-research')).toBe('Climate research');
});
