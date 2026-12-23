import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { browseResponse } from '@/tests/listingSummaryFixture';
import type { ListingListItem, SearchResultItem } from '@/types';
import { MarketplaceListingCard } from './MarketplaceListingCard';

const mock = vi.hoisted(() => ({ locale: 'en' as AnonymousAllAILocale }));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAILocale: () => mock.locale }));
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));

const browseItem: ListingListItem = {
  ...browseResponse.items[0],
  pricing_type: 'one_time',
  access_window_days: 30,
  listing_type: 'raw',
  fulfillment_type: 'file_download',
  model_provider: null,
  trust_level: 'L0',
  created_at: browseResponse.items[0].published_at,
};
const searchItem: SearchResultItem = {
  id: 'search-result',
  slug: 'search-result',
  title: 'Datos de ventas',
  description: 'Registros mensuales de ventas.',
  short_description: 'Registros mensuales de ventas.',
  category: 'consumer-retail',
  price: 12,
  privacy_score: null,
  compliance_status: null,
  data_format: 'csv',
  source_row_count: 10,
  tags: [],
};

const expectedLabels = {
  en: 'Original listing language',
  es: 'Idioma original del anuncio',
  'zh-Hans': '商品原始语言',
};

describe.each([
  { surface: 'Browse Marketplace', item: browseItem },
  { surface: 'Find Data', item: searchItem },
])('$surface original listing language badge', ({ item }) => {
  function renderItem(fields: Record<string, unknown> = {}) {
    return renderToStaticMarkup(<MarketplaceListingCard listing={{ ...item, ...fields }} />);
  }

  beforeEach(() => { mock.locale = 'en'; });

  it.each([
    ['en', 'English'], ['es', 'Español'], ['zh-Hans', '简体中文'],
  ])('renders the visible name for %s with its language tag', (code, name) => {
    const html = renderItem({ listing_language: code, dataset_language: 'fr' });
    expect(html).toContain(`${expectedLabels.en}: <span lang="${code}">${name}</span>`);
  });

  it.each(['es', 'zh-Hans'] as const)('uses the %s UI locale for the label', locale => {
    mock.locale = locale;
    const html = renderItem({ listing_language: 'en' });
    expect(html).toContain(`<p lang="${locale}"`);
    expect(html).toContain(`${expectedLabels[locale]}: <span lang="en">English</span>`);
  });

  it('omits the badge when only other language signals are present', () => {
    mock.locale = 'es';
    const html = renderItem({
      title: 'Datos de ventas',
      dataset_language: 'es',
      structured_metadata: { listing_language: 'es' },
    });
    expect(html).toContain('Datos de ventas');
    expect(html).not.toContain(expectedLabels.es);
  });

  it.each([
    null, 'unknown', 'fr', '', 'ES', ' es ', 'zh-CN', 12, ['es'], { code: 'es' },
  ].map(value => ({ value })))('omits the badge for $value', ({ value }) => {
    expect(renderItem({ listing_language: value })).not.toContain(expectedLabels.en);
  });

  it.each([
    { marker: { label: 'SAMPLE', display_only: true }, titlePrefix: 'SAMPLE —' },
    { marker: null, titlePrefix: 'Unavailable —' },
  ])('omits the badge on $titlePrefix cards', ({ marker, titlePrefix }) => {
    const html = renderItem({
      listing_language: 'en',
      generated_sample: marker,
      purchasable: false,
      purchase_hold_reason: 'generated_sample_display_only',
    });
    expect(html).toContain(titlePrefix);
    expect(html).not.toContain(expectedLabels.en);
  });
});
