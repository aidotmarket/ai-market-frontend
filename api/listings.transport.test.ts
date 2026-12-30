import { afterEach, expect, it, vi } from 'vitest';
import { searchListings } from './listings';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ['enabled and eligible', 'true', 0, '&placement_format=shelf_v1'],
  ['enabled and ineligible', 'true', 12, ''],
  ['disabled', undefined, 0, ''],
] as const)('uses the shared credentialed search transport when %s', async (_, flag, offset, placement) => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
  const fetch = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValue(Response.json({ results: [] }));
  vi.stubGlobal('fetch', fetch);

  await searchListings('prices', { category: 'financial-data', limit: 12, offset });

  expect(fetch).toHaveBeenCalledTimes(1);
  const request = fetch.mock.calls[0][0];
  const url = new URL(request.url);
  expect(url.pathname).toBe('/api/v1/search/listings');
  expect(url.search).toBe(`?q=prices&category=financial-data&limit=12&offset=${offset}${placement}`);
  expect(request.credentials).toBe('include');
  expect(request.cache).toBe('no-store');
});
