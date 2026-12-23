import {CORRECTION_NOTICE_BUYER} from '@/lib/publicPresentation';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ListingListItem, SearchResultItem } from '@/types';
import { browseResponse, conflictingShortDescription, listingSummaryCases, markdownDescription } from '@/tests/listingSummaryFixture';
import { MarketplaceListingCard } from './MarketplaceListingCard';

vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));

describe('MarketplaceListingCard', () => {
  const browseItem = browseResponse.items[0];
  const searchItem = {
    id: browseItem.id, slug: browseItem.slug, title: browseItem.title,
    description: markdownDescription, short_description: conflictingShortDescription,
    category: browseItem.category, price: browseItem.price, privacy_score: null,
    compliance_status: null, data_format: 'csv', source_row_count: 10, tags: [],
  };

  it('truncates oversized legacy tag pills and shows the remaining tag count', () => {
    const oversizedTag = 'Glucose outcomes for Type 2 diabetes in a long-term virtual cohort';
    const tags = [oversizedTag, 'second', 'third', 'fourth', 'fifth', 'sixth'];
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={{ ...searchItem, tags, price: 42 }} />);
    const pill = html.match(/<span title="Glucose outcomes[^"]*" tabindex="0" class="([^"]*)">/)?.[1].split(' ');
    expect(pill).toEqual(expect.arrayContaining([
      'whitespace-nowrap', 'truncate', 'max-w-[200px]', 'focus:whitespace-normal',
      '[@media(hover:none)]:whitespace-normal',
    ]));
    expect(html).toContain(`title="${oversizedTag}"`);
    for (const tag of tags.slice(1, 4)) expect(html).toContain(`title="${tag}"`);
    for (const tag of tags.slice(4)) expect(html).not.toContain(tag);
    expect(html).toMatch(/title="2 more tags"[^>]*>\+2<\/span>/);
  });

  it('splits stored tags into distinct pills before counting overflow', () => {
    const tags = [
      'GLP-1\nsemaglutide\nDiabetes Mellitus, Type 2 virtual cohort',
      ' glp-1 ; DIABETES   MELLITUS ; ; Follow-up ',
    ];
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={{ ...searchItem, tags, price: 42 }} />);
    const pillTitles = [...html.matchAll(/<span title="([^"]*)" tabindex="0" class="[^"]*\btruncate\b/g)]
      .map(([, title]) => title);

    expect(pillTitles).toEqual(['GLP-1', 'semaglutide', 'Diabetes Mellitus', 'Type 2 virtual cohort']);
    expect(html).toMatch(/title="1 more tags"[^>]*>\+1<\/span>/);
  });

  it('links to the dataset with touch handling and a hover-only lift', async () => {
    const listing: ListingListItem = await Response.json({ ...browseItem, category: 'consumer-retail' }).json();
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);

    const link = html.match(/^<a\b[^>]*>/)?.[0];
    expect(link).toContain(`href="/listings/${listing.slug}"`);
    const linkClasses = link?.match(/\bclass="([^"]*)"/)?.[1].split(' ');
    expect(linkClasses).toContain('touch-manipulation');
    expect(linkClasses).toContain('[@media(hover:hover)]:hover:-translate-y-0.5');
    expect(linkClasses).not.toContain('hover:-translate-y-0.5');
  });

  it.each([
    {
      kind: 'long prose in Browse Marketplace',
      title: 'Regional transport and infrastructure observations with monthly coverage from 2010 through 2025',
      listing: browseItem, purchasable: true, label: '$1,234,567.89',
    },
    {
      kind: 'an unbroken identifier in Find Data',
      title: `DATASET_${'0123456789ABCDEF'.repeat(8)}`,
      listing: searchItem, purchasable: true, label: '$1,234,567.89',
    },
    {
      kind: 'CJK text in Find Data',
      title: '日本全国の地域別交通量と公共交通機関の利用状況に関する月次統計資料',
      listing: searchItem, purchasable: false, label: 'Unavailable for purchase',
    },
  ])('renders the full title and purchase information for $kind', async ({ title, listing, purchasable, label }) => {
    const wireListing: ListingListItem | SearchResultItem = await Response.json({
      ...listing, title, price: 1234567.89, purchasable,
    }).json();
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={wireListing} />);

    const header = html.match(/<div class="([^"]*)"><h3 class="([^"]*)">([^<]*)<\/h3><div class="([^"]*)"><span class="[^"]*">([^<]*)<\/span><\/div><\/div>/);
    expect(header?.[1].split(' ')).toContain('flex-wrap');
    expect(header?.[2].split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-[1_1_6rem]', 'wrap-anywhere']));
    expect(header?.[2]).not.toMatch(/line-clamp|truncate|whitespace-nowrap|break-all/);
    expect(header?.[3]).toBe(title);
    expect(header?.[4].split(' ')).toEqual(expect.arrayContaining(['max-w-full', 'shrink-0', 'wrap-anywhere', 'text-right']));
    expect(header?.[5]).toBe(label);
    expect(html).toMatch(/<p class="[^"]*\bline-clamp-3\b/);
  });

  it('keeps the title fallback inside the listing link', async () => {
    const listing: ListingListItem = await Response.json({ ...browseItem, title: '' }).json();
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);

    expect(html).toMatch(/^<a\b[^>]*>.*<h3\b[^>]*>Untitled dataset<\/h3>.*<\/a>$/s);
  });

  it('shows views without treating seller-wide counts as listing activity', async () => {
    const listing: ListingListItem = await Response.json({
      ...browseItem, view_count: 7,
      publisher: { kind: 'marketplace', completed_order_count: 0, seller_rating_count: 0 },
    }).json();
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);
    expect(html).toContain('7 views');
    expect(html).not.toContain('Listing ratings and sales counts aren&#x27;t shown here.');
    expect(html).not.toContain('No ratings or sales yet');
  });

  describe.each([
    { endpoint: 'public browse', item: browseItem },
    { endpoint: 'public browse with extra Markdown', item: { ...browseItem, description: markdownDescription } },
    { endpoint: 'web search', item: searchItem },
  ])('$endpoint', ({ item }) => {
    it('shows the purchase state in place of a price when checkout is unavailable', async () => {
      const listing = await Response.json({ ...item, price: 0, purchasable: false }).json();
      const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);
      expect(html).toContain('Unavailable for purchase');
      expect(html).not.toContain('$0.00');
    });

    it.each(listingSummaryCases())('renders the expected excerpt for $state', async ({ summary }) => {
      const listing: ListingListItem | SearchResultItem = await Response.json({ ...item, summary }).json();
      const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);
      expect(html).toContain('data-prefetch="false"');
      const expected = summary === undefined ? conflictingShortDescription : summary;
      if (expected) expect(html).toContain(`>${expected}</p>`);
      else expect(html).not.toContain('line-clamp-3');
      if (summary !== undefined) expect(html).not.toContain(conflictingShortDescription);
      expect(html).not.toContain('**Approved coverage**');
    });
  });

  it('keeps the search description fallback for an old backend with empty short copy', async () => {
    const listing = await Response.json({ ...searchItem, short_description: '' }).json();
    expect(renderToStaticMarkup(<MarketplaceListingCard listing={listing} />)).toContain('**Approved coverage**');
  });

  it('does not render a truth-status badge', () => {
    const listing: SearchResultItem = {
      id: 'listing-1',
      slug: 'legacy-dataset',
      title: 'Legacy dataset',
      description: 'A legacy search result.',
      short_description: 'A legacy search result.',
      category: 'technology-web',
      price: 12,
      privacy_score: 8,
      compliance_status: null,
      data_format: 'csv',
      source_row_count: 10,
      tags: [],
    };

    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);

    expect(html).toContain('Legacy dataset');
    expect(html).toContain('Technology &amp; web');
    expect(html).not.toContain('technology-web');
    expect(html).not.toMatch(/\bverified\b/i);
  });
});

const sampleCard = {
  id: 'generated', slug: 'generated-example', title: 'Clinical Trial Outcomes — Anonymized (2024)',
  description: 'RETAINED_UNSUPPORTED HIPAA GDPR service', short_description: 'RETAINED_UNSUPPORTED translated claims',
  price: 2500, category: 'RETAINED_UNSUPPORTED category', tags: ['RETAINED_UNSUPPORTED tag'],
  privacy_score: 9.8, compliance_status: 'RETAINED_UNSUPPORTED', data_format: 'RETAINED_UNSUPPORTED', source_row_count: 8400,
  generated_sample: {label: 'SAMPLE', display_only: true} as const,
  purchasable: false, purchase_hold_reason: 'generated_sample_display_only',
};
describe('public sample browse and search cards', () => {
  it.each(['file_download', 'model_access', 'pipeline_invocation'])('suppresses all retained card claims for %s', fulfillment_type => {
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={{...sampleCard, fulfillment_type} as SearchResultItem} />);
    expect(html).toContain('SAMPLE — Clinical Trial Outcomes');
    expect(html).toContain('generated marketplace example');
    expect(html).toContain('Not for sale');
    expect(html).toContain('href="/listings/generated-example"');
    expect(html).toContain('data-prefetch="false"');
    expect(html).toMatch(/^<a\b[^>]*class="[^"]*\btouch-manipulation\b/);
    expect(html).not.toMatch(/RETAINED_UNSUPPORTED|2500|8400|Privacy:|\bFree\b|Offer|Download|Buy/);
  });
  it.each([null, false, {}, {version: 2, mode: 'display_only'}])('closes malformed marker %j instead of rendering an ordinary price', generated_sample => {
    const listing = {...sampleCard, generated_sample} as unknown as SearchResultItem;
    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);
    expect(html).toContain('Unavailable —');
    expect(html).not.toMatch(/RETAINED_UNSUPPORTED|2500|Privacy:|\bFree\b/);
  });
  it('closes hold-only legacy records and preserves unmarked zero and paid peers', () => {
    const held = {...sampleCard}; delete (held as Partial<typeof held>).generated_sample;
    expect(renderToStaticMarkup(<MarketplaceListingCard listing={held} />)).toContain('Unavailable —');
    for (const [price, formatted] of [[0, '$0.00'], [12, '$12.00'], [5000, '$5,000.00']] as const) {
      const ordinary = {...held, price, purchasable: true, purchase_hold_reason: null, short_description: 'Ordinary retained description', category: 'Business'};
      const html = renderToStaticMarkup(<MarketplaceListingCard listing={ordinary} />);
      expect(html).toContain('Ordinary retained description');
      expect(html).toContain(formatted);
      expect(html).not.toContain('Not for sale');
    }
  });
});

it('attributes actual backend current correction metadata and contains partial provenance locally',async()=>{
 const {default:wire}=await import('@/tests/fixtures/s1922-backend-wire.json');
 const c=wire.public[2].corrected;
 const listing={id:c.listing_id,slug:'synthetic',title:'Synthetic',short_description:'Original seller prose',price:1,category:'Business',tags:[],privacy_score:null,
 license_display:{...wire.public[2].license_display,future_metadata:true}};
 const html=renderToStaticMarkup(<MarketplaceListingCard listing={listing as never}/>);
 expect(html.split(CORRECTION_NOTICE_BUYER)).toHaveLength(2);
 expect(html).toContain('ai.market Standard Data Licence v1.1');
 expect(html).toContain('Original seller prose');
 const results=renderToStaticMarkup(<><MarketplaceListingCard listing={{...listing,license_display:{...listing.license_display,license_label:'UNVERIFIED',correction_digest:'bad'}} as never}/><MarketplaceListingCard listing={listing as never}/></>);
 expect(results).not.toContain('UNVERIFIED');
 expect(results.match(/href="\/listings\/synthetic"/g)).toHaveLength(2);
 expect(results.split(CORRECTION_NOTICE_BUYER)).toHaveLength(2);
 const misplaced=renderToStaticMarkup(<MarketplaceListingCard listing={{...listing,license_display:{...listing.license_display,listing_id:c.listing_id}} as never}/>);
 expect(misplaced).not.toContain(CORRECTION_NOTICE_BUYER);
});
