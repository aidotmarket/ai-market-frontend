// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketplaceRateLimitError } from '@/api/marketplaceRateLimit';
import type { ListingListItem, SearchResponse, SearchResultItem } from '@/types';
import FindDataPage from '@/app/find-data/page';
import SearchPage from '@/app/search/page';
import BrowseListingsPage from '@/app/listings/page';

vi.mock('@/app/listings/AllListingsIndex', () => ({ default: () => null, loadAllListingsIndex: async () => null }));

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  permanentRedirect: vi.fn((url: string) => { throw new Error(url); }),
  pathname: '/listings',
  useSearchListings: vi.fn(),
  searchParams: new URLSearchParams('category=finance'),
  facetQuery: {
    data: { healthcare: 2 } as Record<string, number> | undefined,
    isError: false,
  },
}));

vi.mock('next/navigation', () => ({
  permanentRedirect: mocks.permanentRedirect,
  usePathname: () => mocks.pathname,
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('@/hooks/useSearchListings', () => ({
  useSearchListings: mocks.useSearchListings,
}));

vi.mock('@/hooks/useMarketplaceCategoryFacets', () => ({
  useMarketplaceCategoryFacets: () => mocks.facetQuery,
}));

vi.mock('@/components/search/SearchForm', () => ({
  SearchForm: () => <div data-testid="search-form" />,
}));

vi.mock('@/components/search/MarketplaceListingCard', () => ({
  MarketplaceListingCard: ({ listing }: { listing: { id: string } }) => (
    <div data-testid="listing-card" data-listing-id={listing.id} />
  ),
}));

import { MarketplaceSearchExperience } from './MarketplaceSearchExperience';

beforeEach(() => {
  // These fixtures exercise local filtering and inventory facets on the legacy route.
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'false');
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.permanentRedirect.mockClear();
  mocks.pathname = '/listings';
  mocks.searchParams = new URLSearchParams('category=finance');
  mocks.facetQuery.data = { healthcare: 2 };
  mocks.facetQuery.isError = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  mocks.useSearchListings.mockReset();
});

describe('MarketplaceSearchExperience', () => {
  describe('search match states', () => {
    const listing = { id: 'weather', price: 10, data_format: 'csv' };

    function renderSearch(q: string, matchState: SearchResponse['match_state'], options = {}) {
      mocks.pathname = '/search';
      mocks.searchParams.set('q', q);
      mocks.useSearchListings.mockReturnValue({
        items: [listing], facets: null, total: 1, semanticMode: true, matchState,
        isLoading: false, isError: false, error: null, hasNextPage: false,
        isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
        ...options,
      });
      return render(<MarketplaceSearchExperience mode="search" />);
    }

    it('shows marketplace price bounds in listing card currency format', () => {
      renderSearch('weather', 'direct_matches', { facets: { price: { min: 0, max: 60000 } } });

      expect(screen.getByText('Marketplace range: $0.00 to $60,000.00')).toBeTruthy();
    });

    it('offers a correction and request links above other marketplace datasets while preserving active filters', () => {
      const filters = { category: 'science', min_price: '5', max_price: '30', data_type: 'csv', sort: 'price-asc' };
      mocks.searchParams = new URLSearchParams({ ...filters, page: '2', per_page: '12', offset: '12' });
      const view = renderSearch('climte data', 'suggestions_only', { suggestedQuery: 'climate data' });

      expect(screen.getByText('No exact matches for "climte data"')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href')).toBe('/requests/new#q=climte%20data');
      expect(screen.getByRole('link', { name: 'Browse data requests' }).getAttribute('href')).toBe('/requests');
      expect(screen.getByRole('heading', { name: 'Other datasets in the marketplace' })).toBeTruthy();
      expect(screen.queryByText(/\d+ (result|suggestion)/)).toBeNull();
      expect(mocks.replace).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Did you mean "climate data"?' }));
      expect(mocks.replace).toHaveBeenCalledTimes(1);
      const url = new URL(mocks.replace.mock.calls[0][0], 'https://ai.market');
      expect(url.pathname).toBe('/search');
      expect(Object.fromEntries(url.searchParams)).toEqual({ ...filters, q: 'climate data' });

      mocks.searchParams = url.searchParams;
      view.rerender(<MarketplaceSearchExperience mode="search" />);
      expect(mocks.useSearchListings).toHaveBeenLastCalledWith({ q: 'climate data', category: 'environmental-climate', minPrice: 5, maxPrice: 30, dataType: 'csv' });
      expect(screen.getByText('No exact matches for "climate data"')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Other datasets in the marketplace' })).toBeTruthy();
    });

    it('places the no-match summary before other marketplace datasets without a query correction', () => {
      renderSearch('historical weather', 'suggestions_only', { total: 17 });

      const banner = screen.getByText('No exact matches for "historical weather"');
      const heading = screen.getByRole('heading', { name: 'Other datasets in the marketplace' });
      const card = screen.getByTestId('listing-card');
      expect(banner.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(heading.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByText(/\d+ (result|suggestion)/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Did you mean/ })).toBeNull();
    });

    it('offers request and catalog recovery when no datasets match', () => {
      renderSearch('precipitation', 'no_matches', { items: [], total: 0 });

      expect(screen.getByText('No exact matches for "precipitation"')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href')).toBe('/requests/new#q=precipitation');
      expect(screen.getByRole('link', { name: 'Browse data requests' }).getAttribute('href')).toBe('/requests');
      expect(screen.getByRole('link', { name: 'Browse all marketplace listings' }).getAttribute('href')).toBe('/listings');
      expect(screen.queryByRole('heading', { name: 'Other datasets in the marketplace' })).toBeNull();
      expect(screen.queryByTestId('listing-card')).toBeNull();
    });

    it.each(['offset=12', 'page=2', 'cursor=next'])('avoids a zero-match claim for a later page (%s)', (paging) => {
      mocks.searchParams = new URLSearchParams(paging);
      renderSearch('LiDAR & Terrain?', 'no_matches', { items: [], total: 0 });
      expect(screen.getByText('No data on this page')).toBeTruthy();
      expect(screen.queryByText(/No exact matches/)).toBeNull();
      const request = screen.getByRole('link', { name: 'Post a data request' });
      expect(request.getAttribute('href')).toBe('/requests/new#q=LiDAR%20%26%20Terrain%3F');
      expect(request.getAttribute('referrerpolicy')).toBe('no-referrer');
    });

    it('links to the blank form for empty browsing', () => {
      renderSearch('', undefined, { items: [], total: 0, semanticMode: false });
      expect(screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href')).toBe('/requests/new');
    });

    it('offers the submitted query for a filtered empty display or sparse footer and hides the link during transition', () => {
      mocks.searchParams = new URLSearchParams({ data_type: 'json' });
      const view = renderSearch('LiDAR %#&=', 'direct_matches');
      const requestLink = () => screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href');
      expect(screen.getByText('No data matches these filters')).toBeTruthy();
      expect(requestLink()).toBe('/requests/new#q=LiDAR%20%25%23%26%3D');

      mocks.searchParams = new URLSearchParams({ q: 'LiDAR %#&=', data_type: 'csv' });
      view.rerender(<MarketplaceSearchExperience mode="search" />);
      expect(screen.getByText(/Not what you need/)).toBeTruthy();
      expect(requestLink()).toBe('/requests/new#q=LiDAR%20%25%23%26%3D');

      mocks.searchParams = new URLSearchParams({ q: 'New Query' });
      const previous = mocks.useSearchListings.getMockImplementation()!();
      mocks.useSearchListings.mockReturnValue({ ...previous, isLoading: true });
      view.rerender(<MarketplaceSearchExperience mode="search" />);
      expect(screen.queryByRole('link', { name: 'Post a data request' })).toBeNull();
      mocks.useSearchListings.mockReturnValue({ ...previous, items: [], total: 0, matchState: 'no_matches' });
      view.rerender(<MarketplaceSearchExperience mode="search" />);
      expect(requestLink()).toBe('/requests/new#q=New%20Query');
    });

    it('shows calm 429 copy, hides the result count, and enables Retry when the cooldown ends', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
      const refetch = vi.fn();
      renderSearch('climate data', undefined, {
        items: [], total: 0, isError: true, error: new MarketplaceRateLimitError(30_000), refetch,
      });

      expect(screen.getByRole('status').textContent).toContain('Too many searches. Try again in a moment.');
      expect(screen.queryByText('Something went wrong')).toBeNull();
      expect(screen.queryByText('0 results')).toBeNull();
      expect(screen.queryByText('No exact matches for "climate data"')).toBeNull();
      const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Retry' });
      await act(async () => { await vi.advanceTimersByTimeAsync(29_999); });
      expect(retry.disabled).toBe(true);
      fireEvent.click(retry);
      expect(refetch).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(retry.disabled).toBe(false);
      fireEvent.click(retry);
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it('offers a query correction even when there are no suggestion cards', () => {
      renderSearch('climte data', 'no_matches', { items: [], total: 0, suggestedQuery: 'climate data' });

      expect(screen.getByText('No exact matches for "climte data"')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Did you mean "climate data"?' }));
      expect(mocks.replace).toHaveBeenCalledExactlyOnceWith('/search?category=finance&q=climate+data');
    });

    it('shows direct matches as results without a no-match banner', () => {
      renderSearch('climate data', 'direct_matches');

      expect(screen.getByText('Data results for "climate data"')).toBeTruthy();
      expect(screen.getByText('1 result')).toBeTruthy();
      expect(screen.getByTestId('listing-card').getAttribute('data-listing-id')).toBe('weather');
      expect(screen.queryByText(/No exact matches for/)).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Other datasets in the marketplace' })).toBeNull();
    });
  });

  it.each([
    ['/find-data', FindDataPage],
    ['/search', SearchPage],
    ['/listings', BrowseListingsPage],
  ] as const)('redirects legacy Models URLs before rendering %s', async (path, Page) => {
    const filters = { q: 'rain & wind', category: 'science', min_price: '5', max_price: '30', data_type: 'csv', sort: 'price-asc' };
    const expected = `${path}?q=rain+%26+wind&category=science&min_price=5&max_price=30&data_type=csv&sort=price-asc&source=link&source=test`;
    const legacy = { ...filters, type: ['data', 'models'], source: ['link', 'test'] };
    await expect(Page({ searchParams: Promise.resolve(legacy) })).rejects.toThrow(expected);
    expect(mocks.permanentRedirect).toHaveBeenCalledExactlyOnceWith(expected);
    expect(mocks.useSearchListings).not.toHaveBeenCalled();

    await expect(Page({ searchParams: Promise.resolve(filters) })).resolves.toBeTruthy();
    expect(mocks.permanentRedirect).toHaveBeenCalledTimes(1);
  });

  it('drops the query string when Models was the only parameter', async () => {
    await expect(SearchPage({ searchParams: Promise.resolve({ type: 'models' }) })).rejects.toThrow('/search');
    expect(mocks.permanentRedirect).toHaveBeenCalledExactlyOnceWith('/search');
  });

  describe('loaded format metadata', () => {
    const legacyListing: ListingListItem = {
      id: 'legacy', slug: 'legacy', title: 'Legacy listing', short_description: null,
      price: 10, pricing_type: 'one_time', access_window_days: 7,
      category: 'finance', tags: [], privacy_score: null, listing_type: 'raw',
      fulfillment_type: 'file_download', task_category: null, domain_tags: null,
      model_provider: null, trust_level: 'L0', view_count: 0,
      created_at: '2026-10-19T00:00:00Z',
    };
    const browseItems: ListingListItem[] = [
      { ...legacyListing, id: 'csv-1', data_format: 'csv' },
      { ...legacyListing, id: 'csv-2', data_format: 'csv' },
      { ...legacyListing, id: 'json', data_format: 'json' },
      { ...legacyListing, id: 'parquet', data_format: 'parquet' },
      { ...legacyListing, id: 'null-format', data_format: null },
      legacyListing,
    ];

    function mockLoadedItems(items: ListingListItem[] | SearchResultItem[], semanticMode = false) {
      mocks.useSearchListings.mockReturnValue({
        items, facets: null, total: items.length, semanticMode,
        isLoading: false, isError: false, error: null, hasNextPage: false,
        isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
      });
    }

    function renderedListingIds() {
      return screen.queryAllByTestId('listing-card').map((card) => card.getAttribute('data-listing-id'));
    }

    it.each([
      ['/find-data', FindDataPage, 2],
      ['/search', SearchPage, 1],
    ] as const)('shows one page h1 and one Search Data label on %s', async (path, Page, level) => {
      mocks.pathname = path;
      mocks.searchParams = new URLSearchParams();
      mockLoadedItems([]);
      render(await Page({ searchParams: Promise.resolve({}) }));

      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getAllByText('Search Data')).toEqual([
        screen.getByRole('heading', { name: 'Search Data', level }),
      ]);
      expect(screen.queryByRole('button', { name: /^(data|models)$/i })).toBeNull();
    });

    it('introduces Browse Marketplace as data-only and accepts an old Data URL', async () => {
      mocks.searchParams = new URLSearchParams('type=data');
      mockLoadedItems([]);
      render(await BrowseListingsPage({ searchParams: Promise.resolve({ type: 'data' }) }));

      expect(screen.getByText('Use filters and sorting to find data listings.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^(data|models)$/i })).toBeNull();
      expect(screen.getByRole('combobox', { name: 'Data type' })).toBeTruthy();
    });

    it('offers counted formats from loaded browse metadata without inventing legacy formats', () => {
      mocks.searchParams = new URLSearchParams();
      mockLoadedItems(browseItems);
      render(<MarketplaceSearchExperience mode="browse" />);

      const select = screen.getByRole('combobox', { name: 'Data type' });
      expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
        'All formats', 'CSV (2)', 'JSON (1)', 'PARQUET (1)',
      ]);
      expect(screen.getByText('Counts reflect loaded results only')).toBeTruthy();
      expect(screen.getByText('6 results')).toBeTruthy();
      expect(renderedListingIds()).toEqual(browseItems.map((item) => item.id));
    });

    it.each([
      { format: 'csv', ids: ['csv-1', 'csv-2'] },
      { format: 'json', ids: ['json'] },
      { format: 'parquet', ids: ['parquet'] },
    ])('selects $format through the URL and excludes other and unknown formats', ({ format, ids }) => {
      mocks.searchParams = new URLSearchParams('category=finance');
      mockLoadedItems(browseItems);
      const view = render(<MarketplaceSearchExperience mode="browse" />);

      fireEvent.change(screen.getByRole('combobox', { name: 'Data type' }), { target: { value: format } });
      expect(mocks.replace).toHaveBeenCalledTimes(1);
      const url = new URL(mocks.replace.mock.calls[0][0], 'https://ai.market');
      expect(url.pathname).toBe('/listings');
      expect(url.searchParams.has('type')).toBe(false);
      expect(url.searchParams.get('category')).toBe('finance');
      expect(url.searchParams.get('data_type')).toBe(format);
      mocks.searchParams = url.searchParams;
      view.rerender(<MarketplaceSearchExperience mode="browse" />);

      expect((screen.getByRole('combobox', { name: 'Data type' }) as HTMLSelectElement).value).toBe(format);
      expect(renderedListingIds()).toEqual(ids);
      expect(screen.getByText(`${ids.length} result${ids.length === 1 ? '' : 's'} filtered to ${format.toUpperCase()}`)).toBeTruthy();
      expect(screen.getByText('Counts reflect loaded results only')).toBeTruthy();

      fireEvent.change(screen.getByRole('combobox', { name: 'Data type' }), { target: { value: '' } });
      const clearedUrl = new URL(mocks.replace.mock.calls[1][0], 'https://ai.market');
      expect(clearedUrl.searchParams.has('data_type')).toBe(false);
      mocks.searchParams = clearedUrl.searchParams;
      view.rerender(<MarketplaceSearchExperience mode="browse" />);
      expect(renderedListingIds()).toEqual(browseItems.map((item) => item.id));
    });

    it('keeps null and absent legacy metadata visible with only the all-formats choice', () => {
      mocks.searchParams = new URLSearchParams();
      mockLoadedItems(browseItems.slice(4));
      render(<MarketplaceSearchExperience mode="browse" />);

      const select = screen.getByRole('combobox', { name: 'Data type' });
      expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['All formats']);
      expect(renderedListingIds()).toEqual(['null-format', 'legacy']);
      expect(screen.getByText('2 results')).toBeTruthy();
    });

    it('continues filtering semantic format metadata through the URL', () => {
      mocks.pathname = '/search';
      mocks.searchParams = new URLSearchParams('q=traffic');
      const semanticItems: SearchResultItem[] = ['csv', 'json', null].map((data_format, index) => ({
        id: `semantic-${index}`, slug: `semantic-${index}`, title: 'Related listing',
        description: null, short_description: null, category: 'finance', price: 10,
        privacy_score: null, compliance_status: null, data_format, source_row_count: null, tags: [],
      }));
      mockLoadedItems(semanticItems, true);
      const view = render(<MarketplaceSearchExperience mode="search" />);
      expect(renderedListingIds()).toEqual(semanticItems.map((item) => item.id));
      expect(screen.getByRole('option', { name: 'CSV (1)' })).toBeTruthy();
      expect(screen.getByRole('option', { name: 'JSON (1)' })).toBeTruthy();

      fireEvent.change(screen.getByRole('combobox', { name: 'Data type' }), { target: { value: 'csv' } });
      const url = new URL(mocks.replace.mock.calls[0][0], 'https://ai.market');
      expect(url.pathname).toBe('/search');
      expect(url.searchParams.get('q')).toBe('traffic');
      expect(url.searchParams.has('type')).toBe(false);
      expect(url.searchParams.get('data_type')).toBe('csv');
      mocks.searchParams = url.searchParams;
      view.rerender(<MarketplaceSearchExperience mode="search" />);

      expect(renderedListingIds()).toEqual(['semantic-0']);
      expect(screen.getByText('Marketplace suggestions for "traffic"')).toBeTruthy();
      expect(screen.getByText(/ranked by meaning and may be related rather than exact/i)).toBeTruthy();
      expect(screen.getByText('Counts reflect loaded results only')).toBeTruthy();
    });
  });

  describe.each([
    { mode: 'browse' as const, semanticMode: false, params: 'data_type=json' },
    { mode: 'search' as const, semanticMode: true, params: 'q=traffic&data_type=json' },
  ])('$mode result loading', ({ mode, semanticMode, params }) => {
    it.each([0, 1, 2])('replaces pending text with the completed count of %i', (count) => {
      mocks.pathname = mode === 'search' ? '/search' : '/listings';
      mocks.searchParams = new URLSearchParams(params);
      const pending = {
        items: [], facets: null, total: 0, semanticMode,
        isLoading: true, isError: false, error: null, hasNextPage: false,
        isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
      };
      mocks.useSearchListings.mockReturnValue(pending);

      const view = render(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.getByText('Loading results...')).toBeTruthy();
      expect(screen.queryByText(/0 (results|suggestions)/)).toBeNull();
      expect(screen.queryByText('No data found')).toBeNull();
      expect(screen.queryByText(/No exact matches for/)).toBeNull();
      expect(screen.queryByText(/Try adjusting the search text or filters/)).toBeNull();

      mocks.useSearchListings.mockReturnValue({
        ...pending,
        isLoading: false,
        total: count,
        items: Array.from({ length: count }, (_, index) => ({
          id: `listing-${index}`, price: 10, data_format: 'json',
        })),
      });
      view.rerender(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.queryByText('Loading results...')).toBeNull();
      const noun = semanticMode && count > 0 ? 'suggestion' : 'result';
      expect(screen.getByText(`${count} ${noun}${count === 1 ? '' : 's'} filtered to JSON`)).toBeTruthy();
      expect(screen.queryAllByTestId('listing-card')).toHaveLength(count);
      if (count === 0) {
        expect(screen.getByText(semanticMode ? 'No exact matches for "traffic"' : 'No data found')).toBeTruthy();
        expect(screen.getByText(/Try adjusting the search text or filters/)).toBeTruthy();
      } else {
        expect(screen.queryByText('No data found')).toBeNull();
      }
    });

    it('shows the request error and Retry without a fallback result count', () => {
      mocks.pathname = mode === 'search' ? '/search' : '/listings';
      mocks.searchParams = new URLSearchParams(params);
      const refetch = vi.fn();
      mocks.useSearchListings.mockReturnValue({
        items: [], facets: null, total: 0, semanticMode,
        isLoading: false, isError: true, error: new Error('Synthetic failure'), hasNextPage: false,
        isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch,
      });

      render(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.getByText("We couldn't load your search results just now. Try again, or contact support if it keeps happening.")).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/0 (results|suggestions)/)).toBeNull();
    });
  });

  describe.each([
    { mode: 'browse' as const, semanticMode: false },
    { mode: 'search' as const, semanticMode: true },
  ])('$mode format pagination', ({ mode, semanticMode }) => {
    const csv = { id: 'first-csv', price: 10, data_format: 'csv' };
    const json = { id: 'later-json', price: 20, data_format: 'json' };

    function setup(overrides = {}) {
      mocks.pathname = semanticMode ? '/search' : '/listings';
      mocks.searchParams = new URLSearchParams({
        data_type: 'json', ...(semanticMode ? { q: 'traffic' } : {}),
      });
      const state = {
        items: [csv], facets: null, total: 24, semanticMode,
        isLoading: false, isError: false, error: null, hasNextPage: true,
        isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
        ...overrides,
      };
      mocks.useSearchListings.mockReturnValue(state);
      return state;
    }

    it('retains an absent selected format and reaches a later match only after explicit continuation', () => {
      const state = setup();
      const view = render(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.queryAllByTestId('listing-card')).toHaveLength(0);
      expect(screen.getByText('No matching data loaded yet')).toBeTruthy();
      expect(screen.queryByText('No data found')).toBeNull();
      expect(screen.queryByText(/No exact matches for/)).toBeNull();
      expect(screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href'))
        .toBe(semanticMode ? '/requests/new#q=traffic' : '/requests/new');
      expect(screen.getByText(/Load more results to look for matches/)).toBeTruthy();
      expect((screen.getByRole('combobox', { name: 'Data type' }) as HTMLSelectElement).value).toBe('json');
      expect(screen.getByRole('option', { name: 'JSON (0 loaded)' })).toBeTruthy();
      expect(screen.getByText('Showing 0 results filtered to JSON')).toBeTruthy();
      expect(screen.getByText('Counts reflect loaded results only')).toBeTruthy();
      expect(state.fetchNextPage).not.toHaveBeenCalled();
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(mocks.push).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      expect(state.fetchNextPage).toHaveBeenCalledTimes(1);
      mocks.useSearchListings.mockReturnValue({ ...state, items: [csv, json], hasNextPage: false });
      view.rerender(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.getByTestId('listing-card').getAttribute('data-listing-id')).toBe('later-json');
      expect(screen.getByRole('option', { name: 'JSON (1)' })).toBeTruthy();
      expect(screen.getByText(`1 ${semanticMode ? 'suggestion' : 'result'} filtered to JSON`)).toBeTruthy();
      expect(screen.queryByText(/24 (results|suggestions) filtered/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
      expect(screen.getByText("You've reached the end of the results.")).toBeTruthy();
      expect(state.fetchNextPage).toHaveBeenCalledTimes(1);
    });

    it('labels a loaded format match while more pages are available', () => {
      setup({ items: [csv, json] });
      render(<MarketplaceSearchExperience mode={mode} />);

      expect(screen.getByText(`Showing 1 ${semanticMode ? 'suggestion' : 'result'} filtered to JSON`)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
    });

    it('preserves definitive empty recovery when no pages remain', () => {
      const state = setup({ hasNextPage: false });
      render(<MarketplaceSearchExperience mode={mode} />);
      expect(screen.getByText('0 results filtered to JSON')).toBeTruthy();
      expect(screen.getByText(semanticMode ? 'No data matches these filters' : 'No data found')).toBeTruthy();
      expect(screen.getByText(/Try adjusting the search text or filters/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
      expect(state.fetchNextPage).not.toHaveBeenCalled();
      expect(screen.getByRole('link', { name: 'Browse all marketplace listings' }).getAttribute('href')).toBe('/listings');
    });

    it('disables continuation while the next page is pending', () => {
      const state = setup({ isFetchingNextPage: true });
      render(<MarketplaceSearchExperience mode={mode} />);
      const button = screen.getByRole('button', { name: 'Loading more...' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(state.fetchNextPage).not.toHaveBeenCalled();
    });

    it.each(['loading', 'error'])('withholds continuation during initial %s and preserves recovery', (status) => {
      const state = setup({ isLoading: status === 'loading', isError: status === 'error', error: new Error('Synthetic failure') });
      render(<MarketplaceSearchExperience mode={mode} />);
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
      expect(screen.queryByText('No matching data loaded yet')).toBeNull();
      expect(state.fetchNextPage).not.toHaveBeenCalled();
      if (status === 'loading') expect(screen.getByText('Loading results...')).toBeTruthy();
      else {
        expect(screen.getByText("We couldn't load your search results just now. Try again, or contact support if it keeps happening.")).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(state.refetch).toHaveBeenCalledTimes(1);
      }
    });

    it('labels paginated Browse counts and preserves semantic totals, ordering and explicit pagination', () => {
      const state = setup({ items: [csv, json] });
      mocks.searchParams.delete('data_type');
      const view = render(<MarketplaceSearchExperience mode={mode} />);
      expect(screen.getByText(semanticMode ? '24 suggestions' : 'Showing 2 results')).toBeTruthy();
      expect(screen.getAllByTestId('listing-card').map((card) => card.getAttribute('data-listing-id'))).toEqual(['first-csv', 'later-json']);
      expect((screen.getByRole('combobox', { name: 'Sort' }) as HTMLSelectElement).value).toBe(semanticMode ? 'relevance' : 'newest');
      expect(state.fetchNextPage).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      expect(state.fetchNextPage).toHaveBeenCalledTimes(1);

      mocks.useSearchListings.mockReturnValue({ ...state, hasNextPage: false });
      view.rerender(<MarketplaceSearchExperience mode={mode} />);
      expect(screen.getByText(semanticMode ? '24 suggestions' : '2 results')).toBeTruthy();
    });

    it('keeps an exact case-sensitive URL format without assigning missing metadata', () => {
      setup({ items: [csv, json, { id: 'unknown', price: 10 }] });
      mocks.searchParams.set('data_type', 'JSON');
      render(<MarketplaceSearchExperience mode={mode} />);
      expect((screen.getByRole('combobox', { name: 'Data type' }) as HTMLSelectElement).value).toBe('JSON');
      expect(screen.getByRole('option', { name: 'JSON (0 loaded)' })).toBeTruthy();
      expect(screen.queryAllByTestId('listing-card')).toHaveLength(0);
    });
  });

  it('clears the search query and filters from the marketplace URL', () => {
    mocks.searchParams = new URLSearchParams(
      'q=financial+markets&category=finance&sort=price-asc',
    );
    mocks.useSearchListings.mockReturnValue({
      items: [],
      facets: null,
      total: 0,
      semanticMode: true,
      isLoading: false,
      isError: false,
      error: null,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    render(<MarketplaceSearchExperience mode="browse" />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(mocks.push).toHaveBeenCalledWith('/listings');
  });

  function renderPriceFilters() {
    vi.useFakeTimers();
    mocks.useSearchListings.mockReturnValue({
      items: [], facets: null, total: 0, semanticMode: false,
      isLoading: false, isError: false, error: null, hasNextPage: false,
      isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn(),
    });
    return render(<MarketplaceSearchExperience mode="browse" />);
  }

  it('retains both prices entered within one debounce interval', () => {
    renderPriceFilters();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum price' }), { target: { value: '10' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum price' }), { target: { value: '20' } });
    act(() => vi.advanceTimersByTime(500));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    const url = new URL(mocks.replace.mock.calls[0][0], 'https://ai.market');
    expect(url.searchParams.get('min_price')).toBe('10');
    expect(url.searchParams.get('max_price')).toBe('20');
    expect(url.searchParams.get('category')).toBe('finance');
  });

  it('does not restore an old search after clearing a pending price edit', () => {
    mocks.searchParams = new URLSearchParams('q=traffic&category=finance');
    renderPriceFilters();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum price' }), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    act(() => vi.advanceTimersByTime(500));
    expect(mocks.push).toHaveBeenCalledWith('/listings');
    expect(mocks.replace).not.toHaveBeenCalled();
    expect((screen.getByRole('spinbutton', { name: 'Minimum price' }) as HTMLInputElement).value).toBe('');
  });

  it('keeps a pending price when another filter changes', () => {
    renderPriceFilters();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum price' }), { target: { value: '10' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'price-asc' } });
    act(() => vi.advanceTimersByTime(500));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    const url = new URL(mocks.replace.mock.calls[0][0], 'https://ai.market');
    expect(url.searchParams.get('min_price')).toBe('10');
    expect(url.searchParams.get('sort')).toBe('price-asc');
  });

  it('cancels a pending price edit when navigation changes the URL', () => {
    const view = renderPriceFilters();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum price' }), { target: { value: '10' } });
    mocks.searchParams = new URLSearchParams('category=healthcare');
    view.rerender(<MarketplaceSearchExperience mode="browse" />);
    act(() => vi.advanceTimersByTime(500));
    expect(mocks.replace).not.toHaveBeenCalled();
    expect((screen.getByRole('spinbutton', { name: 'Minimum price' }) as HTMLInputElement).value).toBe('');
  });

  it.each([
    ['science', 'environmental-climate', 'Environmental & Climate'],
    ['Life Sciences / Structural Biology', 'healthcare-life-sciences', 'Healthcare & Life Sciences'],
  ])('selects the counted canonical option for %s', (legacy, slug, label) => {
    mocks.searchParams.set('category', legacy);
    mocks.facetQuery.data = {[slug]: 4, [legacy]: 3};
    mocks.useSearchListings.mockReturnValue({
      items: [], facets: null, total: 0, semanticMode: false, isLoading: false, isError: false,
    });
    render(<MarketplaceSearchExperience mode="browse" />);
    const options = screen.getAllByRole('option', {name: new RegExp(label)});
    expect(options).toHaveLength(1);
    const option = options[0] as HTMLOptionElement;
    expect(option.textContent).toBe(label + ' (7)');
    expect(option.selected).toBe(true);
    expect(option.disabled).toBe(false);
    expect(option.value).toBe(slug);
    expect(mocks.useSearchListings).toHaveBeenLastCalledWith(expect.objectContaining({category: slug}));
  });

  it('keeps a direct link to an empty category active and shows the empty state', () => {
    mocks.useSearchListings.mockReturnValue({
      items: [],
      facets: null,
      total: 0,
      semanticMode: false,
      isLoading: false,
      isError: false,
      error: null,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    render(<MarketplaceSearchExperience mode="browse" />);

    expect(mocks.useSearchListings).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'finance' }),
    );
    expect(screen.getByText('No data found')).toBeTruthy();

    const select = screen.getByRole('combobox', { name: 'Category' }) as HTMLSelectElement;
    expect(select.value).toBe('finance');
    const selectedContext = screen.getByRole('option', { name: 'Finance (0)' }) as HTMLOptionElement;
    expect(selectedContext.disabled).toBe(true);
    expect(screen.getByRole('option', { name: 'Healthcare (2)' })).toBeTruthy();
  });

  it('falls back to the full category filter when facet loading fails', () => {
    mocks.searchParams = new URLSearchParams();
    mocks.facetQuery.data = undefined;
    mocks.facetQuery.isError = true;
    mocks.useSearchListings.mockReturnValue({
      items: [],
      facets: null,
      total: 0,
      semanticMode: false,
      isLoading: false,
      isError: false,
      error: null,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    render(<MarketplaceSearchExperience mode="browse" />);

    expect(screen.getByRole('option', { name: 'Finance' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Government' })).toBeTruthy();
  });

  it('offers recovery when an older search response has no results', () => {
    mocks.pathname = '/search';
    mocks.searchParams = new URLSearchParams('q=traffic');
    mocks.useSearchListings.mockReturnValue({
      items: [],
      facets: null,
      total: 0,
      semanticMode: true,
      isLoading: false,
      isError: false,
      error: null,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    render(<MarketplaceSearchExperience mode="search" />);

    expect(screen.getByText('Describe what you need in your own words, then narrow the results with filters.')).toBeTruthy();
    expect(screen.getByText('No exact matches for "traffic"')).toBeTruthy();
    const recoveryLink = screen.getByRole('link', {
      name: 'Browse all marketplace listings',
    });
    expect(recoveryLink.getAttribute('href')).toBe('/listings');
    expect(screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href')).toBe('/requests/new#q=traffic');
  });

  it.each([
    ['/find-data', FindDataPage],
    ['/search', SearchPage],
  ] as const)('labels suggestions and links to the request form below the results on %s', async (path, Page) => {
    const query = 'historical weather';
    mocks.pathname = path;
    mocks.searchParams = new URLSearchParams({ q: query });
    mocks.useSearchListings.mockReturnValue({
      items: [
        {
          id: 'listing-1',
          slug: 'related-listing-1',
          title: 'Related listing one',
          description: 'A semantically related listing.',
          short_description: 'A semantically related listing.',
          category: 'Research',
          price: 10,
          privacy_score: null,
          compliance_status: null,
          data_format: 'json',
          source_row_count: 100,
          tags: [],
        },
        {
          id: 'listing-2',
          slug: 'related-listing-2',
          title: 'Related listing two',
          description: 'Another semantically related listing.',
          short_description: 'Another semantically related listing.',
          category: 'Research',
          price: 20,
          privacy_score: null,
          compliance_status: null,
          data_format: 'csv',
          source_row_count: 200,
          tags: [],
        },
      ],
      facets: null,
      total: 2,
      semanticMode: true,
      isLoading: false,
      isError: false,
      error: null,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    });

    render(await Page({ searchParams: Promise.resolve({ q: query }) }));

    expect(screen.getByText(`Marketplace suggestions for "${query}"`)).toBeTruthy();
    expect(screen.getByText('2 suggestions')).toBeTruthy();
    expect(screen.getByText(/ranked by meaning and may be related rather than exact/i)).toBeTruthy();
    expect(screen.getByText(/refine your search text or filters if they do not fit/i)).toBeTruthy();
    const cards = screen.getAllByTestId('listing-card');
    expect(cards).toHaveLength(2);
    const requestPrompt = screen.getByText(/Not what you need\?/);
    const requestLink = within(requestPrompt).getByRole('link', { name: 'Post a data request' });
    expect(requestPrompt.textContent).toBe('Not what you need? Post a data request.');
    expect(requestLink.getAttribute('href')).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
    expect(cards[1].compareDocumentPosition(requestPrompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
