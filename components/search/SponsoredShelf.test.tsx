// @vitest-environment jsdom
import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiscoverySearchResultItem, SponsoredShelfItem } from '@/types';
import { MarketplaceSearchExperience } from './MarketplaceSearchExperience';
import { SponsoredShelf } from './SponsoredShelf';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/search',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('q=market'),
}));
vi.mock('./SearchForm', () => ({ SearchForm: () => null }));
vi.mock('@/hooks/useMarketplaceCategoryFacets', () => ({
  useMarketplaceCategoryFacets: () => ({ data: {}, isError: false }),
}));

const organic: DiscoverySearchResultItem = {
  id: 'organic', title: 'Market data', slug: 'market', category: 'finance', price: 10,
  description: null, short_description: null, privacy_score: null, compliance_status: null,
  data_format: null, source_row_count: null, tags: null,
};
const first: SponsoredShelfItem = {
  slot_position: 1, scope_type: 'global', scope_key: 'all', disclosure_label: 'Sponsored',
  approved_public_label: 'Data Shop', approved_payer_label: 'Shop LLC',
  period_start: '2030-01-01T00:00:00Z', period_end: '2030-01-08T00:00:00Z',
  match_explanation: 'Paid placement', why_seeing_this: { sponsor: 'Data Shop', payer: 'Shop LLC', basis: 'Matching your search' },
  listing: { ...organic, id: 'ad', slug: 'ad', title: 'Paid data' }, serve_token: 'first',
};
const second: SponsoredShelfItem = {
  ...first, slot_position: 2, serve_token: 'second', approved_public_label: 'Company', approved_payer_label: 'Company',
  listing: {
    id: 'reviewed', slug: 'reviewed', canonical_url: '/listings/reviewed', public_fields: { title: 'Reviewed data', price: '12' },
    presentation_version: 'seller-listing-review-v3-authority-vector-v1', inventory_version: 'public-surface-inventory-v2',
    rendered_html: '', render_hash: '',
  },
};

async function search(sponsored?: SponsoredShelfItem[]) {
  api.get.mockResolvedValue({ data: {
    results: [organic], total: 1, has_more: false, sponsored, facets: { categories: {}, price: { min: 10, max: 10 } },
  } });
  const client = new QueryClient();
  render(
    <StrictMode>
      <QueryClientProvider client={client}><MarketplaceSearchExperience mode="search" /></QueryClientProvider>
    </StrictMode>
  );
  await screen.findByRole('heading', { name: 'Market data' });
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  api.get.mockReset();
  api.post.mockReset().mockRejectedValue(new Error('Offline'));
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it('keeps the organic UI and request unchanged with the flag off even if sponsored data arrives', async () => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', undefined);
  await search([first]);
  expect(screen.queryByText('Sponsored')).toBeNull();
  expect(screen.queryByText('Paid data')).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
  expect(api.get).toHaveBeenLastCalledWith('/search/listings', expect.objectContaining({
    fetchOptions: { cache: 'no-store' },
  }));
  expect(api.get.mock.lastCall![1].params).not.toHaveProperty('placement_format');
});

it.each([undefined, []])('omits empty shelves for %j', async sponsored => {
  await search(sponsored);
  expect(screen.queryByText('Sponsored')).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
});

it('separates sponsored cards, discloses the payer and records each token once in Strict Mode', async () => {
  await search([first, second]);
  expect(api.get).toHaveBeenLastCalledWith('/search/listings', expect.objectContaining({
    params: expect.objectContaining({ placement_format: 'shelf_v1', offset: 0, sort: 'relevance' }),
    fetchOptions: { cache: 'no-store' },
  }));
  const shelf = screen.getByRole('region', { name: 'Sponsored' });
  const [paid, reviewed] = within(shelf).getAllByRole('article');
  expect(paid.textContent).toContain('Data Shop · Paid for by Shop LLC');
  expect(reviewed.textContent).toContain('Company');
  expect(reviewed.textContent).not.toContain('Paid for by Company');
  expect(within(shelf).getAllByText('Sponsored')).toHaveLength(3);
  expect(within(shelf).queryByText('Market data')).toBeNull();
  expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent))
    .toEqual(['Paid data', 'Reviewed data', 'Market data']);
  const options = {
    adapter: 'fetch', withCredentials: true, skipAuthReplay: true,
    fetchOptions: { credentials: 'include', cache: 'no-store', keepalive: false },
  };
  expect(api.post).toHaveBeenCalledTimes(2);
  for (const serve_token of ['first', 'second']) {
    expect(api.post).toHaveBeenCalledWith('/sponsored-slots/events', { serve_token, kind: 'impression' }, options);
  }
  const summary = within(paid).getByText('Why am I seeing this?');
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
  expect(within(paid).getByText('Sponsored by Data Shop')).toBeTruthy();
  expect(within(paid).getByText('Paid for by Shop LLC')).toBeTruthy();
  expect(within(paid).getByText('Matching your search')).toBeTruthy();
  expect(api.post).toHaveBeenCalledTimes(2);
  const link = within(paid).getByRole('link');
  expect(link.getAttribute('href')).toBe('/listings/ad');
  link.addEventListener('click', event => event.preventDefault());
  fireEvent.click(link);
  expect(api.post).toHaveBeenCalledTimes(3);
  expect(api.post).toHaveBeenLastCalledWith('/sponsored-slots/events', { serve_token: 'first', kind: 'click' }, {
    ...options, fetchOptions: { ...options.fetchOptions, keepalive: true },
  });
});

it('keeps the disclosure open and records the new impression when a serve token rotates', () => {
  const { rerender } = render(<SponsoredShelf items={[first]} />);
  fireEvent.click(screen.getByText('Why am I seeing this?'));
  const refreshed = { ...first, serve_token: 'refreshed' };
  rerender(<SponsoredShelf items={[refreshed]} />);
  expect(screen.getByText('Why am I seeing this?').closest('details')?.open).toBe(true);
  expect(api.post).toHaveBeenCalledTimes(2);
  expect(api.post).toHaveBeenLastCalledWith('/sponsored-slots/events', {
    serve_token: 'refreshed', kind: 'impression',
  }, expect.anything());
});
