'use client';

import { customerLoadError } from '@/lib/customerMessages';
import Link from 'next/link';
import { requestPrefillHref } from '@/lib/request-prefill';
import { useState, useEffect, useRef, useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { MarketplaceRateLimitError } from '@/api/marketplaceRateLimit';
import { useSearchListings, type ResultItem } from '@/hooks/useSearchListings';
import { useBuyerRequestHandoff } from '@/hooks/useBuyerRequestHandoff';
import { useMarketplaceCategoryFacets } from '@/hooks/useMarketplaceCategoryFacets';
import { formatPrice } from '@/lib/format';
import {
  canonicalMarketplaceCategory,
  formatMarketplaceCategoryName,
  getMarketplaceCategories,
} from '@/lib/marketplaceCategories';
import { MarketplaceListingCard } from '@/components/search/MarketplaceListingCard';
import { SponsoredShelf } from '@/components/search/SponsoredShelf';
import { isSponsoredSlotsEnabled } from '@/lib/sponsoredSlots';
import ListingLanguageSelect from '@/components/listing/ListingLanguageSelect';
import { parseListingLanguage } from '@/lib/i18n/listing-language';
import { SearchForm } from '@/components/search/SearchForm';
import { BuyerRequestHandoff } from '@/components/search/BuyerRequestHandoff';
import { catalogCurationV2Enabled, normalizeCatalogFormat, parseCatalogSort } from '@/lib/marketplaceListings';

type SearchMode = 'browse' | 'search';

interface MarketplaceSearchExperienceProps {
  mode: SearchMode;
  headingLevel?: 1 | 2;
  // Synthetic tests supply this profile. Website issuance is held.
  handoffProfile?: 'confidence_v1';
}

function sortItems(items: ResultItem[], sort: string, semanticMode: boolean) {
  const next = [...items];

  if (sort === 'price-asc') {
    next.sort((a, b) => ('price' in a ? a.price : 0) - ('price' in b ? b.price : 0));
    return next;
  }

  if (sort === 'price-desc') {
    next.sort((a, b) => ('price' in b ? b.price : 0) - ('price' in a ? a.price : 0));
    return next;
  }

  if (!semanticMode || sort === 'newest') {
    next.sort((a, b) => {
      const aTime = 'created_at' in a && a.created_at ? new Date(a.created_at).getTime() : 0;
      const bTime = 'created_at' in b && b.created_at ? new Date(b.created_at).getTime() : 0;
      return bTime - aTime;
    });
  }

  return next;
}

function buildLoadedFormatCounts(items: ResultItem[]) {
  const counts = new Map<string, number>();

  for (const item of items) {
    const value = 'data_format' in item ? item.data_format : null;
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }

  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
}

function parseNumber(value: string | null) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const PRICE_DEBOUNCE_MS = 500;

export function MarketplaceSearchExperience({
  mode,
  headingLevel = 1,
  handoffProfile,
}: MarketplaceSearchExperienceProps) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();

  const curationV2 = catalogCurationV2Enabled();
  const q = (searchParams.get('q') || '').trim();
  const category = canonicalMarketplaceCategory(searchParams.get('category') ?? '');
  const requestedFormat = searchParams.get('data_type');
  const dataType = (curationV2 ? normalizeCatalogFormat(requestedFormat) : requestedFormat) || '';
  const requestedSort = searchParams.get('sort');
  const serverSort = parseCatalogSort(requestedSort) ?? 'relevance';
  const sort = curationV2 ? serverSort : requestedSort || (q ? 'relevance' : 'newest');
  const listingLanguage = parseListingLanguage(searchParams.get('listing_language'));
  const minPrice = parseNumber(searchParams.get('min_price'));
  const maxPrice = parseNumber(searchParams.get('max_price'));

  const [localMinPrice, setLocalMinPrice] = useState(searchParams.get('min_price') ?? '');
  const [localMaxPrice, setLocalMaxPrice] = useState(searchParams.get('max_price') ?? '');
  const priceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPricesRef = useRef<Record<string, string>>({});

  useEffect(() => {
    if (priceTimerRef.current) clearTimeout(priceTimerRef.current);
    priceTimerRef.current = null;
    pendingPricesRef.current = {};
    setLocalMinPrice(searchParams.get('min_price') ?? '');
    setLocalMaxPrice(searchParams.get('max_price') ?? '');
  }, [searchParams]);

  const {
    items: rawItems,
    sponsored,
    facets,
    total,
    matchState,
    suggestedQuery,
    hint,
    semanticMode,
    isLoading,
    isError,
    error,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
    retryResults,
    pagingError,
    restartRequired,
    refreshForHandoff,
    pageSize,
    searchObservation,
  } = useSearchListings({
    q, category, minPrice, maxPrice,
    ...(listingLanguage && { listingLanguage }),
    ...(dataType && { dataType }),
    ...(curationV2 && { sort: serverSort }),
  });
  const handoffEnabled = mode === 'search' && handoffProfile === 'confidence_v1';
  const handoff = useBuyerRequestHandoff(
    handoffEnabled ? handoffProfile : undefined, `${pathname}?${searchParams}`, searchObservation, pageSize, refreshForHandoff,
  );
  const invalidateHandoff = handoff.invalidate;
  const rateLimitError = error instanceof MarketplaceRateLimitError ? error : null;
  const retryDelay = rateLimitError?.remainingMs() ?? 0;
  const [, updateRetryButton] = useState(0);
  useEffect(() => {
    if (retryDelay <= 0 || !Number.isFinite(retryDelay)) return;
    const timer = setTimeout(
      () => updateRetryButton(tick => tick + 1),
      Math.min(Math.ceil(retryDelay), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [retryDelay]);
  const {
    data: inventoryCategoryFacets,
    isError: areInventoryCategoryFacetsUnavailable,
    price: inventoryPrice,
  } = useMarketplaceCategoryFacets(listingLanguage, !curationV2);

  const items = curationV2 ? rawItems : sortItems(
    dataType ? rawItems.filter((item) => 'data_format' in item && item.data_format === dataType) : rawItems,
    sort,
    semanticMode,
  );
  const availableCategoryFacets = curationV2 ? facets?.categories
    : inventoryCategoryFacets ?? (listingLanguage ? undefined : facets?.categories);
  const categoryOptions = availableCategoryFacets && (!curationV2 || Object.keys(availableCategoryFacets).length > 0)
    ? getMarketplaceCategories(availableCategoryFacets)
    : !curationV2 && areInventoryCategoryFacetsUnavailable
      ? getMarketplaceCategories(null)
      : [];
  const selectedCategoryIsHidden = Boolean(
    category && !categoryOptions.some((option) => option.value === category),
  );

  const dataTypeCounts = curationV2
    ? Object.entries(facets?.formats ?? {}).sort((a, b) => b[1] - a[1])
    : buildLoadedFormatCounts(rawItems);
  const priceStats = curationV2 ? facets?.price : inventoryPrice ?? (listingLanguage ? undefined : facets?.price);
  const waitingForCatalogFacets = curationV2 && isLoading;
  const selectedDataTypeIsMissing = Boolean(dataType) && !dataTypeCounts.some(([value]) => value === dataType);
  const usesServerTotal = curationV2 || (semanticMode && !dataType);
  const resultCount = usesServerTotal ? total : items.length;
  const resultsReady = !isLoading && !isError;
  const showQueryHints = resultsReady && Boolean(q);
  const hasQueryResults = showQueryHints && items.length > 0;
  const suggestionsOnly = hasQueryResults && matchState === 'suggestions_only';
  const hasLegacySuggestions = hasQueryResults && semanticMode && matchState === undefined;
  const emptyResults = resultsReady && items.length === 0;
  const exhaustedEmptyResults = emptyResults && !hasNextPage;
  const showRequestAction = suggestionsOnly || exhaustedEmptyResults || (!curationV2 && emptyResults && Boolean(dataType));
  const laterPage = ['offset', 'page'].some((key) =>
    Number(searchParams.get(key)) > (key === 'page' ? 1 : 0)) || Boolean(searchParams.get('cursor'));
  const emptyLabel = laterPage ? 'No data on this page'
    : !q ? 'No data found'
    : total > 0 ? 'No data matches these filters'
    : `No exact matches for "${q}"`;
  const requestHref = requestPrefillHref(q);

  const updateParams = useCallback((updates: Record<string, string | number | undefined>) => {
    invalidateHandoff();
    const next = new URLSearchParams(searchParams.toString());

    if (priceTimerRef.current) clearTimeout(priceTimerRef.current);
    priceTimerRef.current = null;
    const combinedUpdates = { ...pendingPricesRef.current, ...updates };
    pendingPricesRef.current = {};

    for (const [key, value] of Object.entries(combinedUpdates)) {
      if (value === undefined || value === '') {
        next.delete(key);
      } else {
        next.set(key, String(value));
      }
    }

    next.delete('page');
    next.delete('per_page');
    next.delete('offset');
    next.delete('cursor');

    const nextQuery = next.toString();
    const href = nextQuery ? `${pathname}?${nextQuery}` : pathname;
    if ('listing_language' in updates) router.push(href);
    else router.replace(href);
  }, [invalidateHandoff, pathname, router, searchParams]);

  const debouncePriceUpdate = useCallback((key: string, value: string) => {
    invalidateHandoff();
    pendingPricesRef.current[key] = value;
    if (priceTimerRef.current) clearTimeout(priceTimerRef.current);
    priceTimerRef.current = setTimeout(() => {
      updateParams({});
    }, PRICE_DEBOUNCE_MS);
  }, [invalidateHandoff, updateParams]);

  useEffect(() => {
    return () => {
      if (priceTimerRef.current) clearTimeout(priceTimerRef.current);
    };
  }, []);

  const sortOptions = [
    ...(curationV2 || semanticMode ? [{ label: semanticMode ? 'Relevance' : 'Curated', value: 'relevance' }] : []),
    ...(curationV2 || !semanticMode ? [{ label: 'Newest', value: 'newest' }] : []),
    { label: 'Price: Low to High', value: 'price-asc' },
    { label: 'Price: High to Low', value: 'price-desc' },
  ];

  return (
    <div className="bg-gradient-to-b from-slate-50 to-white">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 lg:py-10">
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-2xl">
                {mode === 'browse' && (
                  <p className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-[#0F6E56]">
                    Browse Data
                  </p>
                )}
                <Heading className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
                  {mode === 'search' ? 'Search Data' : 'Browse Marketplace'}
                </Heading>
                <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base">
                  {mode === 'search'
                    ? 'Describe what you need in your own words, then narrow the results with filters.'
                    : 'Use filters and sorting to find data listings.'}
                </p>
              </div>
              <div className="w-full max-w-3xl">
                <SearchForm
                  targetPath={mode === 'search' ? '/search' : '/listings'}
                  placeholder="Search data by topic, company, geography, or format"
                  onSearchEdit={handoffEnabled ? invalidateHandoff : undefined}
                  onSearchSubmit={handoffEnabled ? (path, params) => {
                    if (Object.keys(pendingPricesRef.current).length) return;
                    handoff.startSearch(path, params, searchParams);
                  } : undefined}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="space-y-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Filters</h2>
                <button
                  type="button"
                  onClick={() => {
                    invalidateHandoff();
                    if (priceTimerRef.current) clearTimeout(priceTimerRef.current);
                    priceTimerRef.current = null;
                    pendingPricesRef.current = {};
                    setLocalMinPrice('');
                    setLocalMaxPrice('');
                    router.push(pathname);
                  }}
                  className="text-xs font-medium text-[#3F51B5] hover:text-[#3F51B5]"
                >
                  Clear all
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="filter-category" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Category
              </label>
              <select
                id="filter-category"
                value={category}
                onChange={(event) => updateParams({ category: event.target.value })}
                className="w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
              >
                <option value="">All categories</option>
                {selectedCategoryIsHidden && (
                  <option value={category} disabled>
                    {formatMarketplaceCategoryName(category)}{waitingForCatalogFacets ? '' : ' (0)'}
                  </option>
                )}
                {categoryOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.name}{option.count !== null ? ` (${option.count})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <ListingLanguageSelect filter value={listingLanguage}
              onChange={value => updateParams({ listing_language: value })}
              className="w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
            />

            <div className="space-y-2">
              <label htmlFor="filter-data-type" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Data type
              </label>
              <select
                id="filter-data-type"
                value={dataType}
                onChange={(event) => updateParams({ data_type: event.target.value })}
                className="w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
              >
                <option value="">All formats</option>
                {selectedDataTypeIsMissing && (
                  <option value={dataType}>
                    {dataType.toUpperCase()}{waitingForCatalogFacets ? '' : curationV2 ? ' (0)' : ' (0 loaded)'}
                  </option>
                )}
                {dataTypeCounts.map(([value, count]) => (
                  <option key={value} value={value}>
                    {value.toUpperCase()} ({count})
                  </option>
                ))}
              </select>
              {!curationV2 && (dataTypeCounts.length > 0 || dataType) && (
                <p className="text-xs text-slate-400">Counts reflect loaded results only</p>
              )}
            </div>

            <div className="space-y-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500" id="price-range-label">
                Price range
              </span>
              <div className="grid grid-cols-2 gap-3" role="group" aria-labelledby="price-range-label">
                <div>
                  <label htmlFor="filter-min-price" className="sr-only">Minimum price</label>
                  <input
                    id="filter-min-price"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={localMinPrice}
                    onChange={(event) => {
                      setLocalMinPrice(event.target.value);
                      debouncePriceUpdate('min_price', event.target.value);
                    }}
                    placeholder="Min"
                    className="w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="filter-max-price" className="sr-only">Maximum price</label>
                  <input
                    id="filter-max-price"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={localMaxPrice}
                    onChange={(event) => {
                      setLocalMaxPrice(event.target.value);
                      debouncePriceUpdate('max_price', event.target.value);
                    }}
                    placeholder="Max"
                    className="w-full rounded-2xl border border-slate-200 px-3 py-2.5 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
                  />
                </div>
              </div>
              {priceStats && items.length > 0 && (
                <p className="text-xs text-slate-500">
                  Marketplace range: {formatPrice(priceStats.min)} to {formatPrice(priceStats.max)}
                </p>
              )}
            </div>
          </aside>

          <section className="min-w-0">
            <div className="flex flex-col gap-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {suggestionsOnly
                    ? `No exact matches for "${q}"`
                    : hasLegacySuggestions
                      ? `Marketplace suggestions for "${q}"`
                      : semanticMode && q
                        ? `Data results for "${q}"`
                        : 'Data results'}
                </p>
                {(isLoading || (resultsReady && !suggestionsOnly)) && (
                  <p className="mt-1 text-sm text-slate-500">
                    {isLoading ? 'Loading results...' : (
                      <>
                        {!usesServerTotal && hasNextPage ? 'Showing ' : ''}
                        {resultCount} {hasLegacySuggestions ? 'suggestion' : 'result'}{resultCount === 1 ? '' : 's'}
                        {dataType ? ` filtered to ${dataType.toUpperCase()}` : ''}
                      </>
                    )}
                  </p>
                )}
                {showQueryHints && suggestedQuery && (
                  <button
                    type="button"
                    onClick={() => updateParams({ q: suggestedQuery })}
                    className="mt-3 rounded-full border border-[#3F51B5] px-4 py-2 text-left text-sm font-semibold text-[#3F51B5] hover:bg-indigo-50"
                  >
                    {`Did you mean "${suggestedQuery}"?`}
                  </button>
                )}
                {showQueryHints && hint === 'no_results_try_other_words' && (
                  <p className="mt-2 text-sm text-slate-600">Try searching with different words.</p>
                )}
                {hasLegacySuggestions && (
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                    Suggestions are ranked by meaning and may be related rather than exact. Refine your search text or filters if they do not fit.
                  </p>
                )}
              </div>

              <label htmlFor="filter-sort" className="flex items-center gap-3 text-sm text-slate-500">
                <span>Sort</span>
                <select
                  id="filter-sort"
                  value={sort}
                  onChange={(event) => updateParams({ sort: event.target.value })}
                  className="rounded-2xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#3F51B5] focus:outline-none"
                >
                  {sortOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {isLoading && (
              <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 6 }).map((_, index) => (
                  <div
                    key={index}
                    className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-slate-100"
                  />
                ))}
              </div>
            )}

            {!isLoading && isError && (rateLimitError ? (
              <div role="status" className="mt-6 rounded-3xl border border-slate-200 bg-slate-50 px-6 py-16 text-center shadow-sm">
                <p className="text-lg font-semibold text-slate-900">{rateLimitError.message}</p>
                <button
                  type="button"
                  disabled={retryDelay > 0}
                  onClick={() => (retryResults ?? refetch)()}
                  className="mt-4 rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Retry
                </button>
              </div>
            ) : (
              <div className="mt-6 rounded-3xl border border-red-200 bg-red-50 px-6 py-16 text-center shadow-sm">
                <p className="text-lg font-semibold text-red-900">Something went wrong</p>
                <p className="mt-2 text-sm text-red-600">
                  {pagingError ?? customerLoadError("search results")}
                </p>
                <button
                  type="button"
                  onClick={() => (retryResults ?? refetch)()}
                  className="mt-4 rounded-full border border-red-300 bg-white px-5 py-2.5 text-sm font-medium text-red-700 transition-colors hover:bg-red-50"
                >
                  {restartRequired ? 'Restart results' : 'Retry'}
                </button>
              </div>
            ))}

            {emptyResults && hasNextPage && (
              <div className="mt-6 rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center shadow-sm">
                <p className="text-lg font-semibold text-slate-900">No matching data loaded yet</p>
                <p className="mt-2 text-sm text-slate-500">
                  Load more results to look for matches, or adjust the search text or filters.
                </p>
                {semanticMode && q && (
                  <Link
                    href="/listings"
                    className="mt-5 inline-flex rounded-full bg-[#3F51B5] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
                  >
                    Browse all marketplace listings
                  </Link>
                )}
              </div>
            )}

            {showRequestAction && (
              <div className="mt-6 rounded-3xl border border-slate-200 bg-slate-50 p-6">
                {exhaustedEmptyResults && (
                  <>
                    <p className="text-lg font-semibold text-slate-900">
                      {emptyLabel}
                    </p>
                    <p className="mt-2 text-sm text-slate-600">Try adjusting the search text or filters.</p>
                  </>
                )}
                <div className={`flex flex-wrap gap-3${exhaustedEmptyResults ? ' mt-4' : ''}`}>
                  <a
                    referrerPolicy="no-referrer"
                    href={requestHref}
                    className="rounded-full bg-[#3F51B5] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
                  >
                    Post a data request
                  </a>
                  <Link
                    href="/requests"
                    className="rounded-full border border-[#3F51B5] bg-white px-5 py-2.5 text-sm font-medium text-[#3F51B5] hover:bg-indigo-50"
                  >
                    Browse data requests
                  </Link>
                  {exhaustedEmptyResults && (
                    <Link
                      href="/listings"
                      className="rounded-full border border-[#3F51B5] bg-white px-5 py-2.5 text-sm font-medium text-[#3F51B5] hover:bg-indigo-50"
                    >
                      Browse all marketplace listings
                    </Link>
                  )}
                </div>
              </div>
            )}

            {handoff.screen.kind !== 'idle' && <BuyerRequestHandoff {...handoff} />}

            {isSponsoredSlotsEnabled() && resultsReady && !!sponsored?.length && (
              <SponsoredShelf items={sponsored} />
            )}

            {items.length > 0 && (
              <div className="mt-6">
                {suggestionsOnly && (
                  <h2 className="mb-4 text-lg font-semibold text-slate-900">Other datasets in the marketplace</h2>
                )}
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {items.map((item) => (
                    <MarketplaceListingCard key={item.id} listing={item} />
                  ))}
                </div>
              </div>
            )}

            {!isLoading && !isError && (hasNextPage || items.length > 0) && (
              <div className="mt-8 flex justify-center">
                {hasNextPage ? (
                  <button
                    type="button"
                    onClick={() => fetchNextPage()}
                    disabled={isFetchingNextPage}
                    className="rounded-full border border-slate-300 bg-white px-5 py-3 text-sm font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isFetchingNextPage ? 'Loading more...' : 'Load more'}
                  </button>
                ) : (
                  <p className="text-sm text-slate-400">You&apos;ve reached the end of the results.</p>
                )}
              </div>
            )}

            {hasQueryResults && semanticMode && !suggestionsOnly && (
              <p className="mt-4 text-center text-sm text-slate-600">
                Not what you need?{' '}
                <a href={requestHref} referrerPolicy="no-referrer" className="font-medium text-[#3F51B5] underline">
                  Post a data request
                </a>.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
