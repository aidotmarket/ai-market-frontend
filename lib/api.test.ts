import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchBuyerSummary, fetchDataRequest, fetchDataRequests, fetchPublicListing, fetchPublicListingDocuments, fetchPublicListings, fetchFeaturedFeed, fetchListingVersions, fetchListingAccessWindowDays, fetchShareMetadata } from './api';
import {documentFixture} from '@/tests/listingDocumentsFixture';

describe('public listing document freshness', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reads published documents uncached and drops withdrawn or identity-hidden documents on the next read', async () => {
    const documents = [documentFixture(), documentFixture('data_sheet_pdf')];
    const fetch = vi.fn().mockResolvedValueOnce({ok: true, json: async () => documents}).mockResolvedValueOnce({ok: true, json: async () => []});
    vi.stubGlobal('fetch', fetch);
    expect(await fetchPublicListingDocuments('listing id')).toEqual(documents);
    expect(await fetchPublicListingDocuments('listing id')).toEqual([]);
    for (const [url, options] of fetch.mock.calls) {
      expect(url).toContain('/api/v1/public/listings/listing%20id/documents');
      expect(options).toEqual({cache: 'no-store'});
    }
  });
  it.each([404, 410, 503])('omits documents on an unavailable %i response', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: false, status}));
    expect(await fetchPublicListingDocuments('listing')).toEqual([]);
  });
});

describe('fetchPublicListing', () => {
  it.each([404, 410, 451])('keeps a public listing HTTP %i distinct', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {status})));
    try {
      await expect(fetchPublicListing('listing')).rejects.toMatchObject({status});
    } finally {
      vi.unstubAllGlobals();
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('bypasses the Next data cache for the mutable public scan projection', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ id: 'listing-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await fetchPublicListing('mutable listing');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/public/listings/mutable%20listing'),
      { cache: 'no-store' },
    );
  });
});

describe('public data request freshness', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses fresh list reads with pagination and does not reuse a withdrawn public result', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ items: [{ slug: 'request-1' }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ items: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    const params = { page: 2, per_page: 20, category: 'healthcare', search: 'claims & costs' };
    expect((await fetchDataRequests(params)).items).toHaveLength(1);
    expect((await fetchDataRequests(params)).items).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toContain('/api/v1/data-requests?page=2&per_page=20&category=healthcare&search=claims+%26+costs');
      expect(options).toEqual({ cache: 'no-store', signal: expect.any(AbortSignal) });
    }
  });

  it('returns null on a later private or withdrawn detail response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ slug: 'request-1' }) })
      .mockResolvedValueOnce({ ok: false, status: 410 });
    vi.stubGlobal('fetch', fetchMock);

    expect((await fetchDataRequest('request-1'))?.slug).toBe('request-1');
    expect(await fetchDataRequest('request-1')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/v1/data-requests/request-1'), { cache: 'no-store' });
  });
});


describe('share metadata identity freshness', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a subsequent opt-out without reusing the previous identity or revalidation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ og: { 'og:title': 'Synthetic Co' } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ og: { 'og:title': 'ai.market Seller' } }) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchShareMetadata('same code')).toMatchObject({ status: 'published', data: { og: { 'og:title': 'Synthetic Co' } } });
    expect(await fetchShareMetadata('same code')).toMatchObject({ status: 'published', data: { og: { 'og:title': 'ai.market Seller' } } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toContain('/public/share/same%20code');
      expect(options).toEqual({ cache: 'no-store' });
    }
  });
  it.each([404, 410, 503])('preserves share status behavior for HTTP %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status }));
    expect(await fetchShareMetadata('fixture')).toEqual({ status: status === 503 ? 'error' : 'gone' });
  });
  it('preserves the error state on a failed share read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    expect(await fetchShareMetadata('fixture')).toEqual({ status: 'error' });
  });
});

describe('narrow homepage mutable projection reads', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('distinguishes an unavailable version lookup from a listing with no version rows', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json([], { status: 503 }))
      .mockResolvedValueOnce(Response.json({ versions: [] }))
      .mockResolvedValueOnce(Response.json([{ status: 'active' }]))
      .mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchListingVersions('ordinary')).resolves.toBeNull();
    await expect(fetchListingVersions('ordinary')).resolves.toBeNull();
    await expect(fetchListingVersions('ordinary')).resolves.toBeNull();
    await expect(fetchListingVersions('ordinary')).resolves.toEqual([]);
  });
  it('fetches mutable projections without caching', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ok: true, json: async () => ({items: []})});
    vi.stubGlobal('fetch', fetchMock);
    await fetchPublicListings({page: 2, per_page: 4, category: 'Business', sort: 'newest'});
    await fetchFeaturedFeed({locale: 'en', currency: 'USD', limit: 4});
    await fetchListingVersions('ordinary');
    await fetchShareMetadata('ordinary');
    await fetchListingAccessWindowDays('ordinary');
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringContaining('/public/listings?page=2&per_page=4&category=Business&sort=newest'), {cache: 'no-store'});
    expect(fetchMock).toHaveBeenNthCalledWith(2, expect.stringContaining('/public/featured-listings?locale=en&currency=USD&limit=4'), {cache: 'no-store'});
    expect(fetchMock).toHaveBeenNthCalledWith(3, expect.stringContaining('/listings/ordinary/versions'), {cache: 'no-store'});
    expect(fetchMock).toHaveBeenNthCalledWith(4, expect.stringContaining('/public/share/ordinary'), {cache: 'no-store'});
    expect(fetchMock).toHaveBeenNthCalledWith(5, expect.stringContaining('/api/v1/listings/ordinary'), {cache: 'no-store'});
  });
});

it('validates actual correction bytes and adjacent identity before detail and metadata consumers receive them',async()=>{
 const {default:wire}=await import('@/tests/fixtures/s1922-backend-wire.json');
 const c=wire.public[2].corrected;
 const listing={id:c.listing_id,approved_presentation:c,license:c.license_label,license_display:{license_label:c.license_label,provenance:c.provenance,correction_id:c.correction_id,correction_digest:c.correction_digest}};
 const fetchMock=vi.fn().mockResolvedValue({ok:true,json:async()=>listing});vi.stubGlobal('fetch',fetchMock);
 expect(await fetchPublicListing('synthetic')).toEqual(listing);
 expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('/public/listings/synthetic'),{cache:'no-store'});
 fetchMock.mockResolvedValue({ok:true,json:async()=>({...listing,approved_presentation:{...c,rendered_html:'tampered'}})});
 await expect(fetchPublicListing('synthetic')).rejects.toThrow();
 vi.unstubAllGlobals();
});

describe('buyer summary display refresh', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('retains the current correction beside the unchanged original summary', async () => {
    const {default: fixture} = await import('@/tests/fixtures/s1931-listing-license-display.json');
    const before = JSON.stringify(fixture);
    const fetch = vi.fn().mockResolvedValue({ok: true, json: async () => fixture});
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const display = await fetchBuyerSummary(fixture.slug, controller.signal);
    expect(display).toEqual({at_a_glance: fixture.at_a_glance, license_display: fixture.license_display});
    expect(display.at_a_glance?.license?.value).toBe('ai.market Standard Data Licence v1.0');
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/api/v1/public/listings/${fixture.slug}`), {
      cache: 'no-store', credentials: 'omit', signal: controller.signal,
    });
    expect(JSON.stringify(fixture)).toBe(before);
  });
  it('returns no correction when the public payload has none', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: true, json: async () => ({})}));
    expect(await fetchBuyerSummary('listing', new AbortController().signal)).toEqual({at_a_glance: null, license_display: null});
  });
});
