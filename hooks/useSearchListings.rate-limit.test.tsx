// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MarketplaceRateLimitError } from '@/api/marketplaceRateLimit';
import { useMarketplaceCategoryFacets } from './useMarketplaceCategoryFacets';
import { useSearchListings } from './useSearchListings';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ api: { get } }));

const start = Date.UTC(2026, 11, 3, 12);
const empty = { data: { results: [], total: 0, match_state: 'no_matches' } };
let client: QueryClient;

function failure(status: number, retryAfter?: string) {
  const headers = new AxiosHeaders(retryAfter === undefined ? {} : { 'Retry-After': retryAfter });
  return new AxiosError('Request failed', undefined, undefined, undefined, {
    status, headers, data: {}, statusText: '', config: { headers: new AxiosHeaders() },
  });
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function advance(ms = 10) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'false');
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(start);
  get.mockReset().mockResolvedValue(empty);
  client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 1000 } } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  client.clear();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

it.each([
  ['delta seconds', '120', 120_000],
  ['HTTP date', new Date(start + 90_000).toUTCString(), 90_000],
  ['unexposed or absent header', undefined, 60_000],
  ['invalid header', '-1', 60_000],
  ['header that overflows in seconds', '9'.repeat(400), 60_000],
  ['header that overflows in milliseconds', '9'.repeat(306), 60_000],
] as const)('holds search requests until the %s cooldown expires', async (label, header, delay) => {
  const params = { q: label, category: 'science', minPrice: 5 };
  get.mockRejectedValueOnce(failure(429, header));
  const search = renderHook(() => useSearchListings(params), { wrapper });
  await advance(2000);
  expect(get).toHaveBeenCalledTimes(1);
  const error = search.result.current.error;
  expect(error).toBeInstanceOf(MarketplaceRateLimitError);
  expect(search.result.current.failureCount).toBe(1);

  await act(async () => { await search.result.current.refetch(); });
  await advance();
  expect(search.result.current.error).toBe(error);
  expect(get).toHaveBeenCalledTimes(1);

  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await advance();
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await advance();
  act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await advance();
  expect(get).toHaveBeenCalledTimes(1);

  search.unmount();
  client.clear();
  const remount = renderHook(() => useSearchListings(params), { wrapper });
  await advance();
  expect(remount.result.current.error).toBe(error);
  expect(get).toHaveBeenCalledTimes(1);

  const differentFilter = renderHook(() => useSearchListings({ ...params, category: 'finance' }), { wrapper });
  await advance();
  expect(differentFilter.result.current.matchState).toBe('no_matches');
  differentFilter.unmount();
  expect(get).toHaveBeenCalledTimes(2);

  await advance(delay - performance.now() - 1);
  await act(async () => { await remount.result.current.refetch(); });
  expect(get).toHaveBeenCalledTimes(2);
  await advance(1);
  await act(async () => { await remount.result.current.refetch(); });
  expect(get).toHaveBeenCalledTimes(3);
  expect(get).toHaveBeenLastCalledWith('/search/listings', expect.objectContaining({
    params: expect.objectContaining({ q: label, category: 'science', min_price: 5, offset: 0 }),
  }));
  await advance();
  expect(remount.result.current.isSuccess).toBe(true);
  expect(remount.result.current.matchState).toBe('no_matches');
});

it('holds a rate-limited facets request and retries ordinary search and facets errors once', async () => {
  get.mockRejectedValueOnce(failure(429, '5'));
  const facets = renderHook(useMarketplaceCategoryFacets, { wrapper });
  await advance(2000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(facets.result.current.failureCount).toBe(1);
  await act(async () => { await facets.result.current.refetch(); });
  expect(get).toHaveBeenCalledTimes(1);

  get.mockRejectedValueOnce(failure(503));
  const search = renderHook(() => useSearchListings({ q: 'ordinary failure' }), { wrapper });
  await advance(1200);
  expect(get).toHaveBeenCalledTimes(3);
  expect(search.result.current.matchState).toBe('no_matches');
  expect(search.result.current.items).toEqual([]);

  await advance(1800);
  get.mockRejectedValueOnce(failure(503)).mockResolvedValueOnce({ data: { categories: { science: 2 } } });
  act(() => { void facets.result.current.refetch(); });
  await advance(1200);
  expect(get).toHaveBeenCalledTimes(5);
  expect(facets.result.current.data).toEqual({ science: 2 });
});

it('holds pagination and page-zero refetches when a later page is rate limited', async () => {
  const firstPage = {
    data: {
      results: Array.from({ length: 12 }, (_, id) => ({ id: String(id) })),
      total: 13,
    },
  };
  get.mockResolvedValueOnce(firstPage).mockRejectedValueOnce(failure(429, '5'));
  const search = renderHook(() => useSearchListings({ q: 'paginated results' }), { wrapper });
  await advance();
  expect(search.result.current.hasNextPage).toBe(true);

  await act(async () => { await search.result.current.fetchNextPage(); });
  await advance();
  expect(search.result.current.error).toBeInstanceOf(MarketplaceRateLimitError);
  expect(get).toHaveBeenLastCalledWith('/search/listings', expect.objectContaining({
    params: expect.objectContaining({ offset: 12 }),
  }));
  await act(async () => {
    await search.result.current.refetch();
    await search.result.current.fetchNextPage();
  });
  expect(get).toHaveBeenCalledTimes(2);
});
