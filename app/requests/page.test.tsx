// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from '@/lib/format';
import { FALLBACK_MARKETPLACE_CATEGORIES, parseRequestCategories } from '@/lib/marketplaceCategories';
import { plainTextExcerpt } from '@/lib/plainTextExcerpt';
import BrowseRequestsPage from './page';

const { fetchDataRequests } = vi.hoisted(() => ({ fetchDataRequests: vi.fn() }));
vi.mock('@/lib/api', () => ({ fetchDataRequests }));

function request(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, slug: `request-${id}`, title: `Request ${id}`, description: `Data needed for ${id}`,
    categories: ['healthcare'], urgency: 'normal', price_range_min: 1000,
    price_range_max: 2000, currency: 'USD', status: 'open', buyer_display_name: null,
    created_at: '2026-10-01T12:00:00Z', updated_at: null, ...extra,
  };
}

async function renderPage(params: { page?: string; category?: string; search?: string } = {}) {
  return render(await BrowseRequestsPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  fetchDataRequests.mockReset();
});
afterEach(cleanup);

describe('public request browsing', () => {
  it('uses the same category values that the request forms submit for the example names', async () => {
    fetchDataRequests.mockResolvedValue({ items: [], total: 0 });
    await renderPage();
    const category = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' });
    const optionValues = Array.from(category.options, ({ value }) => value).filter(Boolean);
    const exampleNames = FALLBACK_MARKETPLACE_CATEGORIES.map(({ name }) => name).join(', ');

    expect(parseRequestCategories(exampleNames)).toEqual(optionValues);
  });

  it('keeps keyword and category in the public read, card, pagination and clear links', async () => {
    fetchDataRequests.mockResolvedValue({ items: [request('retail')], total: 80 });
    await renderPage({ page: '3', category: 'retail', search: 'sales & inventory' });
    expect(fetchDataRequests).toHaveBeenCalledExactlyOnceWith({ page: 3, per_page: 20, category: 'retail', search: 'sales & inventory' });
    expect(screen.getByRole('searchbox', { name: 'Keyword' })).toHaveProperty('value', 'sales & inventory');
    expect(screen.getAllByRole('combobox', { name: 'Category' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Request retail/ }).getAttribute('href'))
      .toBe('/requests/request-retail?page=3&category=retail&search=sales+%26+inventory');
    expect(screen.getByRole('link', { name: 'Previous' }).getAttribute('href'))
      .toBe('/requests?page=2&category=retail&search=sales+%26+inventory');
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href'))
      .toBe('/requests?page=4&category=retail&search=sales+%26+inventory');
    expect(screen.getByRole('link', { name: 'Clear filters' }).getAttribute('href')).toBe('/requests');
  });

  it.each([
    [{ category: '', search: ' ' }, '/requests'],
    [{ category: 'retail', search: '' }, '/requests?category=retail'],
    [{ category: '', search: ' sales & inventory ' }, '/requests?search=sales+%26+inventory'],
  ])('redirects empty or padded native GET filter values before fetching', async (params, href) => {
    await expect(BrowseRequestsPage({ searchParams: Promise.resolve(params) }))
      .rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;${href};307;` });
    expect(fetchDataRequests).not.toHaveBeenCalled();
  });

  it('shows a filtered empty state for a keyword with no matches', async () => {
    fetchDataRequests.mockResolvedValue({ items: [], total: 0 });
    await renderPage({ search: 'quantum' });
    const heading = screen.getByText('No requests match your filters');
    const emptyState = within(heading.parentElement!);
    expect(heading.classList.contains('text-gray-700')).toBe(true);
    const guidance = emptyState.getByText('Try a different keyword, clear your filters to browse all requests, or pick another category.');
    expect(guidance.classList.contains('text-gray-600')).toBe(true);
    expect(emptyState.getByRole('link', { name: 'View all requests' }).getAttribute('href')).toBe('/requests');
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(screen.queryByText('No open data requests right now')).toBeNull();
  });

  it.each(['retail', 'ReTaIl'])('shows four fulfilled examples for keyword %s when there are no open matches', async search => {
    fetchDataRequests.mockResolvedValue({ items: [], total: 0 });
    await renderPage({ search });

    const notice = screen.getByText('No open requests match these filters');
    expect(within(notice.parentElement!).getByRole('link', { name: 'View all requests' }).getAttribute('href')).toBe('/requests');
    const examples = screen.getByRole('region', { name: 'Fulfilled examples (not open)' });
    expect(within(examples).getAllByRole('heading', { level: 3, name: /retail/i })).toHaveLength(4);
    expect(within(examples).getAllByText('Fulfilled')).toHaveLength(4);
    expect(within(examples).getByText('Illustrative examples of past fulfilled requests. They are not open requests and do not link to a thread.')).toBeTruthy();
    for (const heading of within(examples).getAllByRole('heading', { level: 3 })) {
      expect(heading.classList.contains('line-clamp-2')).toBe(false);
    }
    expect(within(examples).queryByRole('link')).toBeNull();
  });

  it('shows the unavailable state when the board read times out', async () => {
    fetchDataRequests.mockRejectedValue(new DOMException('Timed out', 'TimeoutError'));
    await renderPage();
    expect(screen.getByText('Requests are unavailable')).toBeTruthy();
  });

  it.each([
    ['**Title: Licensed retail data**', '**Title: Licensed retail data**. Buyer description.', 'Licensed retail data'],
    ['**Title: Licensed retail transaction data for regional demand forecasting...', '**Title: Licensed retail transaction data for regional demand forecasting and inventory planning**. Buyer description.', 'Licensed retail transaction data for regional demand forecasting...'],
    ['**Title: Explicit title**', '**Title: Different title**. Buyer description.', 'Explicit title'],
    ['**', 'Buyer description.', 'Buyer data request'],
    ['Ordinary explicit title', '**Title: Different title**. Buyer description.', 'Ordinary explicit title'],
  ])('displays a plain-text title on the card: %s', async (title, description, display) => {
    const item = request('display', { title, description });
    fetchDataRequests.mockResolvedValue({ items: [item] });
    await renderPage();
    const heading = screen.getByRole('heading', { name: display });
    expect(heading.classList.contains('line-clamp-2')).toBe(true);
    const card = heading.closest('a')!;
    expect(card.getAttribute('href')).toBe('/requests/request-display');
    expect(within(card).getByText(plainTextExcerpt(description))).toBeTruthy();
    expect(item.title).toBe(title);
    expect(item.description).toBe(description);
  });

  it.each([true, false, undefined, 'true', 1, null])('tags only an explicit sample flag (%s) beside the card title', async is_sample => {
    const extra = is_sample === undefined ? {} : { is_sample };
    fetchDataRequests.mockResolvedValue({ items: [request('sample', extra), request('ordinary', { title: 'Synthetic data request' })] });
    await renderPage();
    const heading = screen.getByRole('heading', { name: 'Request sample' });
    const header = within(heading.parentElement!);
    expect(header.queryByText('(SAMPLE)') !== null).toBe(is_sample === true);
    expect(header.getByText('Normal')).toBeTruthy();
    expect(screen.queryAllByText('(SAMPLE)')).toHaveLength(is_sample === true ? 1 : 0);
    expect(screen.getByRole('link', { name: /Synthetic data request/ }).getAttribute('href')).toBe('/requests/request-ordinary');
  });

  const hiddenSampleSlugs = [
    'seeking-10-000-entirely-synthetic-retail-transaction-records-for-testing-a-d31ab91e',
    'seeking-a-fully-synthetic-retail-sales-dataset-for-testing-a-ce9be9aa',
    'i-need-a-fully-synthetic-retail-transactions-dataset-to-test-a-sales-15228d5e',
    'i-need-a-fully-synthetic-retail-sales-dataset-for-testing-a-demand-49e7b84c',
    'seeking-a-fully-synthetic-retail-transactions-dataset-for-testing-a-sales-047d7cd2',
    'i-need-a-fully-synthetic-retail-transactions-dataset-to-test-a-sales-07e5b9a4',
    'i-need-a-fully-synthetic-retail-transactions-dataset-for-testing-a-sales-9d78ecb4',
    'i-need-a-fully-synthetic-retail-sales-dataset-for-testing-a-demand-40b47d84',
  ];

  it('hides only the specified flagged requests and appends four example cards to the same grid', async () => {
    fetchDataRequests.mockResolvedValue({ items: [
      ...hiddenSampleSlugs.map((slug, i) => request(`hidden-${i}`, { slug, is_sample: true })),
      ...[false, undefined, 'true'].map((is_sample, i) =>
        request(`visible-${i}`, { slug: hiddenSampleSlugs[i], title: `Synthetic request ${i}`, is_sample })),
      request('other-sample', { slug: `${hiddenSampleSlugs[0]}-other`, is_sample: true }),
    ], total: 12 });
    await renderPage({ page: '1' });

    expect(screen.queryByRole('region', { name: 'Fulfilled examples' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Fulfilled examples' })).toBeNull();
    expect(screen.queryByText('These fictional requests show what a fulfilled request might look like.')).toBeNull();
    const liveLinks = screen.getAllByRole('link', { name: /Synthetic request \d|Request other-sample/ });
    expect(liveLinks).toHaveLength(4);
    expect(liveLinks.map(link => link.getAttribute('href'))).toEqual([
      ...hiddenSampleSlugs.slice(0, 3).map(slug => `/requests/${slug}?page=1`),
      `/requests/${hiddenSampleSlugs[0]}-other?page=1`,
    ]);
    expect(screen.queryByRole('link', { name: /Request hidden-/ })).toBeNull();
    expect(screen.getAllByText('(SAMPLE)')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
    const cards = screen.getAllByRole('article');
    expect(Array.from(liveLinks[0].parentElement!.children)).toEqual([...liveLinks, ...cards]);
    expect(cards.map(card => {
      const content = within(card);
      const heading = content.getByRole('heading', { level: 3 });
      expect(content.queryByText('Example')).toBeNull();
      const fulfilled = content.getByText('Fulfilled');
      const badges = fulfilled.parentElement!;
      expect(Array.from(badges.children)).toEqual([fulfilled]);
      expect(badges.parentElement).toBe(heading.parentElement);
      expect(heading.classList.contains('line-clamp-2')).toBe(false);
      expect(within(liveLinks[0]).getByRole('heading').classList.contains('line-clamp-2')).toBe(true);
      expect(card.querySelector('a, button, form, input, select, [tabindex], [role="button"]')).toBeNull();
      expect(Array.from(card.children)).toEqual([heading.parentElement]);
      expect(card.textContent).toBe(`${heading.textContent}Fulfilled`);
      return heading.textContent;
    })).toEqual([
      'Synthetic retail transaction records for a sales analytics dashboard',
      'Synthetic retail sales for a demand-forecasting demo',
      'Synthetic daily retail transactions for a sales analytics dashboard',
      'Synthetic retail sales and inventory for a demand-forecasting demo',
    ]);
  });

  it.each([
    { category: 'retai', search: 'retail' }, { page: '2', category: 'retail' },
  ])('omits examples on later pages or when the category does not match exactly (%j)', async params => {
    fetchDataRequests.mockResolvedValue({ items: [request('live')], total: 41 });
    await renderPage(params);
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByRole('link', { name: /Request live/ })).toBeTruthy();
  });

  it('offers the next upstream page when every first-page row is an excluded sample', async () => {
    fetchDataRequests.mockResolvedValue({ items: hiddenSampleSlugs.map((slug, i) => (
      request(`hidden-${i}`, { slug, is_sample: true })
    )), total: 21 });
    await renderPage({ category: 'retail', search: 'sales' });
    expect(screen.queryByRole('link', { name: /Request hidden-/ })).toBeNull();
    expect(screen.getByText('No requests on this page')).toBeTruthy();
    expect(screen.getByText('Try the next page.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View all requests' }).getAttribute('href')).toBe('/requests');
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href'))
      .toBe('/requests?page=2&category=retail&search=sales');
  });

  it('renders newest requests first with existing detail, budget and post links', async () => {
    fetchDataRequests.mockResolvedValue({ items: [
      request('older'), request('newer', {
        created_at: '2026-10-02T12:00:00Z', categories: ['finance', 'Custom category'], urgency: 'urgent', response_count: 2,
      }),
    ] });
    await renderPage();
    expect(fetchDataRequests).toHaveBeenCalledExactlyOnceWith({ page: 1, per_page: 20, category: undefined, search: undefined });
    const cards = screen.getAllByRole('link', { name: /Request (older|newer)/ });
    expect(cards.map(card => card.getAttribute('href'))).toEqual(['/requests/request-newer', '/requests/request-older']);
    expect(within(cards[0]).getByText('Data needed for newer')).toBeTruthy();
    expect(within(cards[0]).getByText('$1,000 – $2,000 USD')).toBeTruthy();
    expect(within(cards[0]).getByText('finance')).toBeTruthy();
    expect(within(cards[0]).getByText('Custom category')).toBeTruthy();
    const urgent = within(cards[0]).getByText('Urgent');
    expect(urgent.parentElement).toBe(within(cards[0]).getByRole('heading').parentElement);
    expect(within(cards[0]).getByText(formatDate('2026-10-02T12:00:00Z'))).toBeTruthy();
    expect(within(cards[0]).getByText('2 responses')).toBeTruthy();
    for (const card of cards) {
      expect(within(card).queryByText('Fulfilled')).toBeNull();
      expect(within(card).queryByText('Example')).toBeNull();
    }
    expect(within(cards[1]).getByText('healthcare')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Post a Data Request', description: 'Free account needed' }).getAttribute('href')).toBe('/requests/new');
    expect(screen.queryByText(/No open data requests|Requests are unavailable/)).toBeNull();
  });

  it.each([undefined, 'finance'])('shows null failure separately from empty results (category=%s)', async category => {
    fetchDataRequests.mockResolvedValue(null);
    await renderPage({ category });
    expect(screen.getByText('Requests are unavailable')).toBeTruthy();
    expect(screen.getByText('Please try again later.')).toBeTruthy();
    expect(screen.queryByText(/No open data requests|No requests match/)).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Post a Data Request' })).toHaveLength(1);
    expect((screen.getByRole('combobox', { name: 'Category' }) as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Apply filter' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([{ items: [], total: 0 }, { items: [] }, []])('labels the empty open board above fulfilled examples for %j', async payload => {
    fetchDataRequests.mockResolvedValue(payload);
    await renderPage();
    expect(screen.getByText('No open data requests right now')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Fulfilled examples (not open)' })).toBeTruthy();
    expect(screen.queryByText(/Be the first|No data requests yet/)).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Post a Data Request', description: 'Free account needed' })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'View all requests' })).toBeNull();
    expect(screen.queryByText('Requests are unavailable')).toBeNull();
  });

  it.each(['retail', 'Retail'])('shows four fulfilled examples and helps a buyer recover when category %s has no open requests', async category => {
    fetchDataRequests.mockResolvedValue({ items: [
      request('hidden', { slug: hiddenSampleSlugs[0], categories: ['retail'], is_sample: true }),
    ], total: 1 });
    const { rerender } = await renderPage({ category });
    expect(fetchDataRequests).toHaveBeenCalledExactlyOnceWith({ page: 1, per_page: 20, category, search: undefined });
    const notice = screen.getByText('No open requests match these filters');
    const examples = screen.getByRole('region', { name: 'Fulfilled examples (not open)' });
    expect(within(examples).getAllByRole('heading', { level: 3, name: /retail/i })).toHaveLength(4);
    expect(within(notice.parentElement!).getByRole('link', { name: 'View all requests' }).getAttribute('href')).toBe('/requests');
    expect(screen.getByRole('link', { name: 'Clear filters' }).getAttribute('href')).toBe('/requests');
    expect(screen.queryByText(/No data requests|Be the first|Requests are unavailable/)).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Post a Data Request' })).toHaveLength(1);

    fetchDataRequests.mockResolvedValue({ items: [request('unfiltered')] });
    rerender(await BrowseRequestsPage({ searchParams: Promise.resolve({}) }));
    expect((screen.getByRole('combobox', { name: 'Category' }) as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('link', { name: /Request unfiltered/ })).toBeTruthy();
  });

  it.each(['healthcare', 'finance', 'retail'])('submits keyword and category %s together with a native GET and resets pagination', async chosen => {
    fetchDataRequests.mockResolvedValue({ items: [] });
    await renderPage({ page: '4', category: 'technology' });
    const select = screen.getByRole('combobox', { name: 'Category' }) as HTMLSelectElement;
    expect(select.id).toBe('request-category');
    expect(select.value).toBe('technology');
    expect(Array.from(select.options, option => option.value)).toEqual([
      '', 'healthcare', 'finance', 'technology', 'retail', 'real-estate', 'marketing', 'government', 'other',
    ]);
    fireEvent.change(select, { target: { value: chosen } });
    const keyword = screen.getByRole('searchbox', { name: 'Keyword' });
    fireEvent.change(keyword, { target: { value: 'sales & inventory' } });
    const button = screen.getByRole('button', { name: 'Apply filter' }) as HTMLButtonElement;
    const form = button.form!;
    expect(button.type).toBe('submit');
    expect(select.form).toBe(form);
    expect(form.method).toBe('get');
    expect(form.getAttribute('action')).toBe('/requests');
    const submitted = new FormData(form);
    expect(Array.from(submitted.entries())).toEqual([['search', 'sales & inventory'], ['category', chosen]]);
    const destination = new URL(form.action);
    destination.search = new URLSearchParams(Array.from(submitted, ([key, value]) => [key, String(value)])).toString();
    expect(destination.pathname).toBe('/requests');
    expect(destination.searchParams.has('page')).toBe(false);
    cleanup();
    await renderPage(Object.fromEntries(destination.searchParams));
    expect(fetchDataRequests).toHaveBeenLastCalledWith({ page: 1, per_page: 20, category: chosen, search: 'sales & inventory' });
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe(chosen);
  });

  it('preserves category in pagination and handles the legacy array payload', async () => {
    fetchDataRequests.mockResolvedValue(Array.from({ length: 20 }, (_, index) => request(String(index))));
    await renderPage({ page: '2', category: 'healthcare' });
    expect(screen.getByRole('link', { name: 'Previous' }).getAttribute('href')).toBe('/requests?page=1&category=healthcare');
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/requests?page=3&category=healthcare');
  });

  it.each([20, 40])('omits Next on a full final page (total=%s)', async total => {
    fetchDataRequests.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => request(String(i))), total });
    await renderPage({ page: String(total / 20), category: 'healthcare' });
    expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
    if (total === 40) {
      expect(screen.getByRole('link', { name: 'Previous' }).getAttribute('href')).toBe('/requests?page=1&category=healthcare');
    }
  });

  it.each([1, 20])('uses total to offer Next on a nonfinal page with %s items', async count => {
    fetchDataRequests.mockResolvedValue({ items: Array.from({ length: count }, (_, i) => request(String(i))), total: 41 });
    await renderPage({ page: '2', category: 'finance' });
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/requests?page=3&category=finance');
  });

  it.each([undefined, null, -1, 1.5, NaN, Infinity, '40', Number.MAX_SAFE_INTEGER + 1])(
    'falls back to full-page paging for an untrustworthy total (%s)', async total => {
      fetchDataRequests.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => request(String(i))), total });
      await renderPage();
      expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/requests?page=2');
      cleanup();
      fetchDataRequests.mockResolvedValue({ items: [request('short')], total });
      await renderPage();
      expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
    }
  );

  it.each([0, 1])('trusts a valid total (%s) instead of the full-page fallback', async total => {
    fetchDataRequests.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => request(String(i))), total });
    await renderPage();
    expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
  });

  it.each([
    [undefined, { items: [], total: 40 }], ['finance', { items: [], total: 40 }],
    ['finance', []], ['finance', { items: [] }],
  ])('offers category-preserving recovery on an empty later page (category=%s, payload=%j)', async (category, payload) => {
    fetchDataRequests.mockResolvedValue(payload);
    await renderPage({ page: '4', category });
    expect(screen.getByText('No requests on this page')).toBeTruthy();
    expect(screen.queryByText(/No open data requests|No requests match this category/)).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Post a Data Request' })).toHaveLength(1);
    const suffix = category ? '&category=finance' : '';
    expect(screen.getByRole('link', { name: 'First page' }).getAttribute('href')).toBe(`/requests?page=1${suffix}`);
    expect(screen.getByRole('link', { name: 'Previous' }).getAttribute('href')).toBe(`/requests?page=3${suffix}`);
    expect(screen.queryByRole('link', { name: 'Clear filters' })?.getAttribute('href')).toBe(category ? '/requests' : undefined);
    expect(screen.queryByRole('link', { name: 'View all requests' })?.getAttribute('href')).toBe(category ? '/requests' : undefined);
    expect(screen.queryByRole('link', { name: 'Next' })).toBeNull();
  });

  it.each([undefined, 'finance'])('keeps later-page failures separate from empty-page recovery (category=%s)', async category => {
    fetchDataRequests.mockResolvedValue(null);
    await renderPage({ page: '3', category });
    expect(screen.getByText('Requests are unavailable')).toBeTruthy();
    expect(screen.queryByText('No requests on this page')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Previous' })).toBeNull();
  });

  it.each(['', 'abc', '2junk', '1.5', '0', '-2', 'Infinity', '9007199254740992', '1e2', '0x10', ' 2 '])(
    'normalizes invalid page %j to the first page before fetching and linking', async page => {
      fetchDataRequests.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => request(String(i))), total: 40 });
      await renderPage({ page, category: 'finance' });
      expect(fetchDataRequests).toHaveBeenCalledExactlyOnceWith({ page: 1, per_page: 20, category: 'finance', search: undefined });
      expect(screen.queryByRole('link', { name: 'Previous' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/requests?page=2&category=finance');
    }
  );

  it.each([
    ['absent', {}, null], ['zero', { response_count: 0 }, '0 responses'],
    ['one', { response_count: 1 }, '1 response'], ['plural', { response_count: 3 }, '3 responses'],
    ['negative', { response_count: -1 }, null], ['NaN', { response_count: NaN }, null],
    ['infinity', { response_count: Infinity }, null], ['string', { response_count: '2' }, null],
    ['null', { response_count: null }, null],
  ])('renders only known valid response counts: %s', async (_name, extra, expected) => {
    fetchDataRequests.mockResolvedValue({ items: [request('count', extra)] });
    await renderPage();
    const card = screen.getByRole('link', { name: /Request count/ });
    if (expected) expect(within(card).getByText(expected)).toBeTruthy();
    else expect(card.textContent).not.toMatch(/response/);
  });
});
