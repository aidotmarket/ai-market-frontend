// @vitest-environment jsdom

import { useMemo, useSyncExternalStore } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BrowseListingsPage from '@/app/listings/page';
import SearchPage from '@/app/search/page';
import type { FacetInfo, ReviewedCatalogListing } from '@/types';

const mock = vi.hoisted(() => ({ get: vi.fn(), locale: 'en' }));
vi.mock('@/api/client', async original => ({ ...await original<typeof import('@/api/client')>(), api: { get: mock.get } }));
vi.mock('@/app/listings/AllListingsIndex', () => ({ default: () => null, loadAllListingsIndex: async () => null }));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAILocale: () => mock.locale }));
vi.mock('next/navigation', () => {
  function go(url: string, method: 'pushState' | 'replaceState') {
    window.history[method](null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  const subscribe = (update: () => void) => {
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  };
  return {
    usePathname: () => window.location.pathname,
    useRouter: () => ({ push: (url: string) => go(url,'pushState'), replace: (url: string) => go(url,'replaceState') }),
    useSearchParams: () => {
      const search = useSyncExternalStore(subscribe, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

const listings = [
  { id: 'es-copy', title: 'Datos de ventas', listing_language: 'es', dataset_language: 'en', price: 600 },
  { id: 'en-copy', title: 'Retail data', listing_language: 'en', dataset_language: 'es', price: 15 },
  { id: 'unknown-copy', title: 'Legacy inventory', dataset_language: 'es', price: 20 },
].map(listing => ({ ...listing, slug: listing.id, category: 'finance', data_format: 'csv', fulfillment_type: 'reference' }));

function fixtureResponse(path: string, options?: {params?: {listing_language?: string}}) {
  const language = options?.params?.listing_language;
  const items = listings.filter(item => !language || item.listing_language === language);
  const facets = { categories: { finance: items.length }, price: { min: items[0]?.price ?? 0, max: items[0]?.price ?? 0 } };
  if (path === '/search/facets') return { data: facets };
  if (path === '/listings/') return { data: items };
  return { data: { results: items, total: items.length, has_more: false, facets: { categories: {}, price: { min: 0, max: 0 } } } };
}

async function setup(path: string) {
  window.history.replaceState(null, '', path);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = path.startsWith('/search') ? SearchPage : BrowseListingsPage;
  const tree = async () => {
    const route = await page({ searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search))) });
    return <QueryClientProvider client={client}>{route}</QueryClientProvider>;
  };
  const view = render(await tree());
  return { client, rerender: async () => view.rerender(await tree()) };
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'false');
  mock.locale = 'en';
  mock.get.mockReset().mockImplementation(fixtureResponse);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('hides the price range when the language filter returns zero listings', async () => {
  await setup('/listings?listing_language=zh-Hans');

  expect(await screen.findByText('0 results')).toBeTruthy();
  await waitFor(() => expect(mock.get).toHaveBeenCalledWith('/search/facets', { params: { listing_language: 'zh-Hans' } }));
  expect(screen.queryByText(/Marketplace range/)).toBeNull();
  expect(screen.getByRole('group', { name: 'Price range' })).toBeTruthy();
});

const publicReference = {
  label: 'Access data', publisher: 'Public agency', url: 'https://data.example.org/data',
  license_url: 'https://data.example.org/license', metadata_url: 'https://data.example.org/metadata',
};
const referenceProjection = { fulfillment_type: 'reference', purchase_hold_reason: 'public_source_reference', purchasable: false };

it.each(['/listings?category=consumer-retail', '/search?q=retail'])('uses publication and verified reference availability at %s', async path => {
  const rows = [
    { id: 'held', title: 'Held retail dataset', purchasable: true, purchase_hold_reason: 'listing_publication_unavailable' },
    { id: 'missing-reference', title: 'Retail source with missing details', ...referenceProjection },
    { id: 'malformed-reference', title: 'Retail source with malformed details', ...referenceProjection, public_reference: { ...publicReference, url: 'http://data.example.org/data' } },
    { id: 'conflicting-hold', title: 'Held retail source', ...referenceProjection, public_reference: publicReference, purchase_hold_reason: 'listing_publication_unavailable' },
    { id: 'free-reference', title: 'Verified retail source', ...referenceProjection, public_reference: publicReference },
  ].map(row => ({ ...row, slug: row.id, category: 'consumer-retail', price: 0 }));
  mock.get.mockImplementation((url, options) => {
    if (url === '/listings/') return { data: rows };
    if (url === '/search/listings') {
      const results = rows.map(row => ({ ...row, fulfillment_type: undefined }));
      return { data: { results, total: results.length, has_more: false } };
    }
    return fixtureResponse(url, options);
  });
  const fetchCatalogue = vi.fn();
  vi.stubGlobal('fetch', fetchCatalogue);

  await setup(path);

  expect(await screen.findByRole('link', { name: /Held retail dataset Unavailable for purchase/ })).toBeTruthy();
  for (const title of ['Retail source with missing details', 'Retail source with malformed details', 'Held retail source']) {
    expect(screen.getByRole('link', { name: `${title} See listing for availability Consumer & Retail` })).toBeTruthy();
  }
  const verifiedLabel = path.startsWith('/search') ? 'See listing for availability' : 'Free';
  expect(screen.getByRole('link', { name: `Verified retail source ${verifiedLabel} Indexed public sourceSource: Public agency Consumer & Retail` })).toBeTruthy();
  expect(screen.queryByText('$0.00')).toBeNull();
  expect(fetchCatalogue).not.toHaveBeenCalled();
});

it.each(['false', 'true'])('shares bounded catalogue pages for legacy zero-price cards with curation flag %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', flag);
  const rows = [
    { id: 'held', title: 'Held retail dataset' },
    { id: 'missing-reference', title: 'Retail source with missing details' },
    { id: 'free-reference', title: 'Verified retail source' },
    { id: 'paid', title: 'Paid retail dataset' },
    { id: 'free', title: 'Free retail dataset' },
    { id: 'unmatched', title: 'Unmatched retail dataset' },
  ].map(row => ({ ...row, slug: row.id, category: 'consumer-retail', price: 0 }));
  mock.get.mockImplementation((url, options) => url === '/listings/'
    ? { data: flag === 'true' ? { items: rows, total: rows.length, facets: catalogFacets } : rows }
    : fixtureResponse(url, options));
  const fetchCatalogue = vi.fn(async (url: string) => {
    const secondPage = new URL(url, 'http://localhost').searchParams.get('page') === '2';
    const items = secondPage ? [
      { ...rows[3], purchasable: true, pricing: { price: 25 } },
      { ...rows[4], purchasable: true, pricing: { price: 0 } },
    ] : [
      { ...rows[0], purchasable: true, purchase_hold_reason: 'listing_publication_unavailable', pricing: { price: 0 } },
      { ...rows[1], ...referenceProjection, pricing: { price: 0 } },
      { ...rows[2], ...referenceProjection, pricing: { price: 0 }, public_reference: publicReference },
    ];
    return Response.json({ items, pagination: { has_next: true } });
  });
  vi.stubGlobal('fetch', fetchCatalogue);

  await setup('/listings?category=consumer-retail');

  const held = await screen.findByRole('link', { name: /Held retail dataset Unavailable for purchase/ });
  expect(held.textContent).not.toContain('$0.00');
  expect(screen.getByRole('link', { name: /Retail source with missing details See listing for availability/ })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Verified retail source Free/ })).toBeTruthy();
  const paid = await screen.findByRole('link', { name: /Paid retail dataset \$25\.00/ });
  expect(paid.textContent).not.toContain('$0.00');
  const free = await screen.findByRole('link', { name: /Free retail dataset \$0\.00/ });
  expect(free.getAttribute('href')).toBe('/listings/free');
  expect(screen.getByRole('link', { name: /Unmatched retail dataset See listing for availability/ })).toBeTruthy();
  expect(fetchCatalogue).toHaveBeenCalledTimes(2);
  for (const page of [1, 2]) {
    const request = new URL(fetchCatalogue.mock.calls[page - 1][0], 'http://localhost');
    expect(request.searchParams.getAll('fulfillment_type')).toEqual(['ai_queryable', 'file_download', 'reference']);
    expect(fetchCatalogue).toHaveBeenNthCalledWith(page,
      expect.stringContaining(`/api/v1/public/listings?page=${page}&per_page=50&category=consumer-retail`),
      expect.objectContaining({ cache: 'no-store' }),
    );
  }
});

it('restores listing-language URLs, translates the label, and keeps copy and dataset language separate', async () => {
  const view = await setup('/listings');
  expect(await screen.findByText('Legacy inventory')).toBeTruthy();
  expect(mock.get).toHaveBeenCalledWith('/search/facets');
  const select = screen.getByLabelText('Original listing language');
  fireEvent.change(select, { target: { value: 'es' } });
  expect(await screen.findByText('Datos de ventas')).toBeTruthy();
  expect(screen.queryByText('Legacy inventory')).toBeNull();
  expect(screen.queryByText('Retail data')).toBeNull();
  expect(window.location.search).toBe('?listing_language=es');
  expect(mock.get).toHaveBeenCalledWith('/search/facets', { params: { listing_language: 'es' } });

  mock.locale = 'zh-Hans';
  await view.rerender();
  expect((screen.getByLabelText('商品原始语言') as HTMLSelectElement).value).toBe('es');
  expect(screen.getByText('Datos de ventas')).toBeTruthy();
  fireEvent.change(select, { target: { value: 'en' } });
  expect(await screen.findByText('Retail data')).toBeTruthy();
  expect(screen.queryByText('Datos de ventas')).toBeNull();

  act(() => window.history.back());
  await waitFor(() => expect((select as HTMLSelectElement).value).toBe('es'));
  expect(await screen.findByText('Datos de ventas')).toBeTruthy();
  act(() => window.history.forward());
  await waitFor(() => expect((select as HTMLSelectElement).value).toBe('en'));
  expect(await screen.findByText('Retail data')).toBeTruthy();

  expect(view.client.getQueryCache().findAll({queryKey:['marketplace-results']})).toHaveLength(3);
  expect(view.client.getQueryCache().findAll({queryKey:['marketplace-category-facets']})).toHaveLength(3);
});

it.each(['/listings', '/search?q=retail'])('follows opaque tokens through empty pages at %s', async path => {
  const semantic = path.startsWith('/search');
  const endpoint = semantic ? '/search/listings' : '/listings/';
  const initialOffset = semantic ? 'offset' : 'skip';
  const page = (rows: typeof listings, cursor?: string) => semantic
    ? { data: { results: rows, total: rows.length, has_more: !!cursor, next_cursor: cursor } }
    : { data: rows, headers: cursor ? { 'x-listing-continuation': cursor } : {} };
  mock.get.mockImplementation((url, options) => {
    if (url !== endpoint) return fixtureResponse(url,options);
    const cursor = options.params.cursor;
    return cursor === 'opaque+/2=' ? page([listings[0]]) : page([], cursor ? 'opaque+/2=' : 'opaque+/1=');
  });
  await setup(`${path}${semantic ? '&' : '?'}listing_language=es&category=finance&min_price=5&max_price=700`);
  expect(await screen.findByText('No matching data loaded yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name:'Load more'}));
  await waitFor(() => expect(mock.get.mock.calls.filter(([url]) => url === endpoint)).toHaveLength(2));
  fireEvent.click(await screen.findByRole('button', {name:'Load more'}));
  expect(await screen.findByText('Datos de ventas')).toBeTruthy();
  expect(screen.getByText(/reached the end/)).toBeTruthy();
  const calls = mock.get.mock.calls.filter(([url]) => url === endpoint).map(([,options]) => options.params);
  expect(calls.map(params => params.cursor)).toEqual([undefined, 'opaque+/1=', 'opaque+/2=']);
  expect(calls[0][initialOffset]).toBe(0);
  expect(calls.slice(1).every(params => !(initialOffset in params))).toBe(true);
  for (const params of calls) expect(params).toMatchObject({listing_language:'es', category:'finance', min_price:5, max_price:700, limit:12});
  expect(mock.get.mock.calls.filter(([url]) => url === '/search/facets')).toEqual([
    ['/search/facets', {params: {listing_language:'es'}}],
  ]);
  expect(screen.getByText('Marketplace range: $600.00 to $600.00')).toBeTruthy();
});

const refusal = (status: number, detail: string, headers = {}) => ({ isAxiosError: true, response: { status, data: { detail }, headers } });

it.each([
  ['repeat', 'Results stopped advancing', 'Restart results'],
  ['missing', 'Results stopped advancing', 'Restart results'],
  ['expired', 'This results page expired', 'Restart results'],
  ['unavailable', 'More results are temporarily unavailable', 'Retry'],
])('recovers visibly from %s continuation', async (mode, message, action) => {
  let failed = false;
  mock.get.mockImplementation((url, options) => {
    if (url !== '/search/listings') return fixtureResponse(url, options);
    if (!options.params.cursor) return {data:{results:[], total:0, has_more:true, next_cursor:'opaque'}};
    if (failed) return {data:{results:[listings[1]],total:1,has_more:false}};
    failed = true;
    if (mode === 'expired') throw refusal(422,'invalid_or_expired_listing_continuation');
    if (mode === 'unavailable') throw refusal(503,'listing_continuation_unavailable');
    return {data:{results:[],total:0,has_more:true,next_cursor:mode === 'repeat' ? 'opaque' : null}};
  });
  await setup('/search?q=recovery&listing_language=en');
  fireEvent.click(await screen.findByRole('button',{name:'Load more'}));
  expect(await screen.findByText(new RegExp(message))).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:action}));
  if (mode !== 'unavailable') fireEvent.click(await screen.findByRole('button',{name:'Load more'}));
  expect(await screen.findByText('Retail data')).toBeTruthy();
});

it('honors Retry-After on load more and isolates the language cooldown', async () => {
  mock.get.mockImplementation((url, options) => {
    if (url !== '/search/listings') return fixtureResponse(url, options);
    if (options.params.cursor) throw refusal(429,'rate limited',{'retry-after':'30'});
    if (options.params.listing_language === 'es') return {data:{results:[],total:0,has_more:true,next_cursor:'limited'}};
    return fixtureResponse(url,options);
  });
  await setup('/search?q=rate&listing_language=es');
  fireEvent.click(await screen.findByRole('button',{name:'Load more'}));
  await screen.findByText('Too many searches. Try again in a moment.');
  expect((screen.getByRole('button',{name:'Retry'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Original listing language'),{target:{value:'en'}});
  expect(await screen.findByText('Retail data')).toBeTruthy();
  expect(screen.queryByText(/Too many searches/)).toBeNull();
});

const catalogFacets = {
  categories: { finance: 19, 'healthcare-life-sciences': 7 },
  formats: { json: 19, parquet: 11 },
  price: { min: 12, max: 900, avg: 210 },
};
const reviewed = {
  id: 'reviewed', slug: 'reviewed', canonical_url: 'https://ai.market/listings/reviewed',
  presentation_version: 'seller-listing-review-v3-authority-vector-v1',
  inventory_version: 'public-surface-inventory-v2',
  public_fields: {
    title: 'Reviewed retail archive', description: 'Approved coverage', category: 'finance',
    price: '180.00', tags: 'retail, sales, , retail, history, fourth, hidden tag', formats_available: ['json', 'parquet'],
  },
  rendered_html: '<p>Approved coverage</p>', render_hash: 'fixture',
} satisfies ReviewedCatalogListing;
const legacyJson = { ...listings[1], data_format: 'json', created_at: '2026-12-01', purchasable: true };
const laterJson = { ...listings[2], data_format: 'json', created_at: '2026-12-15', purchasable: true };

function catalogResponse(
  path: string, rows: (ReviewedCatalogListing | typeof legacyJson)[], cursor?: string, total = 19,
  facets: FacetInfo = catalogFacets,
) {
  if (path === '/search/facets') throw new Error('Unexpected legacy inventory request');
  const headers = cursor ? { 'x-listing-continuation': cursor } : {};
  return path === '/listings/'
    ? { data: { items: rows, total, facets }, headers }
    : { data: { results: rows, total, facets, has_more: !!cursor, match_state: 'direct_matches' }, headers };
}

it.each([
  ['/listings?data_type=%20JsOn%20', '/listings/', 'Curated', 'skip', {}],
  ['/search?q=retail&data_type=%20JsOn%20&listing_language=en', '/search/listings', 'Relevance', 'offset', { q: 'retail', listing_language: 'en' }],
])('uses server order, totals and facets with v2 at %s', async (path, endpoint, sortLabel, offsetName, extraFilters) => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  mock.get.mockImplementation((url, { params }) => params.cursor
    ? catalogResponse(url, [laterJson], 'v2.more', 18)
    : catalogResponse(url, [reviewed, legacyJson], 'v2.opaque+/=')); // Search also exposes the token in next_cursor.

  await setup(path);
  expect(await screen.findByText('19 results filtered to JSON')).toBeTruthy();
  expect(screen.getByRole('option', { name: sortLabel, selected: true })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'JSON (19)', selected: true })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'PARQUET (11)' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Healthcare & Life Sciences (7)' })).toBeTruthy();
  expect(screen.getByText('Marketplace range: $12.00 to $900.00')).toBeTruthy();
  expect(screen.queryByText('Counts reflect loaded results only')).toBeNull();
  const card = screen.getByRole('link', { name: /Reviewed retail archive \$180\.00/ });
  expect(card.getAttribute('href')).toBe('/listings/reviewed');
  for (const chip of ['retail', 'sales', 'history', 'fourth', '+1', 'json', 'parquet']) {
    expect(within(card).getByText(chip)).toBeTruthy();
  }
  expect(within(card).queryByText('hidden tag')).toBeNull();
  expect(screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent)).toEqual([
    'Reviewed retail archive', 'Retail data',
  ]);
  expect(mock.get).toHaveBeenCalledTimes(1);
  const params = { ...extraFilters, sort: 'relevance', data_type: 'json', pagination: 'cursor_v2', limit: 12 };
  expect(mock.get).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({
    params: expect.objectContaining({ ...params, [offsetName]: 0 }),
  }));
  expect(mock.get.mock.lastCall?.[1].params).not.toHaveProperty('fulfillment_type');

  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('18 results filtered to JSON')).toBeTruthy();
  expect(screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent)).toEqual([
    'Reviewed retail archive', 'Retail data', 'Legacy inventory',
  ]);
  expect(mock.get).toHaveBeenCalledTimes(2);
  expect(mock.get).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({
    params: expect.objectContaining({ ...params, cursor: 'v2.opaque+/=' }),
  }));
  expect(mock.get.mock.lastCall?.[1].params).not.toHaveProperty(offsetName);
});

it('uses the availability label for reviewed zero and empty prices', async () => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  const rows = ['0.00', ''].map((price, index) => ({
    ...reviewed, id: `reviewed-${index}`, slug: `reviewed-${index}`,
    public_fields: { ...reviewed.public_fields, title: `Reviewed archive ${index}`, price },
  }));
  mock.get.mockImplementation(url => catalogResponse(url, rows, undefined, rows.length));
  const fetchCatalogue = vi.fn();
  vi.stubGlobal('fetch', fetchCatalogue);

  await setup('/listings');
  expect(await screen.findAllByText('See listing for availability')).toHaveLength(2);
  expect(fetchCatalogue).not.toHaveBeenCalled();
});

it.each(['/listings?data_type=csv&sort=price-asc', '/search?q=retail&data_type=csv&sort=price-asc'])(
  'keeps legacy requests and local ordering and format filtering with the flag off at %s', async path => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'false');
    const rows = [listings[0], legacyJson, { ...listings[1], tags: ['legacy', 'array tag'] }];
    mock.get.mockImplementation((url, options) => {
      if (url === '/search/facets') return fixtureResponse(url, options);
      return url === '/listings/' ? { data: rows }
        : { data: { results: rows, total: rows.length, has_more: false, match_state: 'direct_matches' } };
    });

    await setup(path);
    expect(await screen.findByText('2 results filtered to CSV')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent)).toEqual(['Retail data', 'Datos de ventas']);
    const card = screen.getByRole('link', { name: /Retail data \$15\.00/ });
    expect(within(card).getByText('array tag')).toBeTruthy();
    expect(within(card).getByText('csv')).toBeTruthy();
    expect(screen.getByText('Counts reflect loaded results only')).toBeTruthy();
    const request = mock.get.mock.calls.find(([url]) => url !== '/search/facets')?.[1].params;
    expect(request.fulfillment_type).toEqual(['ai_queryable', 'file_download', 'reference']);
    for (const field of ['sort', 'data_type', 'pagination']) expect(request).not.toHaveProperty(field);
    expect(mock.get).toHaveBeenCalledWith('/search/facets');
  },
);

it.each([
  ['/listings?sort=price_asc', 'price-asc'],
  ['/search?q=retail&sort=price_desc', 'price-desc'],
])('normalizes the sort alias in %s', async (path, sort) => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  mock.get.mockImplementation(url => catalogResponse(url, [reviewed]));
  await setup(path);
  expect(await screen.findByText('Reviewed retail archive')).toBeTruthy();
  expect((screen.getByLabelText('Sort') as HTMLSelectElement).value).toBe(sort);
  expect(mock.get.mock.lastCall?.[1].params.sort).toBe(sort);
});

it('submits one canonical category for merged public facets', async () => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  const facets = {...catalogFacets, categories: {
    'healthcare-life-sciences': 2, 'Healthcare & Life Sciences': 3, 'Life Sciences / Structural Biology': 4,
  }};
  mock.get.mockImplementation(url => catalogResponse(url, [reviewed], undefined, 1, facets));
  await setup('/listings');
  const category = screen.getByLabelText('Category');
  const option = await within(category).findByRole('option', {name: 'Healthcare & Life Sciences (9)'}) as HTMLOptionElement;
  expect(within(category).getAllByRole('option')).toHaveLength(2);
  fireEvent.change(category, {target: {value: option.value}});
  await waitFor(() => expect(mock.get.mock.lastCall?.[1].params.category).toBe('healthcare-life-sciences'));
});

it('shows contextual facets once loaded and omits the pending counts', async () => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  let resolveResponse!: (page: ReturnType<typeof catalogResponse>) => void;
  mock.get.mockImplementation(() => new Promise(resolve => { resolveResponse = resolve; }));
  await setup('/listings?category=finance&data_type=json');
  const category = within(screen.getByLabelText('Category'));
  const format = within(screen.getByLabelText('Data type'));
  expect(category.getByRole('option', { name: 'Finance', selected: true })).toBeTruthy();
  expect(format.getByRole('option', { name: 'JSON', selected: true })).toBeTruthy();

  resolveResponse(catalogResponse('/listings/', [legacyJson], undefined, 1, {
    categories: { finance: 1 },
    formats: { json: 1 },
    price: { min: 15, max: 15, avg: 15 },
  }));
  expect(await category.findByRole('option', { name: 'Finance (1)', selected: true })).toBeTruthy();
  expect(format.getByRole('option', { name: 'JSON (1)', selected: true })).toBeTruthy();
  expect(category.getAllByRole('option')).toHaveLength(2);
  expect(format.getAllByRole('option')).toHaveLength(2);
});

it('starts at page one on sort and format changes, including when returning to an earlier filter', async () => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  mock.get.mockImplementation((url, { params }) => params.cursor
    ? catalogResponse(url, [laterJson])
    : catalogResponse(url, [reviewed], 'v2.page-two'));
  await setup('/listings?page=3&per_page=12&offset=24&cursor=old');
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Legacy inventory')).toBeTruthy();

  fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'price-asc' } });
  await screen.findByRole('button', { name: 'Load more' });
  expect(window.location.search).toBe('?sort=price-asc');
  expect(screen.queryByText('Legacy inventory')).toBeNull();

  fireEvent.change(screen.getByLabelText('Data type'), { target: { value: 'parquet' } });
  await screen.findByRole('button', { name: 'Load more' });
  expect(window.location.search).toBe('?sort=price-asc&data_type=parquet');

  fireEvent.change(screen.getByLabelText('Data type'), { target: { value: '' } });
  await screen.findByRole('button', { name: 'Load more' });
  fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'relevance' } });
  await screen.findByRole('button', { name: 'Load more' });
  expect(screen.queryByText('Legacy inventory')).toBeNull();
  expect(mock.get.mock.calls.map(([, { params }]) => [params.sort, params.data_type, params.skip, params.cursor])).toEqual([
    ['relevance', undefined, 0, undefined],
    ['relevance', undefined, undefined, 'v2.page-two'],
    ['price-asc', undefined, 0, undefined],
    ['price-asc', 'parquet', 0, undefined],
    ['price-asc', undefined, 0, undefined],
    ['relevance', undefined, 0, undefined],
  ]);
});

it.each([
  ['/listings?', 'skip'],
  ['/search?q=retail&', 'offset'],
])('discards all loaded pages and restarts automatically after the exact 422 at %s', async (route, offsetName) => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  let resolveRestart!: (page: ReturnType<typeof catalogResponse>) => void;
  const restart = new Promise<ReturnType<typeof catalogResponse>>(resolve => { resolveRestart = resolve; });
  let pageOneReads = 0;
  mock.get.mockImplementation((url, { params }) => {
    if (params.cursor === 'v2.expired') throw refusal(422, 'invalid_or_expired_listing_continuation');
    if (params.cursor === 'v2.second') return catalogResponse(url, [legacyJson], 'v2.expired');
    if (++pageOneReads === 1) return catalogResponse(url, [reviewed], 'v2.second');
    return restart;
  });
  const { client } = await setup(`${route}sort=newest&data_type=json&listing_language=en&category=finance&min_price=10`);
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Retail data')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(pageOneReads).toBe(2));
  expect(screen.queryByText('Reviewed retail archive')).toBeNull();
  expect(screen.queryByText('Retail data')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restart results' })).toBeNull();
  const requests = mock.get.mock.calls.map(([, { params }]) => params);
  expect(requests.map(params => params.cursor)).toEqual([undefined, 'v2.second', 'v2.expired', undefined]);
  expect(requests[3]).toEqual(requests[0]);
  expect(requests[3]).toMatchObject({
    [offsetName]: 0, sort: 'newest', data_type: 'json', listing_language: 'en', category: 'finance',
    min_price: 10, limit: 12, pagination: 'cursor_v2',
  });
  const endpoint = mock.get.mock.lastCall?.[0];
  resolveRestart(catalogResponse(endpoint, [laterJson], undefined, 1));
  expect(await screen.findByText('Legacy inventory')).toBeTruthy();
  expect(screen.getByText('1 result filtered to JSON')).toBeTruthy();
  expect(client.getQueriesData<{ pageParams: unknown[] }>({ queryKey: ['marketplace-results'] })[0][1]?.pageParams).toEqual([0]);
});

it.each([
  [422, 'another_validation_error'],
  [503, 'invalid_or_expired_listing_continuation'],
])('keeps pages for unrelated continuation failures (%s, %s)', async (status, detail) => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  mock.get.mockImplementation((url, { params }) => {
    if (params.cursor) throw refusal(status, detail);
    return catalogResponse(url, [reviewed], 'v2.second');
  });
  await setup('/listings');
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(mock.get).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Reviewed retail archive')).toBeTruthy();
});

it('stops automatic restart attempts when page one keeps returning the exact 422', async () => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  let initialRequest = true;
  mock.get.mockImplementation(url => {
    if (initialRequest) {
      initialRequest = false;
      return catalogResponse(url, [reviewed], 'v2.expired');
    }
    throw refusal(422, 'invalid_or_expired_listing_continuation');
  });

  await setup('/listings?sort=newest');
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('button', { name: 'Restart results' }, { timeout: 3000 })).toBeTruthy();
  expect(screen.getByText('This results page expired. Restart to load current results.')).toBeTruthy();
  expect(screen.queryByText('Reviewed retail archive')).toBeNull();
  const requests = mock.get.mock.calls.map(([, { params }]) => params);
  expect(requests.map(params => params.cursor)).toEqual([undefined, 'v2.expired', undefined, undefined]);
  expect(requests.slice(2)).toEqual([requests[0], requests[0]]);
});
