// @vitest-environment jsdom
import { AsyncLocalStorage } from 'node:async_hooks';
import {CORRECTION_NOTICE, CORRECTION_NOTICE_BUYER} from '@/lib/publicPresentation';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { ListingDetail, ListingVersion } from '@/types';
import type {ListingDocument} from '@/types/listingDocuments';
import {summary, field} from '@/tests/summaryFixture';
import {makePreview} from '@/tests/previewFixture';
import {documentFixture} from '@/tests/listingDocumentsFixture';
import { renderListingMetadataHead } from '@/tests/listingMetadataHead';
import { conflictingShortDescription, listingSummaryCases, markdownDescription, projectedSummary } from '@/tests/listingSummaryFixture';
import type { ListingWithSamples } from './SampleFiles';
import composed from '@/tests/fixtures/s1922-composed-detail.json';
import {verifyCurrentListing} from '@/lib/publicPresentation';
import { ListingUnavailable } from '@/lib/listing-http-status';
import { headers } from 'next/headers';
import { NextRequest, type NextFetchEvent } from 'next/server';
import {middleware} from '@/middleware';
import {LISTING_DATA_HEADER, LISTING_HASH_COUNT_HEADER} from '@/lib/listing-http-status';
import { listingMetaDescription } from '@/lib/listingSeo';
import { LISTING_DETAILS_ID } from '@/lib/listing-details-anchor';
import { fullCard, unknownField } from '@/tests/provenanceFixture';

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/font/local', () => ({ default: () => ({ className: 'font' }) }));

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const permanentRedirect = vi.fn(() => {
  throw new Error('NEXT_PERMANENT_REDIRECT');
});
const redirect = vi.fn();
const refresh = vi.fn();
const router = { refresh };

const fetchPublicListing = vi.fn();
const fetchBuyerSummary = vi.fn();
const readPreviewManifest = vi.fn();
const fetchPreviewKeys = vi.fn();
const fetchPublicListingDocuments = vi.fn<(listingId: string) => Promise<ListingDocument[]>>().mockResolvedValue([]);
const fetchListingVersions = vi.fn();
const fetchListingAccessWindowDays = vi.fn();
const resolveListingUUID = vi.fn();
const renderRequestCache = new AsyncLocalStorage<Map<() => unknown, unknown>>();
const buyButtonProps = vi.hoisted(() => vi.fn());
const usdcRequestProps = vi.hoisted(() => vi.fn());
const enterpriseRequestProps = vi.hoisted(() => vi.fn());
const inquiry = vi.hoisted(() => ({showLink: false, showEmptyStateLinks: false}));
const composition = vi.hoisted(() => ({
  enabled: false,
  atAGlanceProps: vi.fn(),
  sampleProps: vi.fn(),
}));

vi.mock('@/components/listings/BuyerAtAGlance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/listings/BuyerAtAGlance')>();
  return {
    ...actual,
    default: (props: React.ComponentProps<typeof actual.default>) => {
      // Existing behavioral tests and snapshots still render the actual component.
      if (!composition.enabled) return <actual.default {...props} />;
      composition.atAGlanceProps(props);
      return <div data-buyer-at-a-glance />;
    },
    BuyerSamplePreview: (props: React.ComponentProps<typeof actual.BuyerSamplePreview>) => {
      if (!composition.enabled) return <actual.BuyerSamplePreview {...props} />;
      composition.sampleProps(props);
      return <div data-standalone-buyer-sample />;
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  notFound,
  permanentRedirect,
  redirect,
}));

vi.mock('@/lib/api', () => ({
  fetchPublicListing,
  fetchBuyerSummary,
  readPreviewManifest,
  fetchPreviewManifest: vi.fn(),
  fetchPreviewKeys,
  fetchPublicListingDocuments,
  fetchListingVersions,
  fetchListingAccessWindowDays,
  resolveListingUUID,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  // Use the server cache with a request dispatcher while keeping client React for jsdom.
  const serverReact = require('next/dist/compiled/react/cjs/react.react-server.production.js');
  serverReact.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE.A = {
    getCacheForType(createCache: () => unknown) {
      const request = renderRequestCache.getStore();
      if (!request) return createCache();
      if (!request.has(createCache)) request.set(createCache, createCache());
      return request.get(createCache);
    },
  };
  return { ...actual, cache: serverReact.cache };
});

vi.mock('@/components/BuyButton', () => ({
  default: (props: Record<string, unknown>) => {
    buyButtonProps(props);
    return <>{props.licenseDetails&&<section aria-label="Licence terms">Purchase licence cards</section>}<button type="button">Buy</button></>;
  },
}));

vi.mock('@/components/InquiryWidget', async () => {
  // The real links the ended or unavailable Q&A state offers when there is no text to copy.
  const {ListingDetailsLink, PublicListingLinks} = await import('@/components/ListingSellerQuestion');
  const {useBuyerListingDisplay, useEvaluationQuestion} = await import('@/components/listings/BuyerListingDisplay');
  function QuestionEditor() {
    const field = React.useRef<HTMLTextAreaElement>(null);
    useEvaluationQuestion(field, () => {});
    return useBuyerListingDisplay()?.evaluation ? <textarea ref={field} /> : null;
  }
  const {anonymousAllAIResources} = await import('@/lib/i18n/anonymous-allai');
  return {
    default: ({sampleHref, schemaHref, documentationHref}: {sampleHref?: string; schemaHref?: '#listing-schema' | '#listing-key-fields';
      documentationHref?: '#technical-documentation' | '#listing-documentation'}) => <div><h3>Ask a Question</h3><QuestionEditor />
      {inquiry.showLink && sampleHref && <a href={sampleHref}>View sample</a>}
      {inquiry.showEmptyStateLinks && <div data-qa-empty-state-links="">
        <ListingDetailsLink copy={anonymousAllAIResources('en').listingRecovery} />
        <PublicListingLinks copy={anonymousAllAIResources('en').listingRecovery} {...{schemaHref, documentationHref}}
          sampleHref={sampleHref as '#listing-sample-files' | '#listing-sample-preview' | undefined} />
      </div>}
    </div>,
  };
});

vi.mock('@/components/UsdcLargePurchaseRequest', () => ({
  default: (props: Record<string, unknown>) => {
    usdcRequestProps(props);
    return null;
  },
}));

vi.mock('@/components/EnterpriseSettlementRequest', () => ({
  default: (props: Record<string, unknown>) => {
    enterpriseRequestProps(props);
    return <button type="button">Request Enterprise Wire / Escrow.com</button>;
  },
}));

const { default: ListingDetailPage } = await import('./page');
const {generateMetadata} = await import('./page');
const documentationGuidance = 'Want to check field names or whether a data dictionary is included? Use Ask a Question before you buy.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('corrected backend 1ad9300 real composed detail wire',()=>{
  afterEach(()=>{vi.unstubAllGlobals();fetchPublicListing.mockReset();fetchListingVersions.mockReset();fetchPublicListingDocuments.mockReset().mockResolvedValue([]);});
  it.each(composed.detail.flatMap(wire => [wire, {
    ...wire,
    license_display: {...wire.license_display, future_metadata: true},
    approved_presentation: {...wire.approved_presentation, approved_display_html: '<h2>Approved coverage</h2><ul><li>Region</li></ul>', presentation_display_version: 'approved-display-v1'},
  }]))('accepts actual builder/serializer $slug through public fetch, page and metadata, preserving documents',async wire=>{
    const before=JSON.stringify(wire);
    const actual=await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    fetchPublicListing.mockImplementation(actual.fetchPublicListing);
    fetchListingVersions.mockResolvedValue([]);
    fetchPublicListingDocuments.mockResolvedValue([documentFixture()]);
    const fetch=vi.fn().mockImplementation(async()=>Response.json({...wire,summary:projectedSummary}));
    vi.stubGlobal('fetch',fetch);
    await expect(verifyCurrentListing(wire)).resolves.toBeUndefined();
    const params=Promise.resolve({slug:wire.slug});
    document.body.innerHTML=renderToStaticMarkup(await ListingDetailPage({params}));
    const docs=within(document.body).getByRole('region',{name:'Documentation'});
    expect(docs.textContent).toContain('Technical guide');
    expect(document.body.querySelector('iframe')).toBeNull();
    if ('approved_display_html' in wire.approved_presentation) {
      expect(docs.previousElementSibling?.querySelector('h2')?.textContent).toBe('Approved coverage');
    }
    expect(document.body.textContent).toContain(CORRECTION_NOTICE_BUYER);
    expect(await generateMetadata({params})).toMatchObject({title:wire.title,description:listingMetaDescription(projectedSummary)});
    for(const [,options] of fetch.mock.calls)expect(options).toEqual({cache:'no-store'});
    expect(JSON.stringify(wire)).toBe(before);
  });
  it.each(['stale','foreign','tampered','missing-adjacent'] as const)('refuses %s composition in strict fetch, page and metadata',async fault=>{
    const wire=structuredClone(composed.detail[2]);
    const bad:Record<string,unknown>=wire;
    if(fault==='stale')bad.publication_id='ffffffff-ffff-ffff-ffff-ffffffffffff';
    if(fault==='foreign')wire.approved_presentation.listing_id='ffffffff-ffff-ffff-ffff-ffffffffffff';
    if(fault==='tampered')wire.approved_presentation.rendered_html+='tampered';
    if(fault==='missing-adjacent')delete bad.license_display;
    const actual=await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    fetchPublicListing.mockImplementation(actual.fetchPublicListing);
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>wire}));
    const params=Promise.resolve({slug:wire.slug});
    await expect(verifyCurrentListing(wire)).rejects.toThrow();
    await expect(ListingDetailPage({params})).rejects.toThrow();
    await expect(generateMetadata({params})).rejects.toThrow();
  });
});

function makeListing(overrides: Partial<ListingWithSamples> = {}): ListingWithSamples {
  return {
    id: 'listing-1',
    slug: 'test-dataset',
    title: 'Test Dataset',
    description: 'Visible dataset description.',
    short_description: 'Visible dataset description.',
    publisher: { display_name: 'Seller Co', trust_level: 'L1' },
    pricing: {
      price: 0,
      pricing_type: 'one_time',
      subscription_price_monthly: null,
    },
    license: 'CC-BY-4.0',
    category: 'Business',
    secondary_categories: null,
    tags: ['test'],
    task_category: null,
    domain_tags: null,
    schema_summary: {
      columns: ['region'],
      column_count: 1,
      sample_types: { region: 'string' },
    },
    row_count: 10,
    data_format: 'csv',
    update_frequency: null,
    coverage: null,
    privacy_score: 9,
    privacy_scan_status: 'scanned',
    searchability_score: 80,
    trust_level: 'L1',
    is_accessible_for_free: true,
    view_count: 1,
    inquiry_count: 0,
    noindex: false,
    purchasable: true,
    purchase_hold_reason: null,
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
    published_at: '2026-06-01T00:00:00Z',
    fulfillment_type: 'ai_queryable',
    scan_findings: null,
    jsonld: {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'Test Dataset',
      description: 'Visible dataset description.',
      url: 'https://ai.market/listings/test-dataset',
    },
    ...overrides,
  };
}

describe('listing description metadata', () => {
  afterEach(() => fetchPublicListing.mockReset());

  it.each(listingSummaryCases())('resolves the page head for $state', async ({ summary }) => {
    const listing = makeListing({ description: markdownDescription, short_description: conflictingShortDescription, summary });
    fetchPublicListing.mockResolvedValue(await Response.json(listing).json());
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: listing.slug }) });
    const { metadata: root } = await import('../../layout');
    const raw = summary === undefined ? conflictingShortDescription : summary;
    // Approved copy is cut to 160 chars; nothing is added (S2179 C2).
    const expected = raw ? listingMetaDescription(raw) : raw;
    if (expected) expect(expected.length).toBeLessThanOrEqual(160);

    for (const fields of [metadata, metadata.openGraph, metadata.twitter]) {
      if (expected === null) expect(fields).not.toHaveProperty('description');
      else expect(fields).toHaveProperty('description', expected);
    }
    const headDescription = expected === null ? root.description : expected || null;
    expect(await renderListingMetadataHead(root, metadata, listing.slug)).toEqual(Array(3).fill(headDescription));
  });

  it('keeps the Markdown fallback for an old backend with empty short copy', async () => {
    const description = `${markdownDescription} ${'More details. '.repeat(20)}`;
    const listing = makeListing({ description, short_description: '' });
    fetchPublicListing.mockResolvedValue(await Response.json(listing).json());
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: listing.slug }) });
    expect(metadata).toHaveProperty('description', listingMetaDescription(description));
    expect(metadata.description).toMatch(/^Coverage Approved coverage and source notes\. More details\./);
    expect((metadata.description as string).length).toBeLessThanOrEqual(160);
    expect(metadata.description).toMatch(/…$/);
  });

  it('caps document title at 65 chars with template and emits canonical URL for legacy slug reads', async () => {
    const canonicalSlug = 'global-maritime-ais-vessel-positions-d0ea196e';
    const legacySlug = 'seller-d0ea196e-1234-4abc-8def-0123456789ab';
    const longTitle = 'Global Maritime AIS Vessel Positions, Port Calls and Voyage Events Dataset 2019-2025';
    const listing = makeListing({
      slug: canonicalSlug,
      title: longTitle,
      short_description: 'Hourly vessel tracks',
      summary: null as unknown as undefined,
    });
    delete (listing as Partial<ListingDetail>).summary;
    fetchPublicListing.mockResolvedValueOnce(await Response.json(listing).json());
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: legacySlug }) });
    const renderedTitle = `${metadata.title} | ai.market`;
    expect(renderedTitle.length).toBeLessThanOrEqual(65);
    expect(String(metadata.title)).toMatch(/…$/);
    expect(metadata.alternates?.canonical).toBe(`https://ai.market/listings/${canonicalSlug}`);
    expect(metadata.description).toBe('Hourly vessel tracks');
    expect(metadata.openGraph).toMatchObject({title: metadata.title, images: [expect.objectContaining({alt: metadata.title})]});
    expect(metadata.twitter).toMatchObject({title: metadata.title});
  });

  describe('hreflang alternates and canonical (J7-03)', () => {
    const plainUrl = 'https://ai.market/listings/test-dataset';
    const languages = {'x-default': plainUrl, es: `${plainUrl}?lang=es`, zh: `${plainUrl}?lang=zh`};
    const metadataFor = async (overrides: Partial<ListingWithSamples>) => {
      fetchPublicListing.mockResolvedValueOnce(await Response.json(makeListing(overrides)).json());
      return generateMetadata({params: Promise.resolve({slug: 'test-dataset'})});
    };

    it.each([
      ['the plain address', null, plainUrl],
      ['a translated read', 'es', `${plainUrl}?lang=es`],
    ])('agrees on canonical, x-default and every alternate for %s, each alternate listing itself', async (_, active, canonical) => {
      const metadata = await metadataFor({available_locales: ['es', 'zh'], active_locale: active});
      expect(metadata.alternates).toEqual({canonical, languages});
      expect(metadata.openGraph?.url).toBe(canonical);
      expect(Object.values(languages)).toContain(canonical);
    });

    it.each([[undefined], [null], [[]]])('gives no hreflang when available_locales is %j', async available_locales => {
      const overrides = available_locales === undefined ? {} : {available_locales};
      const metadata = await metadataFor({...overrides, active_locale: 'es'});
      expect(metadata.alternates).toEqual({canonical: plainUrl});
      expect(metadata.openGraph?.url).toBe(plainUrl);
    });

    it('gives hreflang only for the listing languages and ignores an unlisted active locale', async () => {
      const metadata = await metadataFor({
        available_locales: ['es', 'es', 'zh', 'fr"><x', '', 'x'.repeat(17), 42 as unknown as string],
        active_locale: 'fr',
      });
      expect(metadata.alternates).toEqual({canonical: plainUrl, languages});
    });

    it.each([
      ['an unknown', 'fr'], ['a malformed', 'es"><script>'], ['a repeated', ['es', 'zh']],
    ])('keeps %s ?lang= out of the backend read and the page links', async (_, lang) => {
      const listing = makeListing({available_locales: ['es', 'zh'], active_locale: null});
      const searchParams = Promise.resolve({lang} as {version?: string});
      fetchPublicListing.mockResolvedValue(await Response.json(listing).json());
      fetchListingVersions.mockResolvedValue([]);
      const metadata = await generateMetadata({params: Promise.resolve({slug: listing.slug}), searchParams});
      const html = renderToStaticMarkup(await ListingDetailPage({params: Promise.resolve({slug: listing.slug}), searchParams}));
      expect(metadata.alternates).toEqual({canonical: plainUrl, languages});
      for (const [, ...args] of fetchPublicListing.mock.calls) expect(args).toEqual([null]);
      expect(html).not.toMatch(/[?&;]lang=/);
      fetchListingVersions.mockReset();
    });

    it('carries a listed ?lang= from the middleware read into the page head, per request', async () => {
      vi.stubEnv('API_URL', 'https://backend.example');
      const base = makeListing({available_locales: ['es', 'zh'], active_locale: null});
      const backend = vi.fn(async (url: string) => { // As PR #1513: an unlisted language gets the original.
        const lang = /[?&]lang=(es|zh)$/.exec(url)?.[1];
        return Response.json(lang ? {...base, title: `Test Dataset ${lang}`, active_locale: lang} : base);
      });
      vi.stubGlobal('fetch', backend);
      const params = Promise.resolve({slug: base.slug});
      try {
        for (const [query, title, canonical] of [
          ['?lang=zh', 'Test Dataset zh', `${plainUrl}?lang=zh`],
          ['?lang=es', 'Test Dataset es', `${plainUrl}?lang=es`],
          ['', 'Test Dataset', plainUrl],
          ['?lang=fr', 'Test Dataset', plainUrl],
        ]) {
          const result = await middleware(new NextRequest(`https://ai.market/listings/${base.slug}${query}`),
            {waitUntil: vi.fn()} as unknown as NextFetchEvent);
          expect(result.headers.get('cache-control')).toBe('no-store');
          const snapshot = result.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!;
          vi.mocked(headers).mockResolvedValue(new Headers({[LISTING_DATA_HEADER]: snapshot}));
          expect(await generateMetadata({params})).toMatchObject({title, alternates: {canonical, languages}});
        }
        // One backend read per page load, with or without ?lang=.
        expect(backend.mock.calls.map(([url]) => url.split(base.slug)[1])).toEqual(['?lang=zh', '?lang=es', '', '?lang=fr']);
        expect(fetchPublicListing).not.toHaveBeenCalled();
      } finally {
        vi.mocked(headers).mockResolvedValue(new Headers());
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    });

    it('sends an old address with a listed ?lang= to the canonical slug in one redirect, keeping the language', async () => {
      vi.stubEnv('API_URL', 'https://backend.example');
      const base = makeListing({available_locales: ['es', 'zh'], active_locale: null});
      const oldSlug = 'seller-edcae881-b66a-4d3e-abbe-1fb8984954ee';
      const backend = vi.fn(async (url: string) => { // Any slug the listing ever had reads the same listing.
        const lang = /[?&]lang=(es|zh)$/.exec(url)?.[1];
        return Response.json(lang ? {...base, title: `Test Dataset ${lang}`, active_locale: lang} : base);
      });
      vi.stubGlobal('fetch', backend);
      fetchListingVersions.mockResolvedValue([]);
      permanentRedirect.mockClear();
      const event = {waitUntil: vi.fn()} as unknown as NextFetchEvent;
      try {
        const first = await middleware(new NextRequest(`https://ai.market/listings/${oldSlug}?lang=es`), event);
        expect(first.status).toBe(308);
        const location = first.headers.get('location')!;
        expect(location).toBe(`${plainUrl}?lang=es`);

        const second = await middleware(new NextRequest(location), event);
        expect(second.headers.get('location')).toBeNull();
        const snapshot = second.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!;
        vi.mocked(headers).mockResolvedValue(new Headers({[LISTING_DATA_HEADER]: snapshot}));
        const params = Promise.resolve({slug: base.slug});
        const searchParams = Promise.resolve({lang: 'es'} as {version?: string});
        expect(await generateMetadata({params, searchParams}))
          .toMatchObject({title: 'Test Dataset es', alternates: {canonical: `${plainUrl}?lang=es`, languages}});
        await ListingDetailPage({params, searchParams});
        expect(permanentRedirect).not.toHaveBeenCalled();
        expect(backend.mock.calls.map(([url]) => url.split('/public/listings/')[1]))
          .toEqual([`${oldSlug}?lang=es`, `${base.slug}?lang=es`]);
      } finally {
        vi.mocked(headers).mockResolvedValue(new Headers());
        fetchListingVersions.mockReset();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    });
  });

  it('wires listing.share_card_url into openGraph.images and twitter.images with /og/home.png fallback (J7-02)', async () => {
    const cardUrl = 'https://ai.market/l/abc123/card.png?v=deadbeef';
    const withCard = makeListing({ share_card_url: cardUrl });
    fetchPublicListing.mockResolvedValueOnce(await Response.json(withCard).json());
    const metaWithCard = await generateMetadata({ params: Promise.resolve({ slug: withCard.slug }) });
    expect(metaWithCard.openGraph?.images).toEqual([{ url: cardUrl, width: 1200, height: 630, alt: withCard.title }]);
    expect(metaWithCard.twitter?.images).toEqual([cardUrl]);

    const withoutCard = makeListing({ share_card_url: null });
    fetchPublicListing.mockResolvedValueOnce(await Response.json(withoutCard).json());
    const metaFallback = await generateMetadata({ params: Promise.resolve({ slug: withoutCard.slug }) });
    expect(metaFallback.openGraph?.images).toEqual([{ url: '/og/home.png', width: 1200, height: 630, alt: withoutCard.title }]);
    expect(metaFallback.twitter?.images).toEqual(['/og/home.png']);
  });
});

describe('SSR listing harness User-Agent forwarding', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(headers).mockResolvedValue(new Headers());
    fetchPublicListing.mockReset();
    fetchListingAccessWindowDays.mockReset();
    fetchListingVersions.mockReset();
    fetchPublicListingDocuments.mockReset().mockResolvedValue([]);
  });

  it.each([
    ['harness UA', 'Mozilla/5.0 ai-market-e2e-harness/0.1 private-browser-detail', true],
    ['mixed-case harness UA (backend parity)', 'Mozilla/5.0 AI-MARKET-E2E-HARNESS/0.1', true],
    ['normal UA', 'Mozilla/5.0 ordinary-browser', false],
    ['missing UA', null, false],
    ['partial token', 'ai-market-e2e', false],
    ['similar token', 'ai-market-e2e-harnes/0.1', false],
  ] as const)('forwards only the fixed token for %s across detail, metadata and access-window reads', async (_label, userAgent, harness) => {
    const incoming = new Headers({
      cookie: 'session=private-cookie',
      authorization: 'Bearer private-auth',
      'x-private-header': 'private-value',
      'x-harness': 'ai-market-e2e-harness',
    });
    if (userAgent) incoming.set('user-agent', userAgent);
    vi.mocked(headers).mockResolvedValue(incoming);

    // Exercise the real API helpers through both server-component entry points.
    const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    fetchPublicListing.mockImplementation(actual.fetchPublicListing);
    fetchListingAccessWindowDays.mockImplementation(actual.fetchListingAccessWindowDays);
    fetchListingVersions.mockResolvedValue([{ id: 'version-1' }]);
    const listing = makeListing();
    const backendFetch = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ ...listing, access_window_days: 30 }),
    });
    vi.stubGlobal('fetch', backendFetch);
    const params = Promise.resolve({ slug: listing.slug });

    await renderRequestCache.run(new Map(), async () => {
      const [metadata] = await Promise.all([generateMetadata({ params }), ListingDetailPage({ params })]);
      expect(metadata.title).toBe(listing.title);
    });

    expect(fetchPublicListing).toHaveBeenCalledExactlyOnceWith(listing.slug, userAgent);
    expect(backendFetch).toHaveBeenCalledTimes(2);
    const publicOptions = harness
      ? { cache: 'no-store', headers: { 'User-Agent': 'ai-market-e2e-harness' } }
      : { cache: 'no-store' };
    expect(backendFetch).toHaveBeenNthCalledWith(1, expect.stringContaining(`/public/listings/${listing.slug}`), publicOptions);
    expect(backendFetch).toHaveBeenNthCalledWith(2, expect.stringContaining(`/api/v1/listings/${listing.id}`),
      publicOptions);
    // Exact outgoing header equality also excludes cookies, auth and custom headers.
    for (const [, options] of backendFetch.mock.calls) {
      expect(options.headers).toEqual(harness ? { 'User-Agent': 'ai-market-e2e-harness' } : undefined);
    }
  });

  it('fetches the listing again on a new render request', async () => {
    const listing = makeListing();
    fetchPublicListing.mockResolvedValueOnce(listing).mockResolvedValueOnce({ ...listing, title: 'Updated listing' });
    fetchListingVersions.mockResolvedValue([]);
    const params = Promise.resolve({ slug: listing.slug });

    for (const title of [listing.title, 'Updated listing']) {
      const [metadata, page] = await renderRequestCache.run(new Map(), () =>
        Promise.all([generateMetadata({ params }), ListingDetailPage({ params })]));
      expect(metadata.title).toBe(title);
      expect(renderToStaticMarkup(page)).toContain(title);
    }
    expect(fetchPublicListing).toHaveBeenCalledTimes(2);
  });

  it('handles the shared failed fetch separately for metadata and the page', async () => {
    fetchPublicListing.mockRejectedValue(new ListingUnavailable(410));
    const params = Promise.resolve({ slug: 'test-dataset' });

    await renderRequestCache.run(new Map(), () => Promise.all([
      expect(generateMetadata({ params })).resolves.toEqual({ title: 'Not Found' }),
      expect(ListingDetailPage({ params })).rejects.toThrow('NEXT_NOT_FOUND'),
    ]));
    expect(fetchPublicListing).toHaveBeenCalledExactlyOnceWith('test-dataset', null);
  });

  it.each([
    { versions: [] },
    { versions: [{ id: 'version-1' }] },
  ])('starts the gated access-window read without waiting for documents (versions: $versions)', async ({ versions }) => {
    const listing = makeListing();
    const documents = deferred<ListingDocument[]>();
    const versionRows = deferred<typeof versions>();
    fetchPublicListing.mockResolvedValue(listing);
    fetchPublicListingDocuments.mockReturnValue(documents.promise);
    fetchListingVersions.mockReturnValue(versionRows.promise);
    fetchListingAccessWindowDays.mockResolvedValue(30);

    const page = ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) });
    try {
      await vi.waitFor(() => {
        expect(fetchPublicListingDocuments).toHaveBeenCalledWith(listing.id);
        expect(fetchListingVersions).toHaveBeenCalledWith(listing.id);
      });
      expect(fetchListingAccessWindowDays).not.toHaveBeenCalled();
      versionRows.resolve(versions);
      if (versions.length) {
        await vi.waitFor(() => expect(fetchListingAccessWindowDays).toHaveBeenCalledExactlyOnceWith(listing.id, null));
      }
    } finally {
      versionRows.resolve([]);
      documents.resolve([]);
      await page;
    }
    expect(fetchListingAccessWindowDays).toHaveBeenCalledTimes(versions.length);
  });

  it('uses the same successful full read for the page and metadata without reading the listing again', async () => {
    const listing = makeListing({title: 'Forwarded listing title'});
    vi.mocked(headers).mockResolvedValue(new Headers({
      'x-aim-listing-data': encodeURIComponent(JSON.stringify(listing)),
    }));
    fetchListingVersions.mockResolvedValue([]);
    const params = Promise.resolve({slug: listing.slug});
    expect((await generateMetadata({params})).title).toBe(listing.title);
    expect(renderToStaticMarkup(await ListingDetailPage({params}))).toContain(listing.title);
    expect(fetchPublicListing).not.toHaveBeenCalled();
  });
});

async function renderPage(listing: ListingDetail | null, versions: ListingVersion[] = []): Promise<string> {
  fetchPublicListing.mockResolvedValueOnce(listing);
  fetchListingVersions.mockResolvedValueOnce(versions);
  const element = await ListingDetailPage({
    // Request the canonical URL; legacy-slug redirects have their own tests.
    params: Promise.resolve({ slug: listing?.slug ?? 'test-dataset' }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element);
}

describe('company purchases in the server-rendered price card', () => {
  const pricing = { price: 3000, pricing_type: 'one_time', subscription_price_monthly: null } as const;
  const paid = makeListing({ pricing, is_accessible_for_free: false });

  it('links to support and the acceptance summary at $3,000', async () => {
    const title = '東京 & "Paris"';
    document.body.innerHTML = await renderPage({ ...paid, title });
    const contact = screen.getByRole('link', { name: 'Ask about a company purchase' });
    const card = within(contact.closest('section')!);
    expect(card.getByRole('heading', { name: 'Buying for a company?' })).toBeTruthy();
    expect(contact.getAttribute('href')).toBe(
      'mailto:support@ai.market?subject=Company%20purchase%3A%20%E6%9D%B1%E4%BA%AC%20%26%20%22Paris%22&body=https%3A%2F%2Fai.market%2Flistings%2Ftest-dataset',
    );
    expect(card.getByRole('link', { name: 'How acceptance and disputes work' }).getAttribute('href'))
      .toBe('/legal/acceptance-and-disputes');
    document.body.innerHTML = '';
  });

  it.each([
    ['$2,999.99', { pricing: { ...pricing, price: 2999.99 } }],
    ['free', { pricing: { ...pricing, price: 0 } }],
    ['free access', { is_accessible_for_free: true }],
    ['a free flag', { free: true }],
    ['a hold', { purchase_hold_reason: 'workspace_sales_paused' }],
    ['pending terms', { license_status: 'pending_seller_terms' }],
    ['a generated sample', { generated_sample: { label: 'SAMPLE', display_only: true } }],
    ['a reference', { fulfillment_type: 'reference' }],
    ['a public reference', { purchase_hold_reason: 'public_source_reference' }],
    ['a non-purchasable listing', { purchasable: false }],
    ['an unavailable listing', { availability: 'unavailable' }],
    ['buyer approval', { buyer_approval_required: true }],
    ['an unverified licence', { license: { code: 'standard' } }],
    ['another currency', { pricing: { ...pricing, currency: 'EUR' } }],
    ['a subscription', { pricing: { ...pricing, pricing_type: 'subscription' } }],
    ['mixed pricing', { pricing: { ...pricing, pricing_type: 'both' } }],
  ])('omits the block for %s', async (_, overrides) => {
    const html = await renderPage({ ...paid, ...overrides } as ListingWithSamples);
    expect(html).not.toContain('Buying for a company?');
    expect(html).not.toContain('mailto:support@ai.market');
    expect(html).not.toContain('/legal/acceptance-and-disputes');
  });
});

describe('provenance on a buyer listing', () => {
  const names = ['Overview', 'Schema & samples', 'Licence', 'Provenance & Rights'];
  const listing = makeListing({
    provenance_card: fullCard,
    publisher: { display_name: 'Seller Co', kind: 'marketplace', schema_version: 'seller-presentation-v1' },
    sample_files: [{ index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'available', url: '/sample/0' }],
  });

  beforeEach(() => {
    document.body.innerHTML = '';
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset().mockResolvedValue([]);
    buyButtonProps.mockClear();
    fetchPublicListingDocuments.mockResolvedValue([documentFixture()]);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    history.replaceState(null, '', '/');
    fetchPublicListingDocuments.mockReset().mockResolvedValue([]);
    vi.mocked(headers).mockResolvedValue(new Headers());
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function mount(hash = '') {
    history.replaceState(null, '', `/listings/${listing.slug}${hash}`);
    fetchPublicListing.mockResolvedValueOnce(listing);
    fetchListingVersions.mockResolvedValueOnce([]);
    render(await ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) }));
  }

  function expectSelected(name: string) {
    const tab = screen.getByRole('tab', { name, selected: true });
    const panel = screen.getByRole('tabpanel', { name });
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(tab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
    expect(screen.getAllByRole('tab').filter(item => item.tabIndex === 0)).toEqual([tab]);
    expect(screen.getByRole('button', { name: 'Buy' }).closest('[role=tabpanel]')).toBeNull();
    expect(screen.getByText('Ask a Question')).toBeTruthy();
    expect(screen.getByText('Seller Co')).toBeTruthy();
    expect(screen.getByText('$0.00')).toBeTruthy();
    const details = document.getElementById(LISTING_DETAILS_ID)!;
    expect(details.closest('[hidden], [role=tabpanel]')).toBeNull();
    expect(details.compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(details).getByRole('heading', { name: listing.title })).toBeTruthy();
    expect(details.textContent).toContain('By Seller Co');
    expect(details.textContent).toContain('Published Jun 1, 2026');
    expect(details.textContent).toContain('1 views');
    expect(within(details).getByRole('button', { name: 'Share' })).toBeTruthy();
    expect(within(details).getByRole('link', { name: 'View field names and types' })).toBeTruthy();
    expect(within(details).getByRole('link', { name: 'Read public technical documentation' })).toBeTruthy();
    return tab;
  }

  it('keeps all four panels in order in the server HTML, with the original blocks and sidebar', async () => {
    const html = await renderPage(listing);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('[role=tablist]')?.hasAttribute('hidden')).toBe(true);
    expect(doc.querySelector('noscript style')?.textContent).toContain('display: contents');
    const panels = [...doc.querySelectorAll<HTMLElement>('[role=tabpanel]')];
    expect(panels.map(panel => panel.querySelector('h2')?.textContent)).toEqual(names);
    expect(panels.every(panel => !panel.hidden)).toBe(true);
    expect(panels[0].textContent).toContain('Visible dataset description.');
    expect(panels[1].textContent).toContain('Schema Information');
    expect(panels[1].textContent).toContain('sample.csv');
    expect(panels[1].textContent).toContain('Technical guide');
    expect(panels[2].textContent).toContain('CC-BY-4.0');
    expect(panels[3].textContent).toContain('Enterprise Procurement Ready');
    expect(panels[3].textContent).not.toContain('CC-BY-4.0');
    expect(panels[3].textContent).toContain('standard');
    expect(panels[3].querySelector('a[href$="procurement-sheet?format=pdf"]')?.getAttribute('href')).toContain(`/${listing.id}/`);
    expect(doc.getElementById(LISTING_DETAILS_ID)!.querySelector('button[aria-expanded]')).toBeTruthy();
    expect(doc.getElementById(LISTING_DETAILS_ID)!.closest('[role=tabpanel]')).toBeNull();
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({ listingId: listing.id, license: 'CC-BY-4.0' }));
    expect(extractJsonLdScripts(html)).toEqual(extractJsonLdScripts(await renderPage(makeListing())));
  });

  it('selects by click and moves focus and selection with wrapping arrows, Home and End', async () => {
    await mount();
    const buyButton = screen.getByRole('button', { name: 'Buy' });
    expect(screen.getByRole('tablist', { name: 'Listing information' }).className).toContain('overflow-x-auto');
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(names);
    expectSelected(names[0]);
    fireEvent.click(screen.getByRole('tab', { name: names[1] }));
    let tab = expectSelected(names[1]);
    for (const [key, index] of [['ArrowRight', 2], ['End', 3], ['ArrowRight', 0], ['ArrowLeft', 3], ['Home', 0]] as const) {
      fireEvent.keyDown(tab, { key });
      tab = expectSelected(names[index]);
      expect(document.activeElement).toBe(tab);
    }
    fireEvent.click(screen.getByRole('tab', { name: names[3] }));
    fireEvent.click(screen.getByRole('link', { name: 'View the Licence tab' }));
    expectSelected(names[2]);
    expect(screen.getByRole('button', { name: 'Buy' })).toBe(buyButton);
    expect(buyButtonProps).toHaveBeenCalledTimes(1);
  });

  it.each([
    [LISTING_DETAILS_ID, names[0]], ['listing-key-fields', names[0]], ['listing-schema', names[1]],
    ['listing-sample-files', names[1]], ['listing-sample-preview', names[1]],
    ['listing-documentation', names[1]], ['technical-documentation', names[1]],
    ['listing-licence', names[2]], ['provenance-rights', names[3]],
  ])('opens the target of #%s on load, repeated clicks and hash changes', async (id, name) => {
    await mount(`#${id}`);
    expectSelected(name);
    const link = document.createElement('a');
    link.href = `#${id}`;
    document.body.append(link);
    fireEvent.click(screen.getByRole('tab', { name: name === names[0] ? names[3] : names[0] }));
    fireEvent.click(link);
    expectSelected(name);
    fireEvent.click(screen.getByRole('tab', { name: name === names[0] ? names[3] : names[0] }));
    fireEvent(window, new HashChangeEvent('hashchange'));
    expectSelected(name);
  });

  it.each(['bound', 'pending_seller_terms', 'paused'] as const)('shows purchase notices above every tab for %s listings', async state => {
    const {createHash} = await import('node:crypto');
    const rendered_html = '<html><body>Approved listing</body></html>';
    const paused = state === 'paused';
    const pending = state === 'pending_seller_terms';
    fetchPublicListing.mockResolvedValueOnce({
      ...listing,
      license: standardLicence,
      license_status: pending ? 'pending_seller_terms' : 'bound',
      ...(paused && {
        purchasable: false, purchase_hold_reason: 'workspace_sales_paused',
        approved_presentation: {
          presentation_version: 'seller-listing-review-v2', rendered_html,
          render_hash: createHash('sha256').update(rendered_html).digest('hex'),
        },
      }),
    });
    render(await ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) }));
    const bar = screen.getByRole('tablist');
    for (const tab of screen.getAllByRole('tab')) {
      fireEvent.click(tab);
      const notice = screen.getByText(pending ? /Not yet available to buy/ : /Licensor: verified seller/);
      expect(notice.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(notice.closest('[hidden], [role=tabpanel]')).toBeNull();
      expect(screen.queryByText(/Licensor: verified seller/) === null).toBe(pending);
      expect(screen.queryByText(/Not yet available to buy/) !== null).toBe(pending);
      const disclosure = screen.getByRole('region', { name: 'Licence terms' });
      expect(disclosure.closest('[role=tabpanel]')).toBeNull();
      expect(Boolean(disclosure.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(pending || paused);
      if (paused) expect(screen.getByText(/seller has paused new sales/).compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Buy' }) !== null).toBe(!pending && !paused);
    }
  });

  it('preserves approved display and paused purchase controls in the tabbed layout', async () => {
    const {createHash} = await import('node:crypto');
    const rendered_html = '<html><body>Approved listing</body></html>';
    const html = await renderPage({ ...listing, purchasable: false, purchase_hold_reason: 'workspace_sales_paused',
      approved_presentation: {
        presentation_version: 'seller-listing-review-v2', rendered_html,
        render_hash: createHash('sha256').update(rendered_html).digest('hex'),
      },
    });
    expect(html).toContain('seller has paused new sales');
    expect(html).toContain('Provenance &amp; Rights');
    expect(html).not.toContain('Visible dataset description.</div>');
    expect(html).not.toContain('>Buy</button>');
  });

  it('keeps the active purchase version selected while tabs change', async () => {
    const version = { published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100 };
    fetchListingVersions.mockResolvedValueOnce([
      { ...version, version_id: 'v1', version_label: 'v1', status: 'superseded' },
      { ...version, version_id: 'v2', version_label: 'v2', status: 'active' },
    ]);
    fetchListingAccessWindowDays.mockResolvedValueOnce(14);
    await mount();
    const selector = screen.getByRole('combobox') as HTMLSelectElement;
    expect(selector.value).toBe('v2');
    fireEvent.change(selector, { target: { value: 'v1' } });
    fireEvent.click(screen.getByRole('tab', { name: names[3] }));
    expect(screen.getByRole('combobox')).toBe(selector);
    expect(selector.value).toBe('v1');
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({
      disabledReason: 'This version has been superseded and is shown for provenance only.',
    }));
  });

  it('keeps the correction notice and current label on the approved overview', async () => {
    const { default: fixture } = await import('@/tests/fixtures/s1931-listing-license-display.json');
    const html = await renderPage({ ...makeListing(fixture as Partial<ListingWithSamples>), provenance_card: fullCard });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.getElementById('listing-overview')?.textContent).toContain(CORRECTION_NOTICE_BUYER);
    expect(doc.getElementById('listing-licence')?.textContent).toContain(fixture.license_display.license_label);
    expect(doc.querySelector('meta[name="ai-market:licence-display-provenance"]')?.getAttribute('data-correction-digest'))
      .toBe(fixture.license_display.correction_digest);
  });

  it('passes a valid card through middleware and drops forbidden fields before forwarding', async () => {
    vi.stubEnv('API_URL', 'https://backend.example');
    for (const provenance_card of [fullCard, unknownField]) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...listing, provenance_card })));
      const response = await middleware(new NextRequest(`https://ai.market/listings/${listing.slug}`, {
        headers: { [LISTING_HASH_COUNT_HEADER]: '5000' },
      }),
        { waitUntil: vi.fn() } as unknown as NextFetchEvent);
      expect(response.headers.get(`x-middleware-request-${LISTING_HASH_COUNT_HEADER}`)).toBeNull();
      const snapshot = response.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!;
      expect(decodeURIComponent(snapshot)).not.toContain('private-value');
      vi.mocked(headers).mockResolvedValue(new Headers({ [LISTING_DATA_HEADER]: snapshot }));
      const page = await ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) });
      expect(renderToStaticMarkup(page).includes('role="tablist"')).toBe(provenance_card === fullCard);
    }
  });

  it('validates all 5,000 hashes before forwarding only the first 100 and the total', async () => {
    vi.stubEnv('API_URL', 'https://backend.example');
    const hashes = Array.from({ length: 5000 }, (_, index) => index.toString(16).padStart(64, '0'));
    const provenance_card = {
      ...fullCard, platform_checked_facts: { ...fullCard.platform_checked_facts, file_hashes: hashes },
    };
    const fetch = vi.fn(async () => Response.json({ ...listing, provenance_card }));
    vi.stubGlobal('fetch', fetch);
    const request = new NextRequest(`https://ai.market/listings/${listing.slug}`);
    const event = { waitUntil: vi.fn() } as unknown as NextFetchEvent;
    const response = await middleware(request, event);
    const snapshot = response.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!;
    const total = response.headers.get(`x-middleware-request-${LISTING_HASH_COUNT_HEADER}`)!;
    expect(snapshot.length).toBeLessThan(16_384);
    expect(JSON.parse(decodeURIComponent(snapshot)).provenance_card.platform_checked_facts.file_hashes).toEqual(hashes.slice(0, 100));
    expect(total).toBe('5000');
    vi.mocked(headers).mockResolvedValue(new Headers({ [LISTING_DATA_HEADER]: snapshot, [LISTING_HASH_COUNT_HEADER]: total }));
    const page = await ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) });
    const html = renderToStaticMarkup(page);
    expect(html).toContain('Showing the first 100 of 5,000 file hashes. Download JSON for the full list.');
    expect(html).toContain(hashes[99]);
    expect(html).not.toContain(hashes[100]);
    expect(fetch).toHaveBeenCalledOnce();
    hashes[4999] = 'invalid';
    const invalid = await middleware(request, event);
    expect(invalid.headers.get(`x-middleware-request-${LISTING_HASH_COUNT_HEADER}`)).toBeNull();
    expect(decodeURIComponent(invalid.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!)).not.toContain('provenance_card');
  });
});

it('renders a quotable summary in the initial listing HTML', async () => {
  const html = await renderPage(makeListing());
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelectorAll('p#listing-summary')).toHaveLength(1);
  expect(doc.querySelector('p#listing-summary')?.textContent).toBe(
    '“Test Dataset” is a dataset from Seller Co. The listing specifies csv format, 10 rows, CC-BY-4.0 as the licence, and free access.',
  );
});

it('withholds the summary with the listing after a refresh fails to renew its lease', async () => {
  const listing = makeListing({
    title: 'Expiring paid listing',
    license: 'CC BY 4.0',
    is_accessible_for_free: false,
    pricing: { price: 29, pricing_type: 'one_time', subscription_price_monthly: null },
  });
  vi.mocked(headers).mockResolvedValueOnce(new Headers({
    'x-aim-listing-data': encodeURIComponent(JSON.stringify(listing)),
  }));
  fetchListingVersions.mockResolvedValueOnce([]);
  const page = await ListingDetailPage({ params: Promise.resolve({ slug: listing.slug }) });

  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance', 'Date'] });
  document.body.replaceChildren();
  refresh.mockClear();
  try {
    const view = render(page);
    for (const text of [listing.title, 'CC BY 4.0', '$29.00']) {
      expect(view.container.querySelector('#listing-summary')?.textContent).toContain(text);
    }
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('#listing-summary')).not.toBeNull();
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(view.getByRole('status').textContent).toContain('Refresh this page to load the current public listing display.');
    expect(view.container.querySelector('#listing-summary')).toBeNull();
    expect(view.container.textContent).not.toContain(listing.title);
    expect(view.container.textContent).not.toContain('CC BY 4.0');
    expect(view.container.textContent).not.toContain('$29.00');
  } finally {
    vi.useRealTimers();
  }
});

describe('Listings breadcrumb', () => {
  it.each([
    ['https://ai.market/listings?category=science&min_price=5&sort=price-asc', '/listings?category=science&min_price=5&sort=price-asc'],
    ['https://ai.market/search?q=rain%20%26%20wind&data_type=csv', '/search?q=rain%20%26%20wind&data_type=csv'],
    ['https://ai.market/find-data?category=science', '/find-data?category=science'],
    ['https://ai.market.example/listings?category=science', '/listings'],
    ['http://ai.market/search?q=rain', '/listings'],
    ['https://ai.market/listings/other?category=science', '/listings'],
    ['not a URL', '/listings'],
    [null, '/listings'],
  ])('links from referrer %s to %s', async (referrer, href) => {
    vi.mocked(headers).mockResolvedValueOnce(new Headers(referrer ? { referer: referrer } : undefined));
    document.body.innerHTML = await renderPage(makeListing());

    expect(within(document.body).getByRole('link', { name: 'Listings' }).getAttribute('href')).toBe(href);
  });
});

describe('listing UUID canonical redirect', () => {
  beforeEach(() => {
    permanentRedirect.mockClear();
    redirect.mockClear();
    notFound.mockClear();
    resolveListingUUID.mockReset();
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
  });

  it('permanently redirects an id-form request to the resolved slug', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174000';
    const resolved = { slug: 'resolved-dataset' };
    resolveListingUUID.mockResolvedValueOnce(resolved);

    await expect(ListingDetailPage({ params: Promise.resolve({ slug: id }) }))
      .rejects.toThrow('NEXT_PERMANENT_REDIRECT');

    expect(resolveListingUUID).toHaveBeenCalledExactlyOnceWith(id);
    expect(permanentRedirect).toHaveBeenCalledExactlyOnceWith(`/listings/${resolved.slug}`);
    expect(fetchPublicListing).not.toHaveBeenCalled();
    expect(notFound).not.toHaveBeenCalled();
  });

  it('renders a slug-form request without redirecting', async () => {
    const html = await renderPage(makeListing());

    expect(html).toContain('Test Dataset');
    expect(resolveListingUUID).not.toHaveBeenCalled();
    expect(permanentRedirect).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('listing legacy seller-<uuid> and historical slug canonical redirect', () => {
  const legacySlug = 'seller-d0ea196e-1234-4abc-8def-0123456789ab';
  const canonicalSlug = 'us-county-business-patterns-2024-d0ea196e';

  beforeEach(() => {
    permanentRedirect.mockClear();
    redirect.mockClear();
    notFound.mockClear();
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
  });

  it('permanently redirects seller-<uuid> to the canonical keyword slug in ListingDetailPage', async () => {
    fetchPublicListing.mockResolvedValueOnce(makeListing({ slug: canonicalSlug }));

    await expect(ListingDetailPage({
      params: Promise.resolve({ slug: legacySlug }),
      searchParams: Promise.resolve({}),
    })).rejects.toThrow('NEXT_PERMANENT_REDIRECT');

    expect(permanentRedirect).toHaveBeenCalledExactlyOnceWith(`/listings/${canonicalSlug}`);
  });

  it('permanently redirects historical keyword slugs and preserves version query param', async () => {
    fetchPublicListing.mockResolvedValueOnce(makeListing({ slug: canonicalSlug }));

    await expect(ListingDetailPage({
      params: Promise.resolve({ slug: 'old-title-d0ea196e' }),
      searchParams: Promise.resolve({ version: 'v2' }),
    })).rejects.toThrow('NEXT_PERMANENT_REDIRECT');

    expect(permanentRedirect).toHaveBeenCalledExactlyOnceWith(`/listings/${canonicalSlug}?version=v2`);
  });

  it('308-redirects legacy seller-<uuid> in middleware before rendering', async () => {
    vi.stubEnv('API_URL', 'https://backend.example');
    const canonicalListing = makeListing({ slug: canonicalSlug });
    const fetchMock = vi.fn(async () => Response.json(canonicalListing));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const response = await middleware(
        new NextRequest(`https://ai.market/listings/${legacySlug}`),
        { waitUntil: vi.fn() } as unknown as NextFetchEvent,
      );
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe(`https://ai.market/listings/${canonicalSlug}`);
      expect(response.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

it('disables purchase when the first of repeated version values is superseded', async () => {
  const listing = makeListing();
  const version = { published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100 };
  buyButtonProps.mockClear();
  fetchPublicListing.mockResolvedValueOnce(listing);
  fetchListingVersions.mockResolvedValueOnce([
    { ...version, version_id: 'active', version_label: 'v2', status: 'active' },
    { ...version, version_id: 'superseded', version_label: 'v1', status: 'superseded' },
  ]);

  const html = renderToStaticMarkup(await ListingDetailPage({
    params: Promise.resolve({ slug: listing.slug }),
    searchParams: Promise.resolve({ version: ['superseded', 'active'] }),
  }));

  expect(html).toContain('value="superseded" selected=""');
  expect(buyButtonProps).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    disabledReason: 'This version has been superseded and is shown for provenance only.',
    versionId: undefined,
  }));
});

function extractJsonLdScripts(html: string): string[] {
  return Array.from(
    html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    (match) => match[1],
  );
}

describe('seller presentation on the real listing route', () => {
  beforeEach(() => { fetchPublicListing.mockReset(); fetchListingVersions.mockReset(); });
  it('uses seller-wide evidence in the publisher card independently of listing trust', async () => {
    const html = await renderPage(makeListing({ publisher: {
      schema_version: 'seller-presentation-v1', kind: 'marketplace', display_name: 'Synthetic Co', name_source: 'seller_supplied',
      stripe_connected: true, completed_order_count: 12, seller_rating_count: 9, seller_rating_average: 4.7,
    } }));
    expect(html).toContain('Synthetic Co');
    expect(html).toContain('Stripe connected');
    expect(html).toContain('12 completed purchases');
    expect(html).toContain('This count covers genuine completed paid purchases across this seller’s public listings');
    expect(html).toContain('4.7/5 from 9 ratings');
    expect(html).toContain('Only eligible buyer ratings from genuine completed paid purchases across this seller’s public listings count.');
    expect(html).not.toContain('Privacy Score');
    expect(html).not.toContain('Trust Level');
  });
  it('renders a name-only legacy publisher and tolerates an absent flag-off publisher', async () => {
    const legacy = await renderPage(makeListing());
    expect(legacy).toContain('Seller Co');
    expect(legacy).not.toMatch(/completed purchases|No ratings yet|Stripe connected/);
    const absent = await renderPage(makeListing({ publisher: undefined }));
    expect(absent).not.toMatch(/>Publisher<|completed purchases|No ratings yet|Stripe connected/);
  });

  it('shows the legacy CC-BY-4.0 license card without licensor attribution', async () => {
    document.body.innerHTML = await renderPage(makeListing());
    const page = within(document.body);
    const heading = page.getByRole('heading', { name: 'License', level: 3 });
    expect(within(heading.parentElement!).getByText('CC-BY-4.0')).toBeTruthy();
    expect(page.queryByText('Licensor: verified seller via ai.market')).toBeNull();
    expect(page.queryByText("The licensor's legal identity is recorded in the signed licence held by ai.market.")).toBeNull();
    expect(page.queryByRole('heading', { name: 'Trust Metrics' })).toBeNull();
  });

  it.each([null, ''])('omits the legacy license card when license is %s', async (license) => {
    document.body.innerHTML = await renderPage(makeListing({ license }));
    const page = within(document.body);
    expect(page.queryByRole('heading', { name: 'Trust Metrics' })).toBeNull();
    expect(page.queryByRole('heading', { name: 'License' })).toBeNull();
  });
});

describe('evaluation on the public listing', () => {
  const button = () => screen.queryByRole('button', {name: 'Ask about an evaluation'});
  const notice = 'No public sample. You can ask the seller about an evaluation.';
  const pricing = {price: 3000, pricing_type: 'one_time', subscription_price_monthly: null} as const;
  const file = {index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'available', url: '/sample/0'} as const;

  async function mount(overrides: Partial<ListingWithSamples> = {}) {
    const listing = makeListing({pricing, at_a_glance: summary, ...overrides});
    fetchPublicListing.mockResolvedValueOnce(listing);
    fetchListingVersions.mockResolvedValueOnce([]);
    const page = await ListingDetailPage({params: Promise.resolve({slug: listing.slug})});
    render(page);
    await act(async () => {});
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    readPreviewManifest.mockResolvedValue('missing');
  });

  afterEach(() => {
    cleanup();
    fetchBuyerSummary.mockReset();
    readPreviewManifest.mockReset();
    fetchPreviewKeys.mockReset();
  });

  it.each([
    ['one-time', pricing],
    ['subscription', {...pricing, pricing_type: 'subscription', price: 0, subscription_price_monthly: 3000}],
    ['both', {...pricing, pricing_type: 'both', subscription_price_monthly: 10}],
  ] as const)('shows a single secondary action for %s pricing at 3000 USD', async (_, pricing) => {
    await mount({pricing});
    const buy = screen.getByRole('button', {name: 'Buy'});
    expect(buy.compareDocumentPosition(button()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByRole('region', {name: 'At a glance'})).getByText(notice)).toBeTruthy();
    expect(screen.queryByText('No sample offered')).toBeNull();
    expect(summary.sample_availability?.value).toBe('No sample offered');
  });

  it('keeps the original summary at $2999.99', async () => {
    await mount({pricing: {...pricing, price: 2999.99}});
    expect(button()).toBeNull();
    expect(screen.getByText('No sample offered')).toBeTruthy();
  });

  it.each([
    ['pending terms', {license_status: 'pending_seller_terms'}],
    ['a hold', {purchase_hold_reason: 'workspace_sales_paused'}],
    ['a publication hold', {purchase_hold_reason: 'listing_publication_unavailable'}],
    ['unavailable', {purchasable: false}],
    ['a public reference', {purchase_hold_reason: 'public_source_reference'}],
    ['a generated sample', {generated_sample: {label: 'SAMPLE', display_only: true}, purchasable: false, purchase_hold_reason: 'generated_sample_display_only'}],
    ['an invalid licence', {license: {code: 'standard'}}],
    ['a different currency', {pricing: {...pricing, currency: 'EUR'}}],
  ])('hides the action for %s', async (_, overrides) => {
    await mount(overrides as Partial<ListingWithSamples>);
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it('waits for the current files and shows the notice even without a summary', async () => {
    const refresh = deferred<{at_a_glance: null; license_display: null}>();
    fetchBuyerSummary.mockReturnValue(refresh.promise);
    await mount();
    expect(button()).toBeTruthy();
    fireEvent(window, Object.assign(new Event('pageshow'), {persisted: true}));
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
    await act(async () => refresh.resolve({at_a_glance: null, license_display: null}));
    expect(button()).toBeTruthy();
    expect(screen.getByText(notice)).toBeTruthy();
    fetchBuyerSummary.mockResolvedValue({at_a_glance: null, license_display: null, sample_files: [file]});
    await act(async () => fireEvent(window, Object.assign(new Event('pageshow'), {persisted: true})));
    expect(screen.getByRole('link', {name: 'sample.csv'})).toBeTruthy();
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it('hides the action beside a public file on the initial page', async () => {
    await mount({sample_files: [file]});
    expect(screen.getByRole('link', {name: 'sample.csv'})).toBeTruthy();
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it('respects the listed sample availability', async () => {
    await mount({at_a_glance: {...summary, sample_availability: field('View sample')}});
    expect(screen.getByText('View sample')).toBeTruthy();
    expect(button()).toBeNull();
  });

  it('never offers an evaluation while approved rows are loading or after they arrive', async () => {
    const preview = await makePreview();
    const pending = deferred<typeof preview.manifest>();
    readPreviewManifest.mockReturnValue(pending.promise);
    fetchPreviewKeys.mockResolvedValue(preview.keys);
    await mount({id: preview.manifest.listing_id});
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
    await act(async () => pending.resolve(preview.manifest));
    expect(screen.getByRole('button', {name: 'View sample'})).toBeTruthy();
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it.each([
    ['es', 'Preguntar por una evaluación', 'No hay una muestra pública. Puedes preguntar al vendedor por una evaluación.'],
    ['zh-CN', '咨询评估事宜', '没有公开样本。你可以向卖家咨询评估事宜。'],
  ])('uses the question language for %s', async (language, label, sentence) => {
    const locale = vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    try {
      await mount({at_a_glance: null});
      expect(screen.getByRole('button', {name: label})).toBeTruthy();
      expect(screen.getByText(sentence)).toBeTruthy();
    } finally {
      locale.mockRestore();
    }
  });

  it('keeps the offer hidden when preview availability is unknown', async () => {
    readPreviewManifest.mockResolvedValue(null);
    await mount();
    expect(button()).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
  });
});

describe('real public listing route sample composition', () => {
  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    fetchListingAccessWindowDays.mockReset();
    composition.atAGlanceProps.mockClear();
    composition.sampleProps.mockClear();
    composition.enabled = true;
  });

  afterEach(() => {
    composition.enabled = false;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  it.each([
    ['a document lookup returning 503', 503, []],
    ['a successful empty list', 200, []],
    ['a PDF with an invalid URL', 200, [documentFixture('data_sheet_pdf', {pdf_url: 'http://cdn.example.com/spec.pdf'})]],
    ['a PDF with a missing URL', 200, [documentFixture('data_sheet_pdf', {pdf_url: null})]],
  ] as const)('shows guidance and no documentation link for %s', async (_case, status, documents) => {
    composition.enabled = false;
    const api = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    fetchPublicListingDocuments.mockImplementationOnce(api.fetchPublicListingDocuments);
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(documents, {status}));
    vi.stubGlobal('fetch', fetch);

    document.body.innerHTML = await renderPage(makeListing({fulfillment_type: 'file_download'}));

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/documents'), {cache: 'no-store'});
    const page = within(document.body);
    expect(page.getByText(documentationGuidance)).toBeTruthy();
    expect(page.queryByRole('link', {name: /public technical documentation|open data sheet/i})).toBeNull();
    expect(page.queryByRole('button', {name: 'View sample'})).toBeNull();
  });

  it('links a valid PDF on its own and hides the guidance', async () => {
    composition.enabled = false;
    fetchPublicListingDocuments.mockResolvedValueOnce([documentFixture('data_sheet_pdf')]);
    document.body.innerHTML = await renderPage(makeListing());

    const page = within(document.body);
    expect(page.getByRole('link', {name: /Open data sheet/}).getAttribute('href')).toBe('https://cdn.example.com/spec.pdf');
    expect(page.getByRole('link', {name: 'Find the public data sheet'}).getAttribute('href')).toBe('#listing-documentation');
    expect(document.getElementById('listing-documentation')?.contains(page.getByRole('link', {name: /Open data sheet/}))).toBe(true);
    expect(page.queryByText(documentationGuidance)).toBeNull();
  });

  it('links public technical documentation and the public data sheet without the fallback notice', async () => {
    fetchPublicListingDocuments.mockResolvedValueOnce([documentFixture(), documentFixture('data_sheet_pdf')]);
    document.body.innerHTML = await renderPage(makeListing());

    const page = within(document.body);
    expect(page.getByRole('link', {name: 'Read public technical documentation'}).getAttribute('href')).toBe('#technical-documentation');
    expect(document.getElementById('technical-documentation')?.textContent).toContain('Technical guide');
    expect(page.getByRole('link', {name: /Open data sheet/}).getAttribute('href')).toBe('https://cdn.example.com/spec.pdf');
    expect(composition.sampleProps).toHaveBeenCalledWith(expect.objectContaining({emptyNotice: undefined}));
  });

  it('links public sample files without the fallback notice', async () => {
    document.body.innerHTML = await renderPage(makeListing({
      sample_files: [{index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'available', url: 'https://sample.example/sample.csv'}],
    }));

    expect(within(document.body).getByRole('link', {name: 'sample.csv'}).getAttribute('href')).toBe('https://sample.example/sample.csv');
    expect(document.getElementById('listing-sample-files')?.querySelector('a')?.textContent).toBe('sample.csv');
  });

  it('shows one availability notice when every sample file is unavailable', async () => {
    const listing = makeListing({
      schema_summary: null,
      fulfillment_type: 'file_download',
      sample_files: [
        { index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'unavailable', url: '/sample/0' },
        { index: 1, key_basename: 'sample.json', size: 48, binding: 'manifest', state: 'unavailable', url: '/sample/1' },
      ],
    });
    document.body.innerHTML = await renderPage(listing);

    expect(within(document.body).getAllByText('The seller’s sample is currently unavailable.')).toHaveLength(1);
    expect(within(document.body).queryByRole('heading', { name: /free sample/i })).toBeNull();
    expect(within(document.body).queryByText(/free to download/i)).toBeNull();
    expect(composition.sampleProps).toHaveBeenCalledWith(expect.objectContaining({emptyNotice: documentationGuidance}));
  });

  it.each(['normal', 'approved Workspace'] as const)(
    'shows published scan findings without the request hint on the %s listing',
    async (route) => {
      const listing = makeListing({ scan_findings: {
        publication_state: 'PUBLISHED',
        artifact_version: 'data-verification-public-artifact-v1',
        verification_series_id: 'series-1',
        epoch_id: 'epoch-1',
        listing_id: 'listing-1',
        title: 'Scan findings — 2026-08-23',
        scan_date_utc: '2026-08-23T12:00:00Z',
        scanned_at_utc: '2026-08-23T11:59:58Z',
        completed_at_utc: '2026-08-23T12:00:00Z',
        duration_ms: 2000,
        published_at_utc: '2026-08-23T12:01:00Z',
        spec: {
          id: 'spec-1', version: '1', hash: 'a'.repeat(64),
          depth_class: 'complete_standard_v1', canonicalization_version: 'python-json-sort-compact-v1',
        },
        execution: {
          agent_version: '1.0.0', connector_type: 'eolymp', connector_version: 'eolymp-v1',
          content_sha256_reference: 'b'.repeat(64),
        },
        methods: {
          row_count_algorithm_version: 'exact-v1', distinct_algorithm_version: 'hll-sha256-v1',
          histogram_version: 'fixed-buckets-v1', numeric_bucket_version: 'fixed-buckets-v1',
        },
        coverage: {
          objects_discovered: 0, objects_scanned: 0,
          objects_skipped_by_reason: { permission_denied: 0, unsupported_type: 0, timeout: 0 }, skipped: [],
        },
        deterministic_facts: [],
        fingerprint_hash: 'c'.repeat(64),
        narrative_state: 'grounded',
        seller_context_provided: false,
        preview_requested: false,
        attestation: 'Published scan attestation.',
        disclaimer: 'Point-in-time scan limitations.',
      } });
      if (route === 'approved Workspace') {
        const { createHash } = await import('node:crypto');
        const rendered_html = '<html><body><h1>Approved listing</h1></body></html>';
        listing.approved_presentation = {
          presentation_version: 'seller-listing-review-v2', rendered_html,
          render_hash: createHash('sha256').update(rendered_html).digest('hex'),
        };
      }

      document.body.innerHTML = await renderPage(listing);
      const page = within(document.body);
      const report = page.getByRole('region', { name: 'Scan findings — 2026-08-23' });
      expect(within(report).getByRole('link', { name: 'View full report' }).getAttribute('href'))
        .toBe('#scan-findings-full-report');
      expect(within(report).getByText('Published scan attestation.')).toBeTruthy();
      expect(page.queryByText('The seller can request a verified scan of this data.', { exact: true })).toBeNull();
      if (route === 'approved Workspace') {
        expect(page.queryByTitle('Seller-approved listing')).toBeNull();
      }
    },
  );

  it.each(['normal', 'approved Workspace'] as const)(
    'passes includeSample=false and mounts one standalone sample after the actual schema on the %s listing',
    async (route) => {
      const listing = makeListing();
      if (route === 'approved Workspace') {
        const { createHash } = await import('node:crypto');
        const rendered_html = '<html><body><h1>Approved listing</h1></body></html>';
        listing.approved_presentation = {
          presentation_version: 'seller-listing-review-v2',
          rendered_html,
          render_hash: createHash('sha256').update(rendered_html).digest('hex'),
        };
      }

      // renderPage calls the imported app/listings/[slug]/page.tsx. Only the two
      // client boundaries become markers; the route and SchemaTable stay real.
      document.body.innerHTML = await renderPage(listing);
      expect(composition.atAGlanceProps).toHaveBeenCalledTimes(1);
      expect(composition.atAGlanceProps.mock.calls[0][0]).toEqual(expect.objectContaining({
        slug: listing.slug, listingId: listing.id, includeSample: false,
      }));
      expect(composition.sampleProps).toHaveBeenCalledTimes(1);
      expect(composition.sampleProps.mock.calls[0][0]).toEqual({
        slug: listing.slug, listingId: listing.id, emptyNotice: documentationGuidance,
      });

      const page = within(document.body);
      expect(page.queryByText('Privacy Score', {exact: true})).toBeNull();
      expect(page.queryByText('Trust Level', {exact: true})).toBeNull();
      expect(page.getAllByText('The seller can request a verified scan of this data.', {exact: true})).toHaveLength(1);
      const schemaHeading = page.getByRole('heading', { name: 'Schema Information', level: 2 });
      const schemaBlock = schemaHeading.parentElement!;
      const schemaLink = page.getByRole('link', {name: 'View field names and types'});
      expect(document.querySelector(schemaLink.getAttribute('href')!)).toBe(schemaBlock);
      expect(within(schemaBlock).getByRole('table')).toBeTruthy();
      expect(within(schemaBlock).getByText('region', { exact: true })).toBeTruthy();
      expect(within(schemaBlock).getByText('10 rows', { exact: true })).toBeTruthy();
      const samples = document.body.querySelectorAll('[data-standalone-buyer-sample]');
      expect(samples).toHaveLength(1);
      expect(schemaBlock.contains(samples[0])).toBe(false);
      expect(schemaBlock.compareDocumentPosition(samples[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      if (route === 'approved Workspace') {
        expect(page.queryByTitle('Seller-approved listing')).toBeNull();
      }
    },
  );
});

it('marks inherited listings unavailable and preserves seller licence provenance', async () => {
  const html = await renderPage(makeListing({
    license_status: 'pending_seller_terms',
    license_provenance: 'CC-BY-4.0',
    sample_files: [{ index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'available', url: 'https://sample.example/sample.csv' }],
    at_a_glance: { profile: 'aim-listing-enrichment-profile-v2', sample_availability: {
      value: 'View sample', provenance: 'seller_entered', authority: 'seller_entered', source_reference: 'test', source_revision: '1',
    } },
  }));
  expect(html).toContain('Not yet available to buy');
  expect(html).toContain('seller previously indicated: CC-BY-4.0');
  expect(html).not.toContain('>Buy</button>');
  expect(html).not.toContain('sample.csv');
  expect(html).not.toContain('https://sample.example/');
  expect(html).not.toContain('View sample');
  expect(html).not.toContain('Sample availability');
  expect(html).not.toContain('Free sample:');
  expect(html).toContain(documentationGuidance);
});

it('keeps inherited seller provenance visible after terms acceptance', async () => {
  const html = await renderPage(makeListing({
    license_status: 'bound', license_provenance: 'CC-BY-4.0',
    sample_files: [{ index: 0, key_basename: 'sample.csv', size: 12, binding: 'manifest', state: 'available', url: 'https://sample.example/sample.csv' }],
  }));
  expect(html).toContain('seller previously indicated: CC-BY-4.0');
  expect(html).not.toContain('Not yet available to buy');
  expect(html).toContain('https://sample.example/sample.csv');
});

describe('ListingDetailPage Dataset JSON-LD', () => {
  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    fetchListingAccessWindowDays.mockReset();
    notFound.mockClear();
    buyButtonProps.mockClear();
  });

  it('server-renders exactly one Dataset JSON-LD script from the backend payload', async () => {
    const listing = makeListing();

    const html = await renderPage(listing);
    const scripts = extractJsonLdScripts(html);

    expect(scripts).toHaveLength(1);
    expect(JSON.parse(scripts[0])).toEqual(listing.jsonld);
    expect(scripts[0]).not.toContain('</script>');
  });

  it('suppresses Dataset JSON-LD for noindex listings', async () => {
    const html = await renderPage(makeListing({ noindex: true }));

    expect(extractJsonLdScripts(html)).toHaveLength(0);
  });

  it('offers visitor sharing only on discoverable listings, outside the purchase panel', async () => {
    const shareButton = /<button type="button" aria-expanded="false"[^>]*>(?:(?!<\/button>).)*Share<\/button>/;
    const listed = await renderPage(makeListing());
    expect(listed.match(new RegExp(shareButton, 'g'))).toHaveLength(1);
    const doc = new DOMParser().parseFromString(listed, 'text/html');
    const share = [...doc.querySelectorAll('button')].find((button) => button.textContent === 'Share');
    // In the title stats row of the listing details, not in the purchase or inquiry column.
    expect(share?.closest(`[id="${LISTING_DETAILS_ID}"]`)).toBeTruthy();
    expect(share?.parentElement?.parentElement?.textContent).toContain('0 inquiries');
    // Unlisted and paused workspace listings are noindex and are not offered for sharing.
    const unlisted = await renderPage(makeListing({ noindex: true }));
    expect(unlisted).not.toMatch(shareButton);
    expect(unlisted).toContain('Published Jun 1, 2026');
  });

  it('calls notFound and emits no script when the listing is missing', async () => {
    await expect(renderPage(null)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalled();
  });

  it('keeps visible title and canonical URL aligned with the JSON-LD payload', async () => {
    const listing = makeListing();

    const html = await renderPage(listing);
    const payload = JSON.parse(extractJsonLdScripts(html)[0]);

    expect(html).toContain('Test Dataset');
    expect(payload.name).toBe(listing.title);
    expect(payload.url).toBe(`https://ai.market/listings/${listing.slug}`);
  });

  it('keeps legacy no-version listing markup pinned without a version selector', async () => {
    const html = await renderPage(makeListing());

    expect(html).not.toContain('Version');
    expect(html).not.toContain('Download window');
    expect(html).not.toContain('role="tablist"');
    expect(html).toMatchSnapshot();
    for (const provenance_card of [null, unknownField, { ...fullCard, enterprise_procurement_ready: 'true' }]) {
      expect(await renderPage(makeListing({ provenance_card }))).toBe(html);
    }
  });

  it('threads known purchase facts through legacy and versioned purchase paths', async () => {
    const listing = makeListing({
      license: 'ODC-BY-1.0',
      data_format: 'json_lines',
      fulfillment_type: 'file_download',
    });

    await renderPage(listing);
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({
      license: 'ODC-BY-1.0',
      dataFormat: 'json_lines',
      fulfillmentType: 'file_download',
    }));

    buyButtonProps.mockClear();
    fetchListingAccessWindowDays.mockResolvedValueOnce(30);
    await renderPage(listing, [{
      version_id: 'version-1',
      version_label: '2026-Q3',
      published_at: '2026-08-01T00:00:00Z',
      object_count: 1,
      total_size_bytes: 1024,
      status: 'active',
    }]);
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({
      license: 'ODC-BY-1.0',
      dataFormat: 'json_lines',
      fulfillmentType: 'file_download',
      downloadDescription: '1 file (JSONL · 1.02 KB)',
    }));
  });

  it.each([
    ['csv', '1 file (CSV · 7.52 MB)', '1 file (CSV · 7.52 MB)'],
    ['.zip', 'One ZIP archive (7.52 MB)', 'one ZIP archive (7.52 MB)'],
  ])('uses the public format %s when it identifies the download package', async (format, summary, downloadDescription) => {
    const html = await renderPage(makeListing({data_format: format, fulfillment_type: 'file_download', file_breakdown: null}), [{
      version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z',
      object_count: 1, total_size_bytes: 7_520_000, status: 'active',
    }]);
    expect(html).toContain(summary);
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({downloadDescription}));
  });

  it('uses the same file count, formats and size in the version and purchase summaries', async () => {
    const html = await renderPage(makeListing({ fulfillment_type: 'file_download', file_breakdown: [
      { format: 'csv', count: 1, size_bytes: 4_000_000 },
      { format: 'parquet', count: 2, size_bytes: 3_500_000 },
    ] }), [{ version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z',
      object_count: 3, total_size_bytes: 7_500_000, status: 'active' }]);

    const label = '3 files (CSV, Parquet · 7.5 MB)';
    expect(html).toContain(label);
    expect(buyButtonProps).toHaveBeenLastCalledWith(expect.objectContaining({ downloadDescription: label }));
  });

  it('puts Ask a Question first in the sidebar, followed by the paid listing advisory', async () => {
    const html = await renderPage(makeListing({
      pricing: { price: 25, pricing_type: 'one_time', subscription_price_monthly: null },
      scan_findings: null,
      privacy_score: null,
      trust_level: 'L0',
    }));

    expect(html).not.toContain('Privacy Score');
    expect(html).not.toContain('Trust Level');
    expect(html).not.toContain('Not scored');
    expect(html).toContain('The seller can request a verified scan of this data.');
    const container = document.createElement('div');
    container.innerHTML = html;
    const page = within(container);
    const inquiry = page.getByRole('heading', { name: 'Ask a Question' }).parentElement!;
    const advisory = page.getByText('Review before buying', { exact: true }).closest('aside');
    expect(advisory).not.toBeNull();
    expect(inquiry.parentElement?.firstElementChild).toBe(inquiry);
    expect(inquiry.nextElementSibling?.firstElementChild).toBe(advisory);
    expect(advisory?.textContent).toContain('No active scan findings are published for this listing');
    expect(advisory?.textContent).not.toMatch(/Ask a question about this listing|If you’re signed out|scroll down/i);
    expect(html.toLowerCase()).not.toContain('quality score');
    expect(html).toContain('<button type="button">Buy</button>');
  });

  it('renders the backend withdrawal marker verbatim', async () => {
    const marker = 'Scan findings withdrawn by seller on 2026-08-23';
    const html = await renderPage(makeListing({
      scan_findings: {
        publication_state: 'WITHDRAWN',
        withdrawn_at_utc: '2026-08-23T12:00:00Z',
        marker,
      },
    }));

    expect(html).toContain(marker);
    expect(html).toContain('The seller can request a verified scan of this data.');
    expect(html).toContain('dateTime="2026-08-23T12:00:00Z"');
  });

  it('contains no numeric quality score or unqualified listing claim', async () => {
    const html = (await renderPage(makeListing())).toLowerCase();

    for (const forbidden of [
      'quality score',
      'certified accurate',
      'guaranteed accurate',
      'compliant data',
      'fit for purpose',
      'continuously monitored',
      'will match the scanned artifact',
    ]) {
      expect(html).not.toContain(forbidden);
    }
    expect(html).toContain('the seller can request a verified scan of this data.');
    expect(html.replace('the seller can request a verified scan of this data.', '')).not.toMatch(/\bverified\b/);
  });
});

describe('approved Workspace presentation',()=>{
  beforeEach(()=>{fetchPublicListing.mockReset();fetchListingVersions.mockReset();buyButtonProps.mockClear();});
  it.each(['seller-listing-review-v2','seller-listing-review-v3','seller-listing-review-v4'] as const)('keeps the public page free of %s evidence when display HTML is missing',async(presentation_version)=>{
    const {createHash}=await import('node:crypto');
    const rendered_html='<!doctype html><html><body><h1>Approved title</h1><p>**literal text**</p></body></html>';
    const listing=makeListing({approved_presentation:{presentation_version,rendered_html,
      render_hash:createHash('sha256').update(rendered_html).digest('hex')}});
    const container = document.createElement('div');
    container.innerHTML = await renderPage(listing);
    const page = within(container);
    expect(within(page.getByRole('navigation')).getByText(listing.title)).toBeTruthy();
    expect(page.queryByText('Original seller-approved version')).toBeNull();
    expect(page.queryByText('Original seller-approved listing evidence')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.innerHTML).not.toContain('**literal text**');
  });
  it('rejects an unknown presentation version even with a valid digest',async()=>{
    const {createHash}=await import('node:crypto');
    const rendered_html='<p>Unknown version</p>';
    await expect(renderPage(makeListing({approved_presentation:{presentation_version:'seller-listing-review-v5' as never,rendered_html,render_hash:createHash('sha256').update(rendered_html).digest('hex')}}))).rejects.toThrow(/could not be verified/);
    expect(buyButtonProps).not.toHaveBeenCalled();
  });
  it.each(['seller-listing-review-v2','seller-listing-review-v3','seller-listing-review-v4'] as const)('does not render a purchasable page from a mismatched %s approved document',async(presentation_version)=>{
    await expect(renderPage(makeListing({approved_presentation:{presentation_version,
      rendered_html:'changed document',render_hash:'0'.repeat(64)}}))).rejects.toThrow(/could not be verified/);
    expect(buyButtonProps).not.toHaveBeenCalled();
  });
});

it('shows a paused Workspace offer without a purchase control',async()=>{
  const {createHash}=await import('node:crypto');buyButtonProps.mockClear();
  fetchPublicListing.mockReset();fetchListingVersions.mockReset();
  const rendered_html='<html><body>Approved listing</body></html>';
  const html=await renderPage(makeListing({purchasable:false,purchase_hold_reason:'workspace_sales_paused',approved_presentation:{
    presentation_version:'seller-listing-review-v2',rendered_html,render_hash:createHash('sha256').update(rendered_html).digest('hex')}}));
  expect(html).toContain('seller has paused new sales');expect(buyButtonProps).not.toHaveBeenCalled();
});


it('renders approved At a glance on the buyer route with a pinned present snapshot', async () => {
  const {summary} = await import('@/tests/summaryFixture');
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  const html = await renderPage(makeListing({at_a_glance: summary}));
  expect(html).toContain('At a glance');
  expect(html).toContain('One recorded sale');
  expect(html).not.toContain('Seller-approved summary.');
  expect(html).toMatchSnapshot();
});

it('server-renders the summary inside At a glance after the breadcrumb, title and metadata without enrichment', async () => {
  const {emptySummaries} = await import('@/tests/summaryFixture');
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  for (const at_a_glance of [undefined, null, ...emptySummaries]) {
    const container = document.createElement('div');
    container.innerHTML = await renderPage(makeListing({at_a_glance}));
    const page = within(container);
    const card = page.getByRole('region', {name: 'At a glance'});
    const summary = card.querySelector('p#listing-summary');
    expect(summary?.textContent).toBe(
      '“Test Dataset” is a dataset from Seller Co. The listing specifies csv format, 10 rows, CC-BY-4.0 as the licence, and free access.',
    );
    expect(container.querySelectorAll('p#listing-summary')).toHaveLength(1);
    expect(card.querySelector('h3')).toBeNull();
    const breadcrumb = page.getByRole('navigation');
    const title = page.getByRole('heading', {level: 1});
    const published = page.getByText('Published Jun 1, 2026');
    const views = page.getByText('1 views');
    for (const [first, second] of [[breadcrumb, title], [title, published], [published, views], [views, card]]) {
      expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  }
});

describe('fresh public payload transitions', () => {
  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    fetchListingAccessWindowDays.mockReset();
    buyButtonProps.mockClear();
  });

  it('renders changed and removed At a glance values without carrying over an earlier render', async () => {
    const {field, summary} = await import('@/tests/summaryFixture');

    document.body.innerHTML = await renderPage(makeListing({at_a_glance: summary}));
    let page = within(document.body);
    expect(page.getByRole('region', {name: 'At a glance'})).toBeTruthy();
    expect(page.getByText('One recorded sale', {exact: true})).toBeTruthy();
    expect(page.getByText('Spain', {exact: true})).toBeTruthy();

    const changed = {
      ...summary,
      row_meaning: field('One current inventory record', 'allai_generated'),
      spatial_coverage: field('Portugal'),
    };
    document.body.innerHTML = await renderPage(makeListing({at_a_glance: changed}));
    page = within(document.body);
    expect(page.getByRole('region', {name: 'At a glance'})).toBeTruthy();
    expect(page.getByText('One current inventory record', {exact: true})).toBeTruthy();
    expect(page.getByText('Portugal', {exact: true})).toBeTruthy();
    expect(page.queryByText('One recorded sale', {exact: true})).toBeNull();
    expect(page.queryByText('Spain', {exact: true})).toBeNull();

    document.body.innerHTML = await renderPage(makeListing({
      description: 'Description after source change.',
      short_description: 'Description after source change.',
      at_a_glance: null,
    }));
    page = within(document.body);
    expect(page.getByText('Description after source change.', {exact: true})).toBeTruthy();
    expect(page.getByRole('region', {name: 'At a glance'}).querySelector('p#listing-summary')).not.toBeNull();
    expect(page.queryByText('One recorded sale', {exact: true})).toBeNull();
    expect(page.queryByText('One current inventory record', {exact: true})).toBeNull();
    expect(fetchPublicListing).toHaveBeenCalledTimes(3);
    expect(fetchPublicListing.mock.calls).toEqual([
      ['test-dataset', null], ['test-dataset', null], ['test-dataset', null],
    ]);
  });

  it('adds enrichment to At a glance when a later render changes from absent to current', async () => {
    const {summary} = await import('@/tests/summaryFixture');

    document.body.innerHTML = await renderPage(makeListing({at_a_glance: null}));
    const initialCard = within(document.body).getByRole('region', {name: 'At a glance'});
    expect(initialCard.querySelector('p#listing-summary')).not.toBeNull();
    expect(within(initialCard).queryByText('One recorded sale', {exact: true})).toBeNull();

    document.body.innerHTML = await renderPage(makeListing({at_a_glance: summary}));
    const page = within(document.body);
    expect(page.getByRole('region', {name: 'At a glance'})).toBeTruthy();
    expect(page.getByText('One recorded sale', {exact: true})).toBeTruthy();
    expect(fetchPublicListing).toHaveBeenCalledTimes(2);
    expect(fetchPublicListing.mock.calls).toEqual([['test-dataset', null], ['test-dataset', null]]);
  });

  it('replaces scan findings on a later render of the same slug', async () => {
    const first = 'Scan findings withdrawn by seller on 2026-09-18';
    const second = 'Scan findings withdrawn by seller on 2026-09-20';

    document.body.innerHTML = await renderPage(makeListing({scan_findings: {
      publication_state: 'WITHDRAWN', withdrawn_at_utc: '2026-09-18T00:00:00Z', marker: first,
    }}));
    expect(within(document.body).getByText(first, {exact: true})).toBeTruthy();

    document.body.innerHTML = await renderPage(makeListing({scan_findings: {
      publication_state: 'WITHDRAWN', withdrawn_at_utc: '2026-09-20T00:00:00Z', marker: second,
    }}));
    const page = within(document.body);
    expect(page.getByText(second, {exact: true})).toBeTruthy();
    expect(page.queryByText(first, {exact: true})).toBeNull();
    expect(fetchPublicListing).toHaveBeenCalledTimes(2);
    expect(fetchPublicListing.mock.calls).toEqual([['test-dataset', null], ['test-dataset', null]]);
  });
});

it('renders the public listing page when legacy schema columns contain duplicates', async () => {
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  const html = await renderPage(makeListing({schema_summary: {
    columns: ['id', 'id'], column_count: 2, sample_types: {id: 'string'},
  }}));
  expect(html).toContain('Schema Information');
  expect(html.match(/>id<\/td>/g)).toHaveLength(2);
});

it.each([
  ['object', {length: 1, 0: 'id'}],
  ['string', 'id'],
  ['number', 7],
  ['null', null],
])('omits schema information when legacy schema columns are a non-array %s', async (_shape, columns) => {
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  const html = await renderPage(makeListing({
    row_count: null,
    schema_summary: {
      columns,
      column_count: 1,
      sample_types: {id: 'string'},
    } as never,
  }));
  expect(html).not.toContain('Schema Information');
});


describe('S1717 member_files and verification scope', () => {
  const scope = '7 data files scanned; 3 documentation files are not part of the data set';
  const sampleUrl = (index: number) => `/api/v1/public/listings/12345678-1234-4234-8234-123456789abc/sample/${index}`;

  async function memberFilesListing(route: 'local' | 'workspace'): Promise<ListingWithSamples> {
    const files = [
      { index: 0, key_basename: 'sales.csv', size: 1536, state: 'available' as const, url: sampleUrl(0) },
      { index: 1, key_basename: 'regions.json', size: 1048576, state: 'available' as const, url: sampleUrl(1) },
      { index: 2, key_basename: 'archive.csv', size: 0, state: 'unavailable' as const, url: sampleUrl(2) },
    ];
    if (route === 'local') {
      return makeListing({ sample_files: files.map(file => ({ ...file, binding: 'manifest' as const })) });
    }
    const { createHash } = await import('node:crypto');
    const rendered_html = '<html><body><h1>Approved member files</h1></body></html>';
    const sample_files = files.map((file, index) => ({ ...file, binding: index === 0 ? 'etag_md5' as const : 'size_only' as const }));
    return makeListing({
      sample_files,
      approved_presentation: {
        presentation_version: 'seller-listing-review-v2', rendered_html, sample_files,
        render_hash: createHash('sha256').update(rendered_html).digest('hex'),
      },
    });
  }

  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    fetchListingAccessWindowDays.mockReset();
    buyButtonProps.mockClear();
  });

  for (const route of ['local', 'workspace'] as const) {
    it(`renders the gateway file breakdown under scope on the ${route} page`, async () => {
      const listing = await memberFilesListing(route);
      listing.verification_scope = '3 of 4 table files scanned; 2 other files are not scanned; 1 skipped as an unsupported type';
      listing.file_breakdown = [
        { format: 'csv', count: 1, size_bytes: 1200 },
        { format: 'tsv', count: 1, size_bytes: 34 },
        { format: 'jsonl', count: 1, size_bytes: 56 },
        { format: 'parquet', count: 1, size_bytes: 78 },
        { format: 'other', count: 2, size_bytes: 4096 },
      ];
      document.body.innerHTML = await renderPage(listing);
      const breakdown = within(document.body).getByRole('region', { name: 'File breakdown' });
      expect(breakdown.previousElementSibling?.textContent).toBe(listing.verification_scope);
      const rows = within(breakdown).getAllByRole('listitem').map(row => row.textContent);
      expect(rows).toEqual(['CSV tables: 1 file · 1.2 KB', 'TSV tables: 1 file · 34 B', 'JSONL tables: 1 file · 56 B', 'PARQUET tables: 1 file · 78 B', 'Other files: 2 files · 4.1 KB']);
      expect(within(document.body).getAllByRole('region', { name: 'File breakdown' })).toHaveLength(1);
    });

    it(`renders an all-other-files breakdown without scope on the ${route} page`, async () => {
      const listing = await memberFilesListing(route);
      listing.verification_scope = null;
      listing.file_breakdown = [{ format: 'other', count: 1, size_bytes: 0 }];
      document.body.innerHTML = await renderPage(listing);
      const breakdown = within(document.body).getByRole('region', { name: 'File breakdown' });
      expect(breakdown.textContent).toContain('Other files: 1 file · 0 B');
      expect(breakdown.textContent).not.toMatch(/CSV|PARQUET|scanned/);
    });

    it(`keeps absent, null and empty file breakdowns identical on the ${route} page`, async () => {
      const listing = await memberFilesListing(route);
      const absent = await renderPage(listing);
      for (const file_breakdown of [null, []]) {
        expect(await renderPage({ ...listing, file_breakdown })).toBe(absent);
      }
    });

    it(`renders the three-file ${route} member_files fixture with named download links`, async () => {
      const html = await renderPage(await memberFilesListing(route));
      document.body.innerHTML = html;
      const block = within(document.body).getByRole('region', { name: 'Free sample: 3 files' });
      const sample = within(block);
      expect(sample.getAllByRole('listitem')).toHaveLength(3);
      expect(sample.getByText('Sample files are part of the purchased set and free to download.')).toBeTruthy();
      expect(sample.getByText('1.54 KB')).toBeTruthy();
      expect(sample.getByText('1.05 MB')).toBeTruthy();
      expect(sample.getByText('0 B')).toBeTruthy();
      // The visible filename is also the accessible link name, not a generic Download label.
      for (const [index, name] of ['sales.csv', 'regions.json'].entries()) {
        const link = sample.getByRole('link', { name });
        expect(link.textContent).toBe(name);
        expect(link.getAttribute('href')).toBe(sampleUrl(index));
        expect(link.hasAttribute('download')).toBe(true);
      }
      expect(sample.getAllByRole('link')).toHaveLength(2);
      expect(sample.getByText('archive.csv')).toBeTruthy();
      expect(sample.getByText('(sample unavailable)')).toBeTruthy();
      expect(sample.queryByRole('link', { name: 'archive.csv' })).toBeNull();
      expect(html).not.toContain(sampleUrl(2));
      if (route === 'local') {
        expect(sample.getAllByText('verified: part of the published dataset')).toHaveLength(3);
      } else {
        expect(sample.getByText('checksum-matched copy')).toBeTruthy();
        expect(sample.getAllByText('copy provided by the seller')).toHaveLength(2);
      }
    });

    it(`keeps ${route} null carriers byte-identical to absent carriers`, async () => {
      const listing = await memberFilesListing(route);
      delete listing.sample_files;
      if (listing.approved_presentation) listing.approved_presentation.sample_files = null;
      const absent = await renderPage(listing);
      listing.sample_files = null;
      listing.verification_scope = null;
      const html = await renderPage(listing);
      expect(html).toBe(absent);
      expect(html).not.toContain('free-sample-heading');
      expect(html).not.toContain('free to download');
      expect(html).not.toContain('documentation files are not part of the data set');
    });

    it(`renders the exact scope sentence beside ${route} scan findings`, async () => {
      const listing = await memberFilesListing(route);
      listing.verification_scope = scope;
      listing.scan_findings = {
        publication_state: 'WITHDRAWN', withdrawn_at_utc: '2026-09-17T00:00:00Z',
        marker: 'Scan findings withdrawn by seller on 2026-09-17',
      };
      document.body.innerHTML = await renderPage(listing);
      const sentence = within(document.body).getByText(scope, { exact: true });
      expect(sentence.previousElementSibling?.textContent).toBe('The seller can request a verified scan of this data.');
      expect(sentence.previousElementSibling?.previousElementSibling?.tagName).toBe('ASIDE');
      expect(sentence.previousElementSibling?.previousElementSibling?.textContent).toBe(listing.scan_findings.marker);
    });

    it(`ignores extra private sample metadata on the ${route} carrier`, async () => {
      const listing = await memberFilesListing(route);
      const files = listing.sample_files;
      const clean = await renderPage(listing);
      for (const file of files!) {
        Object.assign(file, {
          storage_key: 'PRIVATE_STORAGE_KEY', asset_id: 'PRIVATE_ASSET_ID',
          connection_id: 'PRIVATE_CONNECTION_ID', source_version: 'PRIVATE_SOURCE_VERSION',
          source_file_path: '/private/source.csv', credential: 'PRIVATE_CREDENTIAL',
        });
      }
      expect(await renderPage(listing)).toBe(clean);
    });
  }

  it('keeps the live Workspace sample on the pre-C4 null carrier', async () => {
    const listing = await memberFilesListing('workspace');
    listing.sample_files = null;
    expect(await renderPage(listing)).toContain(sampleUrl(0));
    listing.sample_files = [];
    expect(await renderPage(listing)).not.toContain(sampleUrl(0));
  });

  it('updates download labels, destinations and sample navigation on each return to the same buyer page', async () => {
    document.body.innerHTML = '';
    const original = await memberFilesListing('workspace');
    const [first, removed] = original.sample_files!;
    const replaced = {...first, key_basename: 'new-sales.csv'};
    const listingWire = (files: ListingWithSamples['sample_files']) => ({
      ...original, sample_files: files,
      approved_presentation: {...original.approved_presentation, sample_files: files ?? []},
    });
    const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    fetchBuyerSummary.mockImplementation(actual.fetchBuyerSummary);
    let completeRefresh!: (response: Response) => void;
    const refresh = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => {completeRefresh = resolve;}))
      .mockResolvedValueOnce(Response.json(listingWire([replaced])))
      .mockResolvedValueOnce(Response.json(listingWire([])));
    vi.stubGlobal('fetch', (url: string, options: RequestInit) => url.endsWith(`/public/listings/${original.slug}`)
      ? refresh(url, options) : Promise.resolve(new Response(null, {status: 404})));
    fetchPublicListing.mockResolvedValue(original);
    fetchListingVersions.mockResolvedValue([]);
    inquiry.showLink = true;
    const mounted = render(await ListingDetailPage({params: Promise.resolve({slug: original.slug})}));
    const expectLink = (filename: string, url: string) => {
      const link = screen.getByRole('link', {name: filename});
      expect(link.textContent).toBe(filename);
      expect(link.getAttribute('href')).toBe(url);
    };
    const restore = async () => {
      await act(async () => fireEvent(window, Object.assign(new Event('pageshow'), {persisted: true})));
    };
    try {
      expectLink(first.key_basename, first.url);
      expectLink(removed.key_basename, removed.url);
      expectLink('View sample', '#listing-sample-files');

      await restore();
      expectLink(removed.key_basename, removed.url);
      expectLink('View sample', '#listing-sample-files');
      await act(async () => completeRefresh(Response.json(listingWire([first]))));
      expect(screen.queryByRole('link', {name: removed.key_basename})).toBeNull();
      expect(mounted.container.querySelector(`a[href="${removed.url}"]`)).toBeNull();
      expectLink(first.key_basename, first.url);

      await restore();
      expect(screen.queryByRole('link', {name: first.key_basename})).toBeNull();
      expectLink(replaced.key_basename, first.url);
      expectLink('View sample', '#listing-sample-files');

      await restore();
      expect(screen.queryByRole('link', {name: replaced.key_basename})).toBeNull();
      expect(mounted.container.querySelector(`a[href="${replaced.url}"]`)).toBeNull();
      expectLink('View sample', '#listing-sample-preview');
      expect(refresh.mock.calls.filter(([url]) => url.endsWith(`/public/listings/${original.slug}`))).toHaveLength(3);
    } finally {
      cleanup();
      inquiry.showLink = false;
      fetchBuyerSummary.mockReset();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['middleware', []], ['direct', []], ['middleware', null], ['direct', undefined],
  ] as const)('shows removal on the first new %s read with current files %j', async (mode, files) => {
    const original = await memberFilesListing('workspace');
    const changed = {
      ...original, sample_files: files,
      approved_presentation: {...original.approved_presentation, sample_files: files === undefined ? original.sample_files : []},
    };
    vi.stubEnv('API_URL', 'https://backend.example');
    const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
    const response = vi.fn().mockImplementationOnce(async () => Response.json(original))
      .mockImplementation(async () => Response.json(changed));
    vi.stubGlobal('fetch', response);
    fetchPublicListing.mockImplementation(actual.fetchPublicListing);
    fetchListingVersions.mockResolvedValue([]);
    const params = Promise.resolve({slug: original.slug});
    const renderFresh = async () => {
      if (mode === 'middleware') {
        const result = await middleware(new NextRequest(`https://ai.market/listings/${original.slug}`),
          {waitUntil: vi.fn()} as unknown as NextFetchEvent);
        expect(result.headers.get('cache-control')).toBe('no-store');
        const snapshot = result.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`);
        expect(snapshot).toBeTruthy();
        vi.mocked(headers).mockResolvedValue(new Headers({[LISTING_DATA_HEADER]: snapshot!}));
        expect((await generateMetadata({params})).title).toBe(original.title);
      }
      return renderToStaticMarkup(await ListingDetailPage({params}));
    };
    try {
      expect(await renderFresh()).toContain(sampleUrl(0));
      const firstAfterRemoval = await renderFresh();
      expect(firstAfterRemoval).not.toContain(sampleUrl(0));
      expect(firstAfterRemoval).not.toContain('free-sample-heading');
      expect(response).toHaveBeenCalledTimes(2);
      for (const [, options] of response.mock.calls) expect(options.cache).toBe('no-store');
      expect(fetchPublicListing).toHaveBeenCalledTimes(mode === 'direct' ? 2 : 0);
    } finally {
      vi.mocked(headers).mockResolvedValue(new Headers());
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('renders scope without sample files or scan findings', async () => {
    const html = await renderPage(makeListing({ sample_files: null, scan_findings: null, verification_scope: scope }));
    expect(html).toContain(scope);
    expect(html).not.toContain('free-sample-heading');
  });
});

const standardLicence = {
  code: 'standard' as const,
  version: '1.1',
  params: { ai_training: true },
  summary: ['Standard summary'],
  full_text_url: '/licenses/standard/1.1/ai-training',
  download_url: '/licenses/standard/1.1/ai-training?download=1',
  sha256: 'a'.repeat(64),
  covenant_sha256: 'b'.repeat(64),
  rider_sha256: null,
};

it.each([
  ['bound', true],
  ['pending_seller_terms', false],
] as const)('shows one Standard licence disclosure and sets licensor visibility for %s', async (license_status, showLicensor) => {
  const html = await renderPage(makeListing({ license: standardLicence, license_status }));
  expect(html.match(/aria-label="Licence terms"/g)).toHaveLength(1);
  expect(html.includes('Licensor: verified seller via ai.market')).toBe(showLicensor);
  expect(html.includes('The licensor&#x27;s legal identity is recorded in the signed licence held by ai.market.')).toBe(showLicensor);
});

it.each([
  { description: 'no summary', summary: [] },
  { description: 'a summary that names the seller', summary: ['Synthetic Data Co. grants internal use of this dataset.'] },
])('shows field-specific licensor attribution for a custom licence with $description', async ({ summary }) => {
  const sha256 = 'a'.repeat(64);
  const license = {
    code: 'custom' as const,
    version: '1.0',
    params: { ai_training: true },
    summary,
    full_text_url: `/licenses/custom/${sha256}`,
    download_url: `/licenses/custom/${sha256}?download=1`,
    sha256,
    covenant_sha256: 'b'.repeat(64),
    rider_sha256: 'c'.repeat(64),
  };
  const html = await renderPage(makeListing({ license }));
  expect(html).toContain('Licensor: verified seller via ai.market');
  expect(html).toContain('The licensor&#x27;s legal identity is recorded in the signed licence held by ai.market.');
  expect(html).toContain('In your licence record, the seller field refers to the seller by order number.');
});

it('uses the same UTC Published date in the header and version card near midnight',async()=>{
 const timestamp='2026-09-27T23:30:00Z';
 const html=await renderPage(makeListing({published_at:timestamp}),[{version_id:'v1',version_label:'v1',published_at:timestamp,object_count:1,total_size_bytes:1024,status:'active'}]);
 expect(html.match(/Published Sep 27, 2026/g)).toHaveLength(2);
});

it('renders the backend description instead of parsing buyer Markdown',async()=>{
  const buyer=document.createElement('div');
  buyer.innerHTML=await renderPage(makeListing({description:'🫨*! sales@acme*.io',description_html:'<p>Backend <strong>description</strong></p>'}));
  expect(buyer.querySelector('[dir="auto"]')?.innerHTML).toBe('<p>Backend <strong>description</strong></p>');
});

it.each([undefined,null,'<script>bad</script>'])('renders escaped pre-wrap buyer text for unavailable or invalid backend HTML: %s',async description_html=>{
  const source='🫨*! sales@acme*.io\n<script>literal</script> **literal**';
  const buyer=document.createElement('div');
  buyer.innerHTML=await renderPage(makeListing({description:source,description_html}));
  const description=buyer.querySelector('[dir="auto"]');
  expect(description?.textContent).toBe(source);
  expect(description?.classList.contains('whitespace-pre-wrap')).toBe(true);
  expect(description?.querySelector('script, strong')).toBeNull();
});

it('renders all normalized listing detail tags in a wrapping row of single-line pills', async () => {
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  const longTag = 'Glucose outcomes for Type 2 diabetes in a long-term virtual cohort';
  const tags = [` GLP-1\r\nsemaglutide; Diabetes   Mellitus,${longTag}\n`, 'diabetes mellitus', 'Follow-up'];
  const buyer = document.createElement('div');
  buyer.innerHTML = await renderPage(makeListing({ tags }));
  const pills = [...buyer.querySelectorAll<HTMLSpanElement>('span.truncate[title]')];
  expect(pills.map(pill => pill.title)).toEqual(['GLP-1', 'semaglutide', 'Diabetes Mellitus', longTag, 'Follow-up']);
  for (const pill of pills) {
    expect(pill.textContent).toBe(pill.title);
    expect([...pill.classList]).toEqual(expect.arrayContaining(['whitespace-nowrap', 'max-w-[200px]']));
    expect(pill.parentElement?.classList.contains('flex-wrap')).toBe(true);
  }
  expect(buyer.querySelector('span[title$="more tags"]')).toBeNull();
});

it('renders human category labels for primary, secondary and unknown categories', async () => {
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  document.body.innerHTML = await renderPage(makeListing({
    category: 'technology-web',
    secondary_categories: ['ai-machine-learning', 'consumer-retail', 'future-category'],
  }));
  const page = within(document.body);
  for (const label of ['Technology & Web', 'AI & Machine Learning', 'Consumer & Retail', 'Future category']) {
    expect(page.getByText(label, {exact: true})).toBeTruthy();
  }
  expect(document.body.textContent).not.toMatch(/technology-web|ai-machine-learning|consumer-retail|future-category/);
});

it('renders 14,140,000,000 bytes identically in every public listing size display', async () => {
  const {field, summary} = await import('@/tests/summaryFixture');
  fetchPublicListing.mockReset(); fetchListingVersions.mockReset();
  const bytes = 14_140_000_000;
  document.body.innerHTML = await renderPage(makeListing({
    at_a_glance: {...summary, size_bytes: field(bytes)},
    sample_files: [{index: 0, key_basename: 'large.csv', size: bytes, binding: 'manifest', state: 'available', url: '/sample/0'}],
    file_breakdown: [{format: 'csv', count: 1, size_bytes: bytes}],
  }), [{version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: bytes, status: 'active'}]);
  const page = within(document.body);
  expect(within(page.getByRole('region', {name: 'At a glance'})).getByText('14.14 GB', {exact: true})).toBeTruthy();
  expect(page.getByTestId('version-v1').textContent).toContain('14.14 GB');
  expect(within(page.getByRole('region', {name: 'Free sample: 1 files'})).getByText('14.14 GB', {exact: true})).toBeTruthy();
  expect(page.getByRole('region', {name: 'File breakdown'}).textContent).toContain('14.14 GB');
  expect(document.querySelector('#listing-summary')?.textContent).toContain('14.14 GB');
  expect(document.body.textContent?.match(/14\.14 GB/g)).toHaveLength(5);
});


describe('Public listing purchase controls', () => {
  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    buyButtonProps.mockClear();
    usdcRequestProps.mockClear();
  });

  it.each([false, true])('keeps Buy without a USDC request at $10,000 with version panel=%s', async (versioned) => {
    const listing = makeListing({ pricing: { price: 10000, pricing_type: 'one_time', subscription_price_monthly: null } });
    const versions: ListingVersion[] = versioned ? [{ version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100, status: 'active' }] : [];
    fetchListingAccessWindowDays.mockResolvedValue(30);
    const html = await renderPage(listing, versions);
    expect(html).toContain('>Buy</button>');
    expect(html).toContain('$10,000.00');
    expect(buyButtonProps).toHaveBeenCalledOnce();
    expect(buyButtonProps.mock.calls[0][0]).toMatchObject({ listingId: listing.id, slug: listing.slug, price: 10000, pricingType: 'one_time', disabledReason: undefined });
    if (versioned) expect(html).toContain('Download window: 30 days after purchase.');
    expect(usdcRequestProps).not.toHaveBeenCalled();
  });

  it.each(['listing_publication_unavailable', 'workspace_sales_paused'])('omits the request for hold %s', async (purchase_hold_reason) => {
    await renderPage(makeListing({ purchase_hold_reason, pricing: { price: 10000, pricing_type: 'one_time', subscription_price_monthly: null } }));
    expect(usdcRequestProps).not.toHaveBeenCalled();
  });

  it.each([false, true])('disables new purchases despite a stale purchasable flag with version panel=%s', async versioned => {
    const listing = makeListing({ purchasable: true, purchase_hold_reason: 'listing_publication_unavailable' });
    const versions: ListingVersion[] = versioned ? [{ version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100, status: 'active' }] : [];
    await renderPage(listing, versions);
    expect(buyButtonProps).toHaveBeenCalledOnce();
    expect(buyButtonProps.mock.calls[0][0].disabledReason).toBe('This listing is currently unavailable for new purchases.');
  });

  it.each([false, true])('passes an invalid structured licence through checkout with version panel=%s', async versioned => {
    const listing = makeListing({license: {code: 'standard', params: {ai_use_mode: 'ai_evaluation_only'}} as ListingDetail['license']});
    const versions: ListingVersion[] = versioned ? [{ version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100, status: 'active' }] : [];
    await renderPage(listing, versions);
    expect(buyButtonProps).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      licenseDetails: null, disabledReason: 'The current licence could not be verified.',
    }));
  });

  it('omits the request while seller terms are pending', async () => {
    await renderPage(makeListing({ license_status: 'pending_seller_terms', pricing: { price: 10000, pricing_type: 'one_time', subscription_price_monthly: null } }));
    expect(usdcRequestProps).not.toHaveBeenCalled();
    expect(buyButtonProps).not.toHaveBeenCalled();
  });

  it('omits the request when an approved offer hides the purchase panel', async () => {
    const { createHash } = await import('node:crypto');
    const rendered_html = '<html><body>Approved listing</body></html>';
    await renderPage(makeListing({
      purchasable: false,
      pricing: { price: 10000, pricing_type: 'one_time', subscription_price_monthly: null },
      approved_presentation: {
        presentation_version: 'seller-listing-review-v2', rendered_html,
        render_hash: createHash('sha256').update(rendered_html).digest('hex'),
      },
    }));
    expect(usdcRequestProps).not.toHaveBeenCalled();
    expect(buyButtonProps).not.toHaveBeenCalled();
  });
});

describe('Enterprise Wire / Escrow.com placement on the public listing', () => {
  const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
  const LABEL = 'Request Enterprise Wire / Escrow.com';
  const id = '11111111-1111-4111-8111-111111111111';
  const oneTime = (price: number) => ({ price, pricing_type: 'one_time', subscription_price_monthly: null });
  const eligible = (overrides: Record<string, unknown> = {}) => makeListing({
    id, is_accessible_for_free: false, free: false, buyer_approval_required: false, fulfillment_type: 'file_download',
    pricing: oneTime(10000), ...overrides,
  } as Partial<ListingWithSamples>);
  const activeVersion: ListingVersion = { version_id: 'v2', version_label: 'v2', published_at: '2026-07-01T00:00:00Z', object_count: 1, total_size_bytes: 100, status: 'active' };
  const oldVersion: ListingVersion = { version_id: 'v1', version_label: 'v1', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 100, status: 'superseded' };

  beforeEach(() => {
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
    buyButtonProps.mockClear();
    usdcRequestProps.mockClear();
    enterpriseRequestProps.mockClear();
    fetchListingAccessWindowDays.mockResolvedValue(30);
    vi.stubEnv(FLAG, 'true');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, 'false', 'TRUE'])('mounts nothing with the build switch %s', async (value) => {
    vi.stubEnv(FLAG, value);
    const html = await renderPage(eligible());
    expect(enterpriseRequestProps).not.toHaveBeenCalled();
    expect(html).not.toContain(LABEL);
    expect(usdcRequestProps).not.toHaveBeenCalled();
  });

  it.each([false, true])('mounts only the enterprise request with the listing and canonical slug, versions=%s', async (versioned) => {
    const listing = eligible();
    const html = await renderPage(listing, versioned ? [activeVersion, oldVersion] : []);
    expect(enterpriseRequestProps).toHaveBeenCalledExactlyOnceWith({ listingId: id, slug: listing.slug });
    expect(html.split(LABEL)).toHaveLength(2);
    expect(usdcRequestProps).not.toHaveBeenCalled();
    expect(html.indexOf(LABEL)).toBeGreaterThan(html.indexOf('>Buy</button>'));
  });

  it('carries no historical version from a deep link: the server reviews the active version', async () => {
    const listing = eligible();
    fetchPublicListing.mockResolvedValueOnce(listing);
    fetchListingVersions.mockResolvedValueOnce([activeVersion, oldVersion]);
    const element = await ListingDetailPage({
      params: Promise.resolve({ slug: listing.slug }), searchParams: Promise.resolve({ version: 'v1' }),
    });
    renderToStaticMarkup(element);
    expect(buyButtonProps.mock.calls[0][0]).toMatchObject({ disabledReason: 'This version has been superseded and is shown for provenance only.' });
    expect(enterpriseRequestProps).toHaveBeenCalledExactlyOnceWith({ listingId: id, slug: listing.slug });
  });

  it.each([
    ['a publication hold', { purchase_hold_reason: 'listing_publication_unavailable' }],
    ['paused Workspace sales', { purchase_hold_reason: 'workspace_sales_paused' }],
    ['pending seller terms', { license_status: 'pending_seller_terms' }],
    ['an unverified licence', { license: { code: 'standard', params: { ai_use_mode: 'ai_evaluation_only' } } }],
    ['an unavailable purchase panel', { purchasable: false }],
    ['a price below $10,000', { pricing: oneTime(9999.99) }],
    ['a fractional-cent price', { pricing: oneTime(10000.001) }],
    ['a subscription', { pricing: { price: 10000, pricing_type: 'subscription', subscription_price_monthly: 10000 } }],
    ['a non-USD price', { pricing: { ...oneTime(10000), currency: 'EUR' } }],
    ['buyer approval', { buyer_approval_required: true }],
    ['a test listing', { is_test: true }],
    ['a test seller', { seller_is_test: true }],
    ['free access', { is_accessible_for_free: true }],
    ['a covered projection', { public_fields: { price: 10000 } }],
    ['a non-UUID listing id', { id: 'listing-1' }],
  ])('omits the control for %s', async (_label, overrides) => {
    await renderPage(eligible(overrides));
    expect(enterpriseRequestProps).not.toHaveBeenCalled();
  });

  it('omits the control for synthetic harness traffic', async () => {
    vi.mocked(headers).mockResolvedValueOnce(new Headers({ 'user-agent': 'Mozilla/5.0 ai-market-e2e-harness' }));
    await renderPage(eligible());
    expect(enterpriseRequestProps).not.toHaveBeenCalled();
    expect(usdcRequestProps).not.toHaveBeenCalled();
  });
});

describe('S1922 actual current public rendering',()=>{
  it.each([0,1,2])('renders the current label for backend correction template %s without an evidence preview',async index=>{
    const {default:wire}=await import('@/tests/fixtures/s1922-backend-wire.json');
    const c=wire.public[index].corrected;
    const html=await renderPage(makeListing({id:c.listing_id,approved_presentation:c as ListingDetail['approved_presentation'],license:c.license_label,
      license_display:{license_label:c.license_label,provenance:c.provenance,correction_id:c.correction_id,correction_digest:c.correction_digest}} as Partial<ListingWithSamples>));
    const container=document.createElement('div');container.innerHTML=html;
    expect(container.textContent).toContain(CORRECTION_NOTICE_BUYER);
    expect(container.querySelector('details')).toBeNull();
    expect(container.textContent?.split(CORRECTION_NOTICE_BUYER)).toHaveLength(2);
    expect(container.querySelector('iframe')).toBeNull();
    expect(within(container).queryByText('Original seller-approved listing evidence')).toBeNull();
  });
  it('refuses partial or foreign corrections before rendering the page',async()=>{
    const {default:wire}=await import('@/tests/fixtures/s1922-backend-wire.json');
    const c=wire.public[2].corrected;
    for(const approved of [{...c,correction_digest:undefined},{...c,listing_id:'ffffffff-ffff-ffff-ffff-ffffffffffff'},{...c,rendered_html:'unsafe'}]){
      await expect(renderPage(makeListing({id:c.listing_id,approved_presentation:approved as ListingDetail['approved_presentation']}))).rejects.toThrow();
    }
  });
});

it('emits actual backend current JSON-LD alongside unchanged original summary evidence',async()=>{
 const {default:wire}=await import('@/tests/fixtures/s1922-backend-wire.json');
 const fixture=wire.public[2],c=fixture.corrected;
 const before=JSON.stringify(fixture.at_a_glance);
 const html=await renderPage(makeListing({id:c.listing_id,approved_presentation:c as ListingDetail['approved_presentation'],license:c.license_label,
   license_display:fixture.license_display,jsonld:fixture.jsonld,at_a_glance:fixture.at_a_glance} as Partial<ListingWithSamples>));
 const jsonld=JSON.parse(extractJsonLdScripts(html)[0]);
 expect(jsonld.license.name).toBe('ai.market Standard Data Licence v1.1');
 expect(jsonld.additionalProperty).toContainEqual(expect.objectContaining({name:'Licence display provenance',value:'Platform-corrected licence display; original seller approval retained',propertyID:c.correction_digest}));
 expect(fixture.at_a_glance.license.value).toBe('ai.market Standard Data Licence v1.0');
 expect(JSON.stringify(fixture.at_a_glance)).toBe(before);
 const container=document.createElement('div');container.innerHTML=html;
 const glance=within(container).getByRole('region',{name:'At a glance'});
 expect(glance.textContent).toContain('ai.market Standard Data Licence v1.1');
 expect(glance.textContent).toContain(CORRECTION_NOTICE_BUYER);
 expect(glance.textContent).not.toContain('v1.0');
 expect(glance.textContent).not.toContain('provided by the seller');
 expect(within(container).queryByText('Licensor: verified seller via ai.market')).toBeNull();
});

describe('C4 Documentation page integration', () => {
  afterEach(() => fetchPublicListingDocuments.mockReset().mockResolvedValue([]));
  it('places documentation directly after the legacy description and reads it by listing ID', async () => {
    fetchPublicListingDocuments.mockResolvedValue([documentFixture()]);
    document.body.innerHTML = await renderPage(makeListing());
    const docs = within(document.body).getByRole('region', {name: 'Documentation'});
    expect(docs.previousElementSibling?.textContent).toBe('Visible dataset description.');
    expect(docs.querySelector('strong')?.textContent).toBe('RENDER');
    expect(fetchPublicListingDocuments).toHaveBeenLastCalledWith('listing-1');
  });
  it.each(['seller-listing-review-v2', 'seller-listing-review-v3'] as const)('places documentation after the approved %s description', async presentation_version => {
    const {createHash} = await import('node:crypto');
    const rendered_html = '<html><body><h1>Approved presentation</h1></body></html>';
    fetchPublicListingDocuments.mockResolvedValue([documentFixture()]);
    document.body.innerHTML = await renderPage(makeListing({approved_presentation: {
      presentation_version, rendered_html, render_hash: createHash('sha256').update(rendered_html).digest('hex'),
      approved_display_html: '<p>Approved description</p>', presentation_display_version: 'approved-display-v1',
    }}));
    const docs = within(document.body).getByRole('region', {name: 'Documentation'});
    expect(docs.previousElementSibling?.textContent).toBe('Approved description');
    expect(docs.querySelector('iframe')).toBeNull();
  });
  it('keeps the legacy no-documents page unchanged', async () => {
    document.body.innerHTML = await renderPage(makeListing());
    expect(within(document.body).queryByRole('region', {name: 'Documentation'})).toBeNull();
  });
});

it('shows the corrected licence in At a glance for an 801f3189-shaped public payload', async () => {
  // Synthetic correction identifiers; the wire shape mirrors the reported listing.
  const {default: fixture} = await import('@/tests/fixtures/s1931-listing-license-display.json');
  const before = JSON.stringify(fixture);
  const html = await renderPage(makeListing(fixture as Partial<ListingWithSamples>));
  const container = document.createElement('div'); container.innerHTML = html;
  expect(container.querySelector('meta[name="ai-market:licence-display-provenance"]')?.getAttribute('content')).toBe(CORRECTION_NOTICE);
  const glance = within(container).getByRole('region', {name: 'At a glance'});
  expect(glance.textContent).toContain('ai.market Standard Data Licence v1.1');
  expect(glance.textContent).toContain(CORRECTION_NOTICE_BUYER);
  expect(glance.textContent).not.toContain('v1.0');
  expect(glance.textContent).not.toContain('provided by the seller');
  expect(JSON.stringify(fixture)).toBe(before);
});


describe('S1950 approved description display', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([false, true].flatMap(noindex =>
    [false, true].flatMap(displayHtml =>
      [false, true].flatMap(jsonLdEnabled =>
        [false, true].map(jsonLdPresent => ({noindex, displayHtml, jsonLdEnabled, jsonLdPresent}))))))(
    'carries observer provenance outside buyer text: %j', async ({noindex, displayHtml, jsonLdEnabled, jsonLdPresent}) => {
      vi.stubEnv('NEXT_PUBLIC_ENABLE_DATASET_JSONLD', String(jsonLdEnabled));
      vi.resetModules();
      const {default: Page} = await import('./page');
      const {default: wire} = await import('@/tests/fixtures/s1922-backend-wire.json');
      const fixture = wire.public[2];
      for (const corrected of [true, false]) {
        const listing = makeListing({
          id: fixture.corrected.listing_id, noindex,
          jsonld: jsonLdPresent ? (corrected ? fixture.jsonld : makeListing().jsonld) : null,
          approved_presentation: {
            ...(corrected ? fixture.corrected : fixture.original),
            ...(displayHtml ? {approved_display_html: '<p>Approved description</p>', presentation_display_version: 'approved-display-v1'} : {}),
          } as ListingDetail['approved_presentation'],
          ...(corrected ? {license: fixture.corrected.license_label, license_display: fixture.license_display as ListingDetail['license_display']} : {}),
        });
        fetchPublicListing.mockResolvedValueOnce(listing);
        fetchListingVersions.mockResolvedValueOnce([]);
        const html = renderToStaticMarkup(await Page({params: Promise.resolve({slug: listing.slug})}));
        const container = document.createElement('div'); container.innerHTML = html;
        const marker = container.querySelector('meta[name="ai-market:licence-display-provenance"]');
        if (corrected) {
          expect(html).toContain(CORRECTION_NOTICE);
          expect(marker?.getAttribute('content')).toBe(CORRECTION_NOTICE);
          expect(marker?.getAttribute('data-correction-digest')).toBe(fixture.license_display.correction_digest);
        } else {
          expect(html).not.toContain(CORRECTION_NOTICE);
          expect(marker).toBeNull();
        }
        expect(extractJsonLdScripts(html)).toHaveLength(jsonLdEnabled && jsonLdPresent && !noindex ? 1 : 0);
        container.querySelectorAll('script').forEach(script => script.remove());
        expect(container.textContent).not.toContain(CORRECTION_NOTICE);
        expect(container.querySelector('h1') == null).toBe(!displayHtml);
      }
    });

  it.each([false, true])('renders the formatted listing without seller-approved evidence (corrected: %s)', async corrected => {
    const {default: wire} = await import('@/tests/fixtures/s1922-backend-wire.json');
    const fixture = wire.public[2];
    const presentation = corrected ? fixture.corrected : fixture.original;
    const approved_display_html = '<h2>Coverage</h2><p>Approved <strong>description</strong>.</p><ul><li>First region</li><li>Second region</li></ul><ol><li>First step</li></ol>';
    const listing = makeListing({
      id: fixture.corrected.listing_id,
      approved_presentation: {...presentation, approved_display_html, presentation_display_version: 'approved-display-v1'} as ListingDetail['approved_presentation'],
      ...(corrected ? {license: fixture.corrected.license_label, license_display: fixture.license_display as ListingDetail['license_display']} : {}),
    });
    const container = document.createElement('div');
    container.innerHTML = await renderPage(listing);
    const description = container.querySelector('.prose.prose-sm');
    expect(description?.querySelector('h2')?.textContent).toBe('Coverage');
    expect(description?.querySelectorAll('ul li')).toHaveLength(2);
    expect(description?.querySelector('ol li')?.textContent).toBe('First step');
    expect(description?.firstElementChild?.className).not.toContain('whitespace-pre-wrap');
    const page = within(container);
    const heading = page.getByRole('heading', {level: 1, name: listing.title});
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(heading.closest('details')).toBeNull();
    expect(page.getByText('Business').closest('details')).toBeNull();
    expect(page.getByText('test').closest('details')).toBeNull();
    expect(page.queryByText('Original seller-approved version')).toBeNull();
    expect(page.queryByText('Original seller-approved listing evidence')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent?.split(CORRECTION_NOTICE_BUYER)).toHaveLength(corrected ? 2 : 1);
  });

  it('keeps invalid display markup out of the DOM using the existing validated fallback', async () => {
    const {default: wire} = await import('@/tests/fixtures/s1922-backend-wire.json');
    const container = document.createElement('div');
    container.innerHTML = await renderPage(makeListing({approved_presentation: {
      ...wire.public[2].original, approved_display_html: '<img src=x onerror=alert(1)>', presentation_display_version: 'approved-display-v1',
    } as ListingDetail['approved_presentation']}));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.prose')?.textContent).toBe('Visible dataset description.');
  });
});

describe('the public listing details link offered when listing Q&A has ended or is unavailable', () => {
  const sampleFile = {index: 0, key_basename: 'sample.csv', size: 12, state: 'available' as const,
    url: 'https://sample.example/sample.csv'};
  const cases = (['columns', 'none'] as const).flatMap(schema => (['technical', 'pdf', 'none'] as const).flatMap(docs =>
    (['files', 'none'] as const).flatMap(sample => (['plain', 'approved without display HTML'] as const)
      .map(route => ({schema, docs, sample, route})))));

  beforeEach(() => {
    inquiry.showEmptyStateLinks = true;
    fetchPublicListing.mockReset();
    fetchListingVersions.mockReset();
  });
  afterEach(() => {
    inquiry.showEmptyStateLinks = false;
    fetchPublicListingDocuments.mockReset().mockResolvedValue([]);
    document.body.innerHTML = '';
  });

  it.each(cases)('always has a target on the rendered page: schema $schema, documents $docs, sample $sample, $route',
    async ({schema, docs, sample, route}) => {
      const {createHash} = await import('node:crypto');
      const rendered_html = '<html><body><h1>Approved listing</h1></body></html>';
      const approvedFiles = sample === 'files' ? [{...sampleFile, binding: 'etag_md5' as const}] : [];
      const listing = makeListing({
        schema_summary: schema === 'columns' ? {columns: ['region'], column_count: 1, sample_types: {region: 'string'}} : null,
        row_count: schema === 'columns' ? 10 : null,
        sample_files: route === 'plain' ? (sample === 'files' ? [{...sampleFile, binding: 'manifest' as const}] : []) : approvedFiles,
        ...(route === 'approved without display HTML' && {approved_presentation: {
          presentation_version: 'seller-listing-review-v2', rendered_html, sample_files: approvedFiles,
          render_hash: createHash('sha256').update(rendered_html).digest('hex'),
        }}),
      });
      fetchPublicListingDocuments.mockResolvedValue(docs === 'none' ? [] : [documentFixture(docs === 'pdf' ? 'data_sheet_pdf' : 'technical_markdown')]);
      document.body.innerHTML = await renderPage(listing);

      const offered = document.querySelector('[data-qa-empty-state-links]')!;
      const links = [...offered.querySelectorAll('a')];
      const details = within(offered as HTMLElement).getByRole('link', {name: 'Read the public listing details'});
      expect(links[0]).toBe(details);
      expect(details.getAttribute('href')).toBe('#listing-details');
      // The target is always rendered, focusable for the link, and offset below the sticky site header.
      const target = document.getElementById('listing-details')!;
      expect(target).not.toBeNull();
      expect(document.querySelectorAll('#listing-details')).toHaveLength(1);
      expect(target.getAttribute('tabindex')).toBe('-1');
      expect(target.className.split(' ')).toContain('scroll-mt-24');
      expect(target.textContent).toContain('Published');
      // Present even when the approved presentation hides the title heading.
      expect(target.querySelector('h1')?.textContent).toBe(route === 'plain' ? 'Test Dataset' : undefined);
      // Every other offered link points at a section that exists, or is hidden while its section is absent.
      for (const link of links.slice(1)) {
        const id = link.getAttribute('href')!.slice(1);
        if (document.getElementById(id) === null) expect(link.className.split(' ')).toContain('hidden');
      }
      if (schema === 'none' && docs === 'none' && sample === 'none') {
        expect(links.filter(link => !link.className.split(' ').includes('hidden'))).toEqual([details]);
      }
    });

  it('moves keyboard focus to the details when the link is followed', async () => {
    fetchPublicListingDocuments.mockResolvedValue([]);
    document.body.innerHTML = await renderPage(makeListing({schema_summary: null, row_count: null, sample_files: []}));
    const {ListingDetailsLink} = await import('@/components/ListingSellerQuestion');
    const {anonymousAllAIResources} = await import('@/lib/i18n/anonymous-allai');
    const host = document.createElement('div');
    document.body.append(host);
    const {getByRole, unmount} = render(<ListingDetailsLink copy={anonymousAllAIResources('en').listingRecovery} />, {container: host});
    const link = getByRole('link', {name: 'Read the public listing details'});
    link.focus();
    fireEvent.click(link);
    expect(document.activeElement).toBe(document.getElementById('listing-details'));
    unmount();
  });
});
