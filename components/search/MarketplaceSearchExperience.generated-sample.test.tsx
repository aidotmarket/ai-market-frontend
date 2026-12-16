// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SearchResultItem } from '@/types';
import estateInventory from '@/tests/fixtures/estate/public-surface-inventory-estate-v1.json';
const state = vi.hoisted(() => ({mode: 'browse', sort: '', items: [] as SearchResultItem[]}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.mode === 'browse' ? '/listings' : '/search',
  useRouter: () => ({replace: vi.fn(), push: vi.fn()}),
  useSearchParams: () => {
    const params = new URLSearchParams(state.mode === 'browse' ? '' : 'q=example');
    if (state.sort) params.set('sort', state.sort);
    return params;
  },
}));
vi.mock('@/hooks/useSearchListings', () => ({useSearchListings: () => ({items: state.items, total: state.items.length, semanticMode: state.mode === 'search', facets: null, isLoading: false, isError: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn()})}));
vi.mock('@/hooks/useMarketplaceCategoryFacets', () => ({useMarketplaceCategoryFacets: () => ({data: {}, isError: false})}));
vi.mock('@/components/search/SearchForm', () => ({SearchForm: () => <div>Search</div>}));
import { MarketplaceSearchExperience } from './MarketplaceSearchExperience';
afterEach(() => {
  cleanup();
  state.sort = '';
});
it.each(['browse', 'search'])('renders actual %s cards without public retained sample claims', mode => {
  state.mode = mode;
  const base: SearchResultItem = {id: 'sample', slug: 'sample', title: 'Sample identity', description: 'RETAINED_UNSUPPORTED', short_description: 'RETAINED_UNSUPPORTED', category: 'Business', price: 2500, privacy_score: 9, compliance_status: 'HIPAA', data_format: 'csv', source_row_count: 8400, tags: ['RETAINED_UNSUPPORTED'], generated_sample: {label: 'SAMPLE', display_only: true}, purchasable: false, purchase_hold_reason: 'generated_sample_display_only'};
  const peer = {...base, id: 'ordinary', slug: 'ordinary', title: 'Ordinary peer', short_description: 'Ordinary description', price: 12, purchasable: true, purchase_hold_reason: null};
  delete peer.generated_sample;
  state.items = [base, peer];
  render(<MarketplaceSearchExperience mode={mode as 'browse' | 'search'} />);
  const sample = screen.getByRole('heading', {name: 'SAMPLE — Sample identity'}).closest('a')!;
  expect(within(sample).getByText('Not for sale')).toBeTruthy();
  expect(sample.textContent).not.toMatch(/RETAINED_UNSUPPORTED|2500|8400|Privacy:/);
  const ordinary = screen.getByRole('heading', {name: 'Ordinary peer'}).closest('a')!;
  expect(ordinary.textContent).toContain('$12');
  expect(ordinary.textContent).toContain('Ordinary description');
});

it.each([
  ['browse', 'price-asc'], ['browse', 'price-desc'],
  ['search', 'price-asc'], ['search', 'price-desc'],
] as const)('renders and sorts ordinary and backend-shaped estate results on %s with %s', async (mode, sort) => {
  state.mode = mode;
  state.sort = sort;
  const ordinary = {id: 'ordinary', slug: 'ordinary', title: 'Ordinary dataset',
    price: 12, category: 'financial-data', short_description: 'Ordinary description'};
  const estate = {...estateInventory, id: '00000000-0000-4000-8000-000000000003', slug: 'estate',
    public_fields: {...estateInventory.public_fields, title: 'Reviewed estate',
      description: 'Estate description', price: '25.50', category: 'real-estate-property'}};
  const ascending = sort === 'price-asc';
  state.items = await Response.json(ascending ? [estate, ordinary] : [ordinary, estate]).json();
  render(<MarketplaceSearchExperience mode={mode}/>);
  const titles = screen.getAllByRole('heading', {name: /^(Ordinary dataset|Reviewed estate)$/})
    .map(heading => heading.textContent);
  expect(titles).toEqual(ascending ? ['Ordinary dataset', 'Reviewed estate'] : ['Reviewed estate', 'Ordinary dataset']);
  for (const [title, price, category] of [
    ['Ordinary dataset', '$12.00', 'Financial data'],
    ['Reviewed estate', '$25.50', 'Real estate & property'],
  ]) {
    const card = screen.getByRole('heading', {name: title}).closest('a')!;
    expect(within(card).getByText(price)).toBeTruthy();
    expect(within(card).getByText(category)).toBeTruthy();
  }
});
