'use client';

import {useEffect,useMemo,useState,useSyncExternalStore} from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryClient, type UseInfiniteQueryOptions } from '@tanstack/react-query';
import { listListings, listListingsPage, searchListings } from '@/api/listings';
import { MarketplaceRateLimitError, marketplaceRetry } from '@/api/marketplaceRateLimit';
import { catalogCurationV2Enabled, DATA_FULFILLMENT_TYPES, normalizeCatalogFormat, type CatalogSort } from '@/lib/marketplaceListings';
import { isExactSearchZero } from '@/lib/buyer-request-handoff';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { isAxiosError } from 'axios';
import type { ListingLanguage } from '@/lib/i18n/listing-language';
import type { FacetInfo, ListingListItem, ReviewedCatalogListing, SearchResultItem } from '@/types';

const PAGE_SIZE = 12;
let searchSequence = 0;

export type ResultItem = ListingListItem | SearchResultItem | ReviewedCatalogListing;

export interface UseSearchListingsParams {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  listingLanguage?: ListingLanguage;
  dataType?: string;
  sort?: CatalogSort;
  enabled?: boolean;
}

const continuationMessages = {
  listing_continuation_did_not_advance: 'Results stopped advancing. Restart to load a fresh set of results.',
  invalid_or_expired_listing_continuation: 'This results page expired. Restart to load current results.',
  listing_continuation_unavailable: 'More results are temporarily unavailable. Try again.',
} as const;

type ContinuationCode = keyof typeof continuationMessages;
class ListingContinuationError extends Error {
  constructor(readonly code: ContinuationCode) {
    super(continuationMessages[code]);
  }
}

function continuationError(error: unknown, curationV2: boolean) {
  const response = isAxiosError(error) ? error.response : undefined;
  const code = response?.data?.detail;
  if (curationV2 && code === 'invalid_or_expired_listing_continuation' && response?.status !== 422) return error;
  return typeof code === 'string' && Object.hasOwn(continuationMessages, code)
    ? new ListingContinuationError(code as ContinuationCode)
    : error;
}

type PageParam = string | number;
type ResultPage = {
  result: Awaited<ReturnType<typeof listListings>> | Awaited<ReturnType<typeof searchListings>>;
  cursor?: string;
  browseMetadata?: { total: number; facets: FacetInfo };
};
type SearchPage = ResultPage & {
  requestId: number;
  observedAt: number;
  observedAtMonotonic: number;
  observationEpoch: symbol | undefined;
};

function invalidContinuation(page: ResultPage, pageParams: unknown[], cursorPaging: boolean) {
  return page.cursor
    ? pageParams.includes(page.cursor)
    : (cursorPaging || pageParams.some(param => typeof param === 'string')) &&
      !Array.isArray(page.result) && page.result.has_more === true;
}

// Restoration invalidation must outlive route observers, just like the cache.
const restorationClocks = new WeakMap<QueryClient, ReturnType<typeof createRestorationClock>>();

// One browser listener pair serves clocks even while their hooks are unmounted.
// Weak references let discarded QueryClients release their restoration state.
const browserClocks = new Set<WeakRef<ReturnType<typeof createRestorationClock>>>();
let restorationListenersInstalled = false;

function registerRestorationClock(clock: ReturnType<typeof createRestorationClock>) {
  if (typeof window === 'undefined') return;
  browserClocks.add(new WeakRef(clock));
  if (restorationListenersInstalled) return;
  restorationListenersInstalled = true;
  const restore = () => {
    for (const reference of browserClocks) {
      const clock = reference.deref();
      if (clock) clock.recheck(true);
      else browserClocks.delete(reference);
    }
  };
  window.addEventListener('pageshow', event => {
    if (event.persisted) restore();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') restore();
  });
}

function createRestorationClock(client: QueryClient) {
  let refreshScheduled = false;
  const refresh = () => {
    if (refreshScheduled) return;
    refreshScheduled = true;
    // Let adjacent restoration events publish their latest epoch first. Explicit
    // cancellation also supersedes initial requests, where cancelRefetch alone
    // does not cancel a fetch without cached data. Infinite refetch reloads every
    // retained page, rather than just the page that happened to be in flight.
    queueMicrotask(() => {
      // Cancellation updates query state synchronously; start the replacement
      // in the same turn so the focus handler cannot start a competing fetch.
      void client.cancelQueries({ queryKey: ['marketplace-results'] });
      refreshScheduled = false;
      void client.refetchQueries(
        { queryKey: ['marketplace-results'], type: 'active' },
        { cancelRefetch: true },
      );
    });
  };
  let epoch: symbol | undefined;
  let wall = Date.now();
  let monotonic = performance.now();
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => epoch,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    recheck: (restored = false) => {
      const nextWall = Date.now();
      const nextMonotonic = performance.now();
      // A paused performance clock or wall-clock correction makes age uncertain.
      const clockGap = Math.abs((nextWall - wall) - (nextMonotonic - monotonic));
      wall = nextWall;
      monotonic = nextMonotonic;
      if (restored || clockGap >= 60_000) {
        epoch = Symbol('restoration');
        refresh();
        listeners.forEach(listener => listener());
      }
    },
  };
}

export function useSearchListings({
  q = '',
  category,
  minPrice,
  maxPrice,
  listingLanguage,
  dataType,
  sort = 'relevance',
  enabled = true,
}: UseSearchListingsParams) {
  const client = useQueryClient();
  const audience = useAuthStore(authSessionIdentity);
  let restorationClock = restorationClocks.get(client);
  if (!restorationClock) {
    restorationClock = createRestorationClock(client);
    restorationClocks.set(client, restorationClock);
    registerRestorationClock(restorationClock);
  }
  const restorationEpoch = useSyncExternalStore(
    restorationClock.subscribe, restorationClock.getSnapshot, restorationClock.getSnapshot,
  );
  const semanticMode = q.length > 0;
  const curationV2 = catalogCurationV2Enabled();
  const format = curationV2 ? normalizeCatalogFormat(dataType) : dataType;
  const serverSort = curationV2 ? sort : undefined;
  const cursorPaging = curationV2 || !!listingLanguage;
  const queryKey = useMemo(() => [
    'marketplace-results', semanticMode ? 'semantic' : 'browse', q, category, minPrice, maxPrice, listingLanguage, format, audience,
    ...(curationV2 ? ['cursor_v2', serverSort] : []),
  ], [semanticMode, q, category, minPrice, maxPrice, listingLanguage, format, audience, curationV2, serverSort]);
  const isExpiredCursor = (error: unknown) => curationV2 && error instanceof ListingContinuationError
    && error.code === 'invalid_or_expired_listing_continuation';

  const retry = marketplaceRetry(client, queryKey);
  const options = {
    queryKey,
    enabled: semanticMode ? q.length > 0 && enabled : enabled,
    initialPageParam: 0 as PageParam,
    staleTime: 0,
    // Drop inactive cursor windows so returning to a filter starts at page one.
    ...(curationV2 && { gcTime: 0 }),
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (count, error) => {
      // Page one may race a curation edit. Retry it once when there are no pages to discard.
      if (isExpiredCursor(error)) return count === 0 && !client.getQueryData(queryKey);
      return !(error instanceof ListingContinuationError) && retry(count, error);
    },
    queryFn: async (context, refuseFirstAttempt?: () => void) => {
      const { pageParam } = context;
      // A response started before restoration cannot certify the restored view.
      const observationEpoch = restorationClock.getSnapshot();
      const requestId = ++searchSequence;
      const filters = {
        category: category || undefined,
        min_price: minPrice,
        max_price: maxPrice,
        ...(curationV2
          ? { sort: serverSort, ...(format && { data_type: format }), pagination: 'cursor_v2' as const, signal: context.signal }
          : { fulfillment_type: DATA_FULFILLMENT_TYPES }),
        limit: PAGE_SIZE,
        ...(listingLanguage && { listing_language: listingLanguage }),
      };
      const offset = typeof pageParam === 'number' ? pageParam : 0;
      const cursor = typeof pageParam === 'string' ? pageParam : undefined;
      try {
        let page: ResultPage;
        if (semanticMode) {
          const params = { ...filters, ...(cursor ? { cursor } : { offset }) };
          const result = await (refuseFirstAttempt
            ? searchListings(q, params, refuseFirstAttempt)
            : searchListings(q, params));
          page = { result, cursor: result.next_cursor || undefined };
        } else if (cursorPaging || cursor) {
          const result = await listListingsPage({ ...filters, ...(cursor ? { cursor } : { skip: offset }) });
          page = { result: result.items, cursor: result.cursor };
          if ('total' in result) page.browseMetadata = { total: result.total, facets: result.facets };
        } else {
          page = { result: await listListings({ ...filters, skip: offset }) };
        }
        return { ...page, requestId, observedAt: Date.now(), observedAtMonotonic: performance.now(), observationEpoch };
      } catch (error) {
        throw continuationError(error, curationV2);
      }
    },
    getNextPageParam: (lastPage, allPages, lastPageParam, pageParams) => {
      if (invalidContinuation(lastPage, pageParams, cursorPaging)) return undefined;
      if (lastPage.cursor) return lastPage.cursor;
      if (cursorPaging || typeof lastPageParam === 'string') return undefined;

      const result = lastPage.result;
      // The unfiltered GET remains on offsets. Older servers lack has_more.
      if (!Array.isArray(result) && result.has_more !== undefined) {
        return result.has_more ? lastPageParam + PAGE_SIZE : undefined;
      }
      const pageItems = Array.isArray(result) ? result : result.results;
      if (pageItems.length < PAGE_SIZE) return undefined;
      const loadedCount = allPages.reduce((sum, page) =>
        sum + (Array.isArray(page.result) ? page.result.length : page.result.results.length), 0);
      if (!Array.isArray(result) && result.total > 0 && loadedCount >= result.total) return undefined;
      return loadedCount;
    },
  } satisfies UseInfiniteQueryOptions<SearchPage, Error, InfiniteData<SearchPage>, readonly unknown[], PageParam>;

  const query = useInfiniteQuery(options);
  const restarting = !query.isPlaceholderData && !!query.data && isExpiredCursor(query.error);
  useEffect(() => {
    const filter = { queryKey, exact: true };
    // Only the first observer of this error should reset the shared query.
    if (enabled && restarting && client.getQueryState(queryKey)?.error === query.error) {
      void client.resetQueries(filter);
    }
  }, [client, enabled, queryKey, query.error, restarting]);

  const [,setClock] = useState(0);
  useEffect(() => {
    const recheck = () => {
      restorationClock.recheck();
      setClock(tick => tick + 1);
    };
    const timer = setInterval(recheck, 60_000);
    return () => { clearInterval(timer); };
  }, [restorationClock]);
  // Appending a fresh page must never extend the life of older pages.
  // Monotonic elapsed time prevents clock rollback from extending visibility.
  // Wall time also expires suspended pages on platforms whose performance clock pauses.
  const expired = query.data?.pages.some(page => (
    restorationEpoch !== undefined && page.observationEpoch !== restorationEpoch
  ) || Math.max(
    performance.now() - page.observedAtMonotonic,
    Date.now() - page.observedAt
  ) >= 10 * 60_000) ?? false;
  const rawItems: ResultItem[] = expired || query.isPlaceholderData || restarting ? [] : filterDiscoverableItems(query.data?.pages.flatMap((page): ResultItem[] =>
    Array.isArray(page.result) ? page.result : page.result.results
  ) || []);

  const firstPage = query.isPlaceholderData || restarting ? undefined : query.data?.pages[0]?.result;
  const firstSearchPage = Array.isArray(firstPage) ? undefined : firstPage;
  const lastPage = restarting ? undefined : query.data?.pages.at(-1);
  const lastResult = query.isPlaceholderData ? undefined : lastPage?.result;
  const lastSearchPage = Array.isArray(lastResult) ? undefined : lastResult;
  const browseMetadata = query.isPlaceholderData ? undefined : lastPage?.browseMetadata;
  const facets = curationV2 ? (browseMetadata?.facets ?? lastSearchPage?.facets)
    : Array.isArray(firstPage) ? null : firstSearchPage?.facets;
  const total = browseMetadata?.total ?? lastSearchPage?.total ?? rawItems.length;
  const stalled = !query.isPlaceholderData && lastPage && invalidContinuation(lastPage, query.data?.pageParams ?? [], cursorPaging);
  const pagingError = query.error instanceof ListingContinuationError ? query.error
    : stalled && !query.error ? new ListingContinuationError('listing_continuation_did_not_advance') : null;
  const restartRequired = !!pagingError && pagingError.code !== 'listing_continuation_unavailable';

  const searchMetadata = semanticMode && enabled && query.isSuccess
    && !query.isPlaceholderData && !expired ? firstSearchPage : undefined;
  const queryHints = query.isFetching ? undefined : searchMetadata;

  const refreshingExpired = expired && query.isFetching;
  return {
    ...query,
    items: rawItems,
    sponsored: searchMetadata?.sponsored,
    isLoading: query.isLoading || query.isPlaceholderData || refreshingExpired || restarting,
    hasNextPage: !query.isPlaceholderData && !restarting && query.hasNextPage,
    isError: !refreshingExpired && !restarting && (query.isError || expired || !!pagingError),
    error: refreshingExpired || restarting ? null
      : expired && !(query.error instanceof MarketplaceRateLimitError)
        ? new Error('Refresh to load current marketplace results.')
        : pagingError ?? query.error,
    pagingError: pagingError?.message,
    restartRequired,
    retryResults: () => {
      if (restartRequired) return client.resetQueries({ queryKey, exact: true });
      if (query.isFetchNextPageError && !expired) return query.fetchNextPage();
      return query.refetch();
    },
    facets,
    total,
    matchState: searchMetadata?.match_state,
    suggestedQuery: queryHints?.suggested_query,
    hint: queryHints?.hint,
    searchObservation: queryHints && query.data && {
      id: query.data.pages[0].requestId,
      exactZero: isExactSearchZero(queryHints, q),
    },
    refreshForHandoff: async () => {
      const filter = { queryKey, exact: true };
      void client.cancelQueries(filter);
      let firstPage: Promise<SearchPage> | undefined;
      let starting = true;
      let refuse!: () => void;
      const refused = new Promise<undefined>(resolve => { refuse = () => resolve(undefined); });
      void client.fetchInfiniteQuery({
        ...options,
        queryFn: context => {
          if (!starting || firstPage || context.pageParam !== 0) return options.queryFn(context);
          // The ordinary API call can wait for refresh before dispatch or replay after a 401.
          firstPage = options.queryFn(context, refuse);
          return firstPage;
        },
      }).catch(() => { /* The ordinary observer handles search errors. */ });
      starting = false;
      // Cached, deduped and paused fetches give this submit no first request.
      if (!firstPage) return undefined;

      // The retryer's promise belongs to this fetch and rejects on cancellation,
      // even when fetchInfiniteQuery follows a replacement or returns cached data.
      const cache = client.getQueryCache();
      const startedQuery = cache.find<SearchPage, Error, InfiniteData<SearchPage>>(filter);
      const originalFetch = startedQuery?.promise;
      if (!originalFetch) return undefined;
      const evidence = await Promise.race([Promise.all([firstPage, originalFetch]), refused]);
      if (!evidence) return undefined;
      const [page, committed] = evidence;
      if (cache.find(filter) !== startedQuery || startedQuery.promise !== originalFetch
        || committed.pages[0]?.requestId !== page.requestId
        || Array.isArray(page.result) || !isExactSearchZero(page.result, q)) return undefined;
      return page.requestId;
    },
    semanticMode,
    pageSize: PAGE_SIZE,
  };
}

export function filterDiscoverableItems(items: ResultItem[]) {
  return items.filter((item) => !('status' in item) || item.status !== 'unlisted');
}
