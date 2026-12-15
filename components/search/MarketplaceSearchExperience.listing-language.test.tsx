// @vitest-environment jsdom

import { useMemo, useSyncExternalStore } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BrowseListingsPage from '@/app/listings/page';
import SearchPage from '@/app/search/page';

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
  mock.locale = 'en';
  mock.get.mockReset().mockImplementation(fixtureResponse);
});
afterEach(() => {
  cleanup();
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
    expect(screen.getByRole('link', { name: `${title} See listing for availability Consumer & retail` })).toBeTruthy();
  }
  const verifiedLabel = path.startsWith('/search') ? 'See listing for availability' : 'Free';
  expect(screen.getByRole('link', { name: `Verified retail source ${verifiedLabel} Consumer & retail` })).toBeTruthy();
  expect(screen.queryByText('$0.00')).toBeNull();
  expect(fetchCatalogue).not.toHaveBeenCalled();
});

it('shares bounded catalogue pages and uses confirmed availability and pricing for legacy zero-price cards', async () => {
  const rows = [
    { id: 'held', title: 'Held retail dataset' },
    { id: 'missing-reference', title: 'Retail source with missing details' },
    { id: 'free-reference', title: 'Verified retail source' },
    { id: 'paid', title: 'Paid retail dataset' },
    { id: 'free', title: 'Free retail dataset' },
    { id: 'unmatched', title: 'Unmatched retail dataset' },
  ].map(row => ({ ...row, slug: row.id, category: 'consumer-retail', price: 0 }));
  mock.get.mockImplementation((url, options) => url === '/listings/' ? { data: rows } : fixtureResponse(url, options));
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
