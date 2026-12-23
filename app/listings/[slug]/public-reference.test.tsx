// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { within } from '@testing-library/react';
import { headers } from 'next/headers';
import type { ListingDetail, PublicSourceReference } from '@/types';
import { renderListingMetadataHead } from '@/tests/listingMetadataHead';
import { listingSummaryCases } from '@/tests/listingSummaryFixture';
import { listingMetaDescription } from '@/lib/listingSeo';
import PublicSourceReferencePage from './PublicSourceReferencePage';

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/font/local', () => ({ default: () => ({ className: 'font' }) }));

const api = vi.hoisted(() => ({
  fetchPublicListingDocuments: vi.fn(async () => []),
  fetchPublicListing: vi.fn(), fetchListingVersions: vi.fn(),
  fetchListingAccessWindowDays: vi.fn(), resolveListingUUID: vi.fn(),
}));
const forbidden = vi.hoisted(() => vi.fn(() => <div data-forbidden-purchase-or-inference />));
vi.mock('@/lib/api', () => api);
vi.mock('next/navigation', () => ({useRouter:()=>({refresh:vi.fn()}), notFound: () => { throw new Error('not found'); }, redirect: vi.fn() }));
vi.mock('@/components/BuyButton', () => ({ default: forbidden }));
vi.mock('@/components/ListingPurchasePanel', () => ({ default: forbidden }));
vi.mock('@/components/ListingPurchaseAdvisory', () => ({ default: forbidden }));
vi.mock('@/components/ListingLicenseDisclosure', () => ({ default: forbidden }));
vi.mock('@/components/InquiryWidget', () => ({ default: forbidden }));
vi.mock('@/components/listings/BuyerAtAGlance', () => ({ default: forbidden, BuyerSamplePreview: forbidden }));
vi.mock('@/components/listings/ScanFindingsBadge', () => ({ default: forbidden }));
vi.mock('@/components/ApprovedListingPreview', () => ({ default: forbidden }));
vi.mock('./SampleFiles', () => ({ default: forbidden }));
const { default: Page, generateMetadata } = await import('./page');

const reference = {
  url: 'https://sdi.eea.europa.eu/data/9eee3fc9-3060-4e3f-bc8d-e22e7c3f6bda',
  label: 'Get free data from the EEA',
  publisher: 'European Environment Agency (EEA)',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  metadata_url: 'https://sdi.eea.europa.eu/catalogue/srv/api/records/9eee3fc9-3060-4e3f-bc8d-e22e7c3f6bda?language=all',
};
// Design-shaped API fixture only: not a saved row, source availability check,
// executed backend serialization result, or browser proof.
const instructionsReference = {
  url: 'https://github.com/google-deepmind/alphafold/blob/main/afdb/README.md',
  label: 'Read complete-species AlphaFold v4 access instructions',
  publisher: 'Google DeepMind and EMBL-EBI (AlphaFold DB)',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  metadata_url: 'https://alphafold.ebi.ac.uk/download',
  access_kind: 'instructions' as const,
};
function fixture(overrides: Record<string, unknown> = {}): ListingDetail {
  return {
    id: 'arbitrary-listing', slug: 'arbitrary-slug', title: 'EU Emissions Trading System: emissions and allowances (2005–2025)',
    description: `Official **aggregate** data. [Source record](${reference.metadata_url})`,
    short_description: 'Old facility marketing', publisher: { display_name: 'Old seller', trust_level: 'L1' },
    pricing: { price: 0, pricing_type: 'one_time', subscription_price_monthly: null },
    fulfillment_type: 'reference', purchasable: false, purchase_hold_reason: 'public_source_reference',
    public_reference: reference, license: 'Old seller terms', license_status: 'pending_seller_terms',
    tags: ['old inferred claim'], category: 'Business', row_count: 8400,
    secondary_categories: null, task_category: null, domain_tags: null,
    data_format: 'csv', update_frequency: null, coverage: null,
    privacy_scan_status: 'scanned', searchability_score: 80, is_accessible_for_free: true,
    created_at: '2026-09-25T00:00:00Z', updated_at: null, scan_findings: null,
    schema_summary: { columns: ['facility_coordinates'], column_count: 1, sample_types: null },
    privacy_score: 9, trust_level: 'L1', view_count: 42, inquiry_count: 99,
    published_at: '2026-09-25T00:00:00Z', noindex: false,
    jsonld: { '@type': 'Dataset', name: 'Old facility claims', offers: { price: 450 } },
    ...overrides,
  };
}
async function render(listing = fixture()) {
  api.fetchPublicListing.mockResolvedValue(listing);
  const element = await Page({ params: Promise.resolve({ slug: listing.slug }), searchParams: Promise.resolve({ version: 'old-version' }) });
  document.body.innerHTML = renderToStaticMarkup(element);
  return within(document.body);
}
beforeEach(() => {
  vi.clearAllMocks();
  api.fetchListingVersions.mockResolvedValue([{ id: 'old-version' }]);
  api.fetchListingAccessWindowDays.mockResolvedValue(30);
  document.body.innerHTML = '';
});
describe('public-source reference route', () => {
  it.each([
    ['https://ai.market/search?q=emissions&data_type=csv', '/search?q=emissions&data_type=csv'],
    ['https://ai.market.example/search?q=emissions&data_type=csv', '/listings'],
  ])('sets the Listings breadcrumb from referrer %s to %s', async (referrer, href) => {
    vi.mocked(headers).mockResolvedValueOnce(new Headers({ referer: referrer }));
    const page = await render();
    expect(page.getByRole('link', { name: 'Listings' }).getAttribute('href')).toBe(href);
  });

  it('keeps external attribution alone even with a seller presentation in the payload', async () => {
    const page = await render(fixture({ publisher: {
      schema_version: 'seller-presentation-v1', kind: 'marketplace', display_name: 'Synthetic seller business',
      stripe_connected: true, completed_order_count: 12, seller_rating_count: 9, seller_rating_average: 4.7,
    } }));
    expect(page.getByText(reference.publisher)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Synthetic seller business|Stripe connected|completed purchases|ratings|ai.market Seller/);
  });
  it.each<[string, PublicSourceReference]>([
    ['absent', reference],
    ['explicit download', { ...reference, access_kind: 'download' as const }],
  ])('retains existing download copy for %s access_kind', async (_name, public_reference) => {
    const before = { ...public_reference };
    const page = await render(fixture({ public_reference }));
    expect(page.getByText('ai.market indexes this public source. Access files directly from the publisher; no purchase or checkout is required.')).toBeTruthy();
    expect(page.getByRole('link', { name: reference.label }).getAttribute('href')).toBe(reference.url);
    expect(public_reference).toEqual(before);
    expect(Object.keys(reference)).toEqual(['url', 'label', 'publisher', 'license_url', 'metadata_url']);
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
    expect(api.fetchListingAccessWindowDays).not.toHaveBeenCalled();
  });

  it('renders AlphaFold instructions with upstream rights and no marketplace delivery promise', async () => {
    const page = await render(fixture({
      public_reference: instructionsReference,
      title: 'AlphaFold predicted protein structures: Maize proteome (taxonomy 4577)',
      description: 'Complete-species AlphaFold v4 GCS access instructions. A normal Google Cloud account is required. CC BY 4.0; Google DeepMind and EMBL-EBI. Source object availability and complete coverage have not been freshly verified.',
    }));
    const cta = page.getByRole('link', { name: instructionsReference.label });
    expect(cta.getAttribute('href')).toBe(instructionsReference.url);
    expect(cta.getAttribute('target')).toBe('_blank');
    expect(cta.getAttribute('rel')).toBe('noopener noreferrer');
    expect(page.getByText(instructionsReference.publisher)).toBeTruthy();
    expect(page.getByText('Free', { exact: true })).toBeTruthy();
    expect(page.getByRole('link', { name: 'License' }).getAttribute('href')).toBe(instructionsReference.license_url);
    expect(page.getByRole('link', { name: 'Source metadata' }).getAttribute('href')).toBe(instructionsReference.metadata_url);
    expect(document.body.textContent).toContain('Follow the publisher’s access instructions');
    expect(document.body.textContent).toContain('ai.market does not host or relay the dataset');
    expect(document.body.textContent).toContain('No purchase or checkout is required');
    for (const promise of ['Access files directly from the publisher', 'Download', 'Query', 'Old seller terms', 'Standard', 'covenant', 'signature']) {
      expect(document.body.textContent).not.toContain(promise);
    }
    expect(document.querySelector('a[href*="checkout"], a[href^="/licenses/"], a[href^="https://ai.market/licenses/"], button')).toBeNull();
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
    expect(api.fetchListingAccessWindowDays).not.toHaveBeenCalled();
    const jsonld = JSON.parse(document.querySelector('script[type="application/ld+json"]')!.textContent!);
    expect(jsonld.license).toBe(instructionsReference.license_url);
    expect(jsonld.publisher.name).toBe(instructionsReference.publisher);
    expect(jsonld.creator).toEqual({ '@type': 'Organization', name: instructionsReference.publisher });
    expect(jsonld.creator).toEqual(jsonld.publisher);
    expect(jsonld.sameAs).toBe(instructionsReference.metadata_url);
    expect(jsonld.isAccessibleForFree).toBe(true);
    expect(jsonld.url).toBe('https://ai.market/listings/arbitrary-slug');
    expect(jsonld.offers).toBeUndefined();
    expect(jsonld.distribution).toBeUndefined();
    expect(JSON.stringify(jsonld)).not.toMatch(/DataDownload|contentUrl|Old facility claims/);
  });

  it.each<[string, unknown]>([
    ['null', null], ['unknown', 'other'], ['empty', ''], ['number', 42],
    ['boolean', false], ['object', {}], ['array', []], ['present undefined', undefined],
  ])('fails closed for %s access_kind without commercial fallback', async (_name, access_kind) => {
    const page = await render(fixture({ public_reference: { ...instructionsReference, access_kind } }));
    expect(page.getByRole('status').textContent).toContain('Public source reference unavailable');
    expect(page.queryByRole('link', { name: instructionsReference.label })).toBeNull();
    expect(page.queryByRole('link', { name: 'License' })).toBeNull();
    expect(page.queryByText('Free', { exact: true })).toBeNull();
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
    expect(api.fetchListingAccessWindowDays).not.toHaveBeenCalled();
  });

  it.each([
    { emitJsonLd: false, noindex: false },
    { emitJsonLd: true, noindex: true },
  ])('honors instructions component JSON-LD controls %j', ({ emitJsonLd, noindex }) => {
    document.body.innerHTML = renderToStaticMarkup(<PublicSourceReferencePage
      listing={fixture({ public_reference: instructionsReference, noindex })} reference={instructionsReference} emitJsonLd={emitJsonLd} breadcrumbHref="/listings"
    />);
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    expect(within(document.body).getByRole('link', { name: instructionsReference.label }).getAttribute('href')).toBe(instructionsReference.url);
  });

  it.each(['url', 'license_url', 'metadata_url'])('rejects unsafe instructions %s', async field => {
    const page = await render(fixture({ public_reference: { ...instructionsReference, [field]: 'https://user:secret@example.org' } }));
    expect(page.getByRole('status').textContent).toContain('Public source reference unavailable');
    expect(page.queryByRole('link', { name: instructionsReference.label })).toBeNull();
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
  });

  it('preserves instructions page noindex and canonical metadata', async () => {
    const listing = fixture({ public_reference: instructionsReference, noindex: true });
    await render(listing);
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: listing.slug }) });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates?.canonical).toBe('https://ai.market/listings/arbitrary-slug');
  });

  it('renders factual source text, attribution and safe external access without purchase or inferred content', async () => {
    const page = await render();
    expect(page.getByText('Indexed public source')).toBeTruthy();
    expect(page.getByText(`Source: ${reference.publisher}`)).toBeTruthy();
    expect(page.getByText('Free', { exact: true })).toBeTruthy();
    expect(page.getByText(reference.publisher)).toBeTruthy();
    const cta = page.getByRole('link', { name: reference.label });
    expect(cta.getAttribute('href')).toBe(reference.url);
    expect(cta.getAttribute('rel')).toContain('noopener');
    expect(page.getByRole('link', { name: 'License' }).getAttribute('href')).toBe(reference.license_url);
    expect(page.getByRole('link', { name: 'Source metadata' }).getAttribute('href')).toBe(reference.metadata_url);
    expect(document.querySelector('strong')).toBeNull();
    expect(document.body.textContent).toContain('Official **aggregate** data.');
    expect(page.queryByRole('link', { name: 'Source record' })).toBeNull();
    expect(document.body.textContent).toContain(`[Source record](${reference.metadata_url})`);
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
    expect(api.fetchListingAccessWindowDays).not.toHaveBeenCalled();
    for (const stale of ['Old seller', 'Trust Metrics', 'Privacy Score', 'Schema Information', '8400', 'facility_coordinates', 'inquiries', 'Non-Custodial', 'Old facility claims']) {
      expect(document.body.textContent).not.toContain(stale);
    }
    expect(document.body.textContent).toContain('42 views');
    const jsonld = JSON.parse(document.querySelector('script[type="application/ld+json"]')!.textContent!);
    expect(jsonld.license).toBe(reference.license_url);
    expect(jsonld.publisher.name).toBe(reference.publisher);
    expect(jsonld.creator).toEqual({ '@type': 'Organization', name: reference.publisher });
    expect(jsonld.creator).toEqual(jsonld.publisher);
    expect(jsonld.offers).toBeUndefined();
    expect(jsonld.sameAs).toBe(reference.metadata_url);
    expect(jsonld.distribution).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ['missing', undefined], ['null', null], ['empty', {}], ['array', []], ['invalid publisher', { ...reference, publisher: '' }], ['invalid label', { ...reference, label: 42 }],
    ...['url', 'license_url', 'metadata_url'].flatMap(field =>
      ['http://example.org', 'javascript:alert(1)', '//example.org', 'https://user:password@example.org', '/checkout', 'https://'].map(url =>
        [field + ':' + url, { ...reference, [field]: url }] as [string, unknown])),
  ])('fails closed for %s reference metadata', async (_name, value) => {
    const page = await render(fixture({ public_reference: value }));
    expect(page.getByRole('status').textContent).toContain('Public source reference unavailable');
    expect(page.queryByRole('link', { name: reference.label })).toBeNull();
    expect(forbidden).not.toHaveBeenCalled();
    expect(api.fetchListingVersions).not.toHaveBeenCalled();
    expect(api.fetchListingAccessWindowDays).not.toHaveBeenCalled();
  });

  it.each([{ fulfillment_type: 'platform_download' }, { pricing: { price: 10 } }, { purchasable: true }, { purchase_hold_reason: null }, { purchase_hold_reason: 'listing_publication_unavailable' }])('fails closed for inconsistent contract %j', async overrides => {
    const page = await render(fixture(overrides));
    expect(page.getByRole('status').textContent).toContain('Public source reference unavailable');
    expect(forbidden).not.toHaveBeenCalled();
  });

  it.each(['seller-listing-review-v2','seller-listing-review-v3','seller-listing-review-v4','unknown-version'])('ignores stale %s seller-approved presentations on a reference', async presentation_version => {
    await render(fixture({ approved_presentation: { presentation_version, rendered_html: 'Old seller approved claims', render_hash: 'stale' } }));
    expect(document.body.textContent).toContain('Indexed public source');
    expect(document.body.textContent).not.toContain('Old seller approved claims');
    expect(forbidden).not.toHaveBeenCalled();
  });

  it('uses metadata labels and publishers for other opted-in sources', async () => {
    const page = await render(fixture({ public_reference: { ...reference, url: 'https://data.example.org/files', label: 'Access public data', publisher: 'Another public agency' } }));
    expect(page.getByRole('link', { name: 'Access public data' }).getAttribute('href')).toBe('https://data.example.org/files');
    expect(page.getByText('Another public agency')).toBeTruthy();
  });

  it.each([reference, instructionsReference])('keeps reference links safe inside source markdown and honors noindex for $label', async public_reference => {
    await render(fixture({ public_reference, noindex: true, description: '[Unsafe](https://user:secret@example.org) <script>alert(1)</script>' }));
    expect(document.querySelector('a[href*="secret"]')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
  });

  it.each<[ListingDetail['fulfillment_type'], number, boolean]>([
    ['reference', 0, true], ['reference', 15, true],
    ['ai_queryable', 0, true], ['ai_queryable', 15, true],
    ['file_download', 0, true], ['file_download', 15, true],
    ['reference', 0, false], ['ai_queryable', 0, false],
  ])('retains the existing path for ordinary %s at price %s with purchasable %s without opt-in', async (fulfillment_type, price, purchasable) => {
    await render(fixture({ fulfillment_type, pricing: { price, pricing_type: 'one_time', subscription_price_monthly: null }, public_reference: undefined, purchase_hold_reason: null, purchasable, license_status: 'bound', approved_presentation: undefined, jsonld: null }));
    expect(forbidden).toHaveBeenCalled();
    expect(api.fetchListingVersions).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain('Indexed public source');
  });

  it.each(listingSummaryCases('Official aggregate data. Source record'))('uses the reference description contract for $state in discovery metadata and JSON-LD', async ({ summary }) => {
    const listing = fixture({ summary });
    await render(await Response.json(listing).json());
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: listing.slug }) });
    const { metadata: root } = await import('../../layout');
    const jsonld = JSON.parse(document.querySelector('script[type="application/ld+json"]')!.textContent!);
    // References only get Markdown cleanup + word-boundary truncation (no purchase padding).
    const expected = summary === undefined ? listingMetaDescription(listing.description, { pad: false }) : summary;

    for (const fields of [metadata, metadata.openGraph, metadata.twitter]) {
      if (expected === null) expect(fields).not.toHaveProperty('description');
      else expect(fields).toHaveProperty('description', expected);
    }
    const headDescription = expected === null ? root.description : expected || null;
    expect(await renderListingMetadataHead(root, metadata, listing.slug)).toEqual(Array(3).fill(headDescription));
    if (summary === null) expect(jsonld).not.toHaveProperty('description');
    else expect(jsonld).toHaveProperty('description', summary ?? listing.description);
    expect(JSON.stringify(jsonld)).not.toContain('Old facility marketing');
    expect(jsonld).not.toHaveProperty('offers');
    expect(metadata.alternates?.canonical).toBe('https://ai.market/listings/arbitrary-slug');
  });

  it('keeps a malformed reference marker on the reference path with a failed summary', async () => {
    const listing = fixture({ public_reference: null, summary: null });
    const page = await render(await Response.json(listing).json());
    expect(page.getByRole('status').textContent).toContain('Public source reference unavailable');
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: listing.slug }) });
    expect(metadata).not.toHaveProperty('description');
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
  });
});

it('renders valid backend HTML on the source-reference page', async () => {
  await render(fixture({description:'Unused **Markdown**', description_html:'<p>Backend <em>reference</em></p>'}));
  expect(document.querySelector('[dir="auto"]')?.innerHTML).toBe('<p>Backend <em>reference</em></p>');
});

it.each([undefined, null, '<img src="x" onerror="alert(1)">'])('falls back to escaped pre-wrap source-reference text for %s', async description_html => {
  const description='🫨*! sales@acme*.io\n<script>literal</script> **literal**';
  await render(fixture({description, description_html}));
  const element=document.querySelector('[dir="auto"]');
  expect(element?.textContent).toBe(description);
  expect(element?.classList.contains('whitespace-pre-wrap')).toBe(true);
  expect(element?.querySelector('script, strong, img')).toBeNull();
});
