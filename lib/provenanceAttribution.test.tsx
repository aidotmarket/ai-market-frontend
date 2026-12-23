import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarketplaceListingCard } from '@/components/search/MarketplaceListingCard';
import { buildListingSummary } from '@/lib/listingSummary';
import { ANONYMOUS_PUBLISHER_NAME, resolveListingProvenance } from '@/lib/provenanceAttribution';
import { browseResponse } from '@/tests/listingSummaryFixture';
import type { ListingListItem } from '@/types';

vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));

const alphaFoldReference = {
  url: 'https://github.com/google-deepmind/alphafold/blob/main/afdb/README.md',
  label: 'Read complete-species AlphaFold v4 access instructions',
  publisher: 'Google DeepMind and EMBL-EBI (AlphaFold DB)',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  metadata_url: 'https://alphafold.ebi.ac.uk/download',
  access_kind: 'instructions' as const,
};

const { pricing: _pricing, ...browseFields } = browseResponse.items[0];
const cardBase: ListingListItem = {
  ...browseFields,
  pricing_type: 'one_time',
  access_window_days: 30,
  listing_type: 'raw',
  fulfillment_type: 'file_download',
  model_provider: null,
  trust_level: 'L1',
  created_at: '2026-06-06T00:00:00Z',
};

describe('K3 provenance attribution & Max Decision D7 (no Quality Score)', () => {
  it('resolves verified upstream public-source attribution without falling back to ai.market Seller', () => {
    const provenance = resolveListingProvenance({
      fulfillment_type: 'reference',
      price: 0,
      publisher: {
        kind: 'marketplace',
        schema_version: 'seller-presentation-v1',
        display_name: ANONYMOUS_PUBLISHER_NAME,
        name_source: 'anonymous',
      },
    }, alphaFoldReference);
    expect(provenance).toEqual({
      kind: 'public_source',
      publisherName: 'Google DeepMind and EMBL-EBI (AlphaFold DB)',
      badgeLabel: 'Indexed public source',
    });
  });

  it('preserves named commercial publishers and omits anonymous ai.market Seller fallback', () => {
    expect(
      resolveListingProvenance({
        publisher: {
          kind: 'marketplace',
          schema_version: 'seller-presentation-v1',
          display_name: 'TrueTrace',
          name_source: 'seller_supplied',
        },
      }),
    ).toEqual({
      kind: 'commercial_publisher',
      publisherName: 'TrueTrace',
      badgeLabel: null,
    });

    expect(
      resolveListingProvenance({
        publisher: {
          kind: 'marketplace',
          schema_version: 'seller-presentation-v1',
          display_name: ANONYMOUS_PUBLISHER_NAME,
          name_source: 'anonymous',
        },
      }),
    ).toBeNull();
  });

  it('checks reference metadata in compact search results without a fulfillment type', () => {
    const result = {
      public_reference: alphaFoldReference,
      price: 0,
      purchasable: false,
      purchase_hold_reason: 'public_source_reference',
    };
    expect(resolveListingProvenance(result)?.publisherName).toBe(alphaFoldReference.publisher);
    expect(resolveListingProvenance({ ...result, fulfillment_type: 'file_download' })).toBeNull();
    expect(resolveListingProvenance({ ...result, public_reference: { ...alphaFoldReference, url: 'http://example.test' } })).toBeNull();
  });

  it('rejects source attribution from a reference publisher on a commercial listing', () => {
    const publisher = {
      kind: 'reference',
      schema_version: 'seller-presentation-v1',
      display_name: 'Agency',
    } as const;
    const listing = { ...cardBase, publisher, price: 10, purchasable: true };

    expect(resolveListingProvenance({ publisher })).toBeNull();
    expect(resolveListingProvenance(listing)).toBeNull();
    expect(resolveListingProvenance(listing, alphaFoldReference)).toBeNull();
    expect(resolveListingProvenance({ ...listing, fulfillment_type: 'reference' }, alphaFoldReference)).toBeNull();
    expect(renderToStaticMarkup(<MarketplaceListingCard listing={listing} />)).not.toContain('Indexed public source');
  });

  it.each(['ai.market\u200bSeller', 'ai.mar\u200dket Seller', '\u2060ai.market Seller\ufeff'])(
    'omits generic seller labels containing invisible characters (%j)',
    (display_name) => {
      expect(resolveListingProvenance({ publisher: { display_name } })).toBeNull();
    },
  );

  it('never emits provenance for display-only generated samples', () => {
    expect(
      resolveListingProvenance({
        generated_sample: { label: 'SAMPLE', display_only: true },
        purchase_hold_reason: 'generated_sample_display_only',
        publisher: { kind: 'generated_sample', schema_version: 'seller-presentation-v1', display_name: 'Fake Publisher' },
      }),
    ).toBeNull();
  });

  it('renders Indexed public source and upstream publisher on MarketplaceListingCard with view_count intact and zero Quality Score UI (D7)', () => {
    const listing: ListingListItem & { quality_score?: number; searchability_score?: number } = {
      ...cardBase,
      slug: 'alphafold-human',
      title: 'AlphaFold Predicted Protein Structures: Human Proteome (Tax ID 9606)',
      price: 0,
      fulfillment_type: 'reference',
      purchasable: false,
      purchase_hold_reason: 'public_source_reference',
      public_reference: alphaFoldReference,
      publisher: {
        kind: 'reference',
        schema_version: 'seller-presentation-v1',
        display_name: 'Google DeepMind and EMBL-EBI (AlphaFold DB)',
      },
      view_count: 1789,
      quality_score: 0,
      searchability_score: 0,
    };

    const html = renderToStaticMarkup(<MarketplaceListingCard listing={listing} />);
    expect(html).toContain('Indexed public source');
    expect(html).toContain('Google DeepMind and EMBL-EBI (AlphaFold DB)');
    expect(html).toContain('1789 views');
    expect(html).not.toContain('ai.market Seller');
    expect(html.toLowerCase()).not.toContain('quality score');
    expect(html).not.toContain('0/100');
    expect(html.toLowerCase()).not.toContain('not yet rated');
  });

  it('renders commercial publisher name on MarketplaceListingCard without ai.market Seller fallback for anonymous rows', () => {
    const namedHtml = renderToStaticMarkup(
      <MarketplaceListingCard
        listing={{
          ...cardBase,
          publisher: {
            kind: 'marketplace',
            schema_version: 'seller-presentation-v1',
            display_name: 'VERIDYNE',
            name_source: 'seller_supplied',
          },
          view_count: 884,
        }}
      />,
    );
    expect(namedHtml).toContain('Publisher: ');
    expect(namedHtml).toContain('VERIDYNE');
    expect(namedHtml).toContain('884 views');
    expect(namedHtml.toLowerCase()).not.toContain('quality score');
    expect(namedHtml).not.toContain('0/100');

    const anonHtml = renderToStaticMarkup(
      <MarketplaceListingCard
        listing={{
          ...cardBase,
          publisher: {
            kind: 'marketplace',
            schema_version: 'seller-presentation-v1',
            display_name: 'Private Seller Name',
            name_source: 'anonymous',
          },
          view_count: 100,
        }}
      />,
    );
    expect(anonHtml).not.toContain('ai.market Seller');
    expect(anonHtml).not.toContain('Private Seller Name');
    expect(anonHtml).toContain('100 views');
  });

  it('skips anonymous names in summaries', () => {
    expect(
      buildListingSummary({
        title: 'Synthetic Retail Sales',
        publisher: {
          kind: 'marketplace',
          schema_version: 'seller-presentation-v1',
          display_name: 'Private Seller Name',
          name_source: 'anonymous',
        },
        pricing: { price: 249, pricing_type: 'one_time' },
      }),
    ).toBe('“Synthetic Retail Sales” is a dataset. The listing specifies a price of $249.00.');
  });
});
