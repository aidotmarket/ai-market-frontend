import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BrowseListingsPage, { metadata } from './page';

vi.mock('@/components/search/MarketplaceSearchExperience', () => ({
  MarketplaceSearchExperience: ({ mode }: { mode: string }) => <div data-experience={mode} />,
}));

function mockPublicFeeds({ sitemapAvailable = true } = {}) {
  const fetchMock = vi.fn(async (input: string) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === '/api/v1/public/sitemap-entries') {
      return sitemapAvailable
        ? Response.json({ entries: [{ slug: 'public-dataset' }, { slug: 'reviewed-dataset' }, { slug: 'last-dataset' }] })
        : new Response(null, { status: 503 });
    }
    if (pathname === '/api/v1/search/facets') {
      return Response.json({ categories: { 'technology-web': 2, 'Science & Research': 1 } });
    }
    if (pathname === '/api/v1/public/listings') {
      const page = Number(searchParams.get('page'));
      return Response.json({
        items: page === 2 ? [{ slug: 'non-public', title: 'Non-public Dataset' }] : page === 3
          ? [{ slug: 'last-dataset', title: 'Last Dataset' }]
          : [
            { slug: 'public-dataset', title: 'Public Dataset' },
            { slug: 'reviewed-dataset', public_fields: { title: 'Reviewed & Public' } },
            { slug: 'paused', title: 'Paused Dataset' },
            { slug: 'withdrawn', title: 'Withdrawn Dataset' },
            { slug: 'test-seller', title: 'Test Seller Dataset' },
          ],
        pagination: { page, has_prev: page > 1, has_next: page < 3 },
      });
    }
    throw new Error(`Unexpected request ${input}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function serverHtml(params: Record<string, string> = {}) {
  return renderToStaticMarkup(await BrowseListingsPage({ searchParams: Promise.resolve(params) }));
}

afterEach(() => vi.unstubAllGlobals());

describe('/listings server HTML', () => {
  it('appends plain listing and category links using the public API and sitemap visibility', async () => {
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml();

    expect(html.indexOf('data-experience="browse"')).toBeLessThan(html.indexOf('All listings'));
    expect(html).toMatch(/<a href="\/listings\/public-dataset"[^>]*>Public Dataset<\/a>/);
    expect(html).toMatch(/<a href="\/listings\/reviewed-dataset"[^>]*>Reviewed &amp; Public<\/a>/);
    expect(html).toContain('href="/listings?category=technology-web"');
    expect(html).toContain('href="/listings?category=Science+%26+Research"');
    expect(html).not.toMatch(/\/listings\/(paused|withdrawn|test-seller)/);
    expect(html).toContain('rel="next" href="/listings?page=2"');
    expect(html).not.toContain('rel="prev"');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/listings\?page=1$/), { cache: 'no-store' });
    expect(metadata.alternates?.canonical).toBe('/listings');
  });

  it('keeps category and both pagination links even when every item on the page is excluded', async () => {
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', category: 'technology-web' });
    expect(html).toContain('rel="prev" href="/listings?category=technology-web"');
    expect(html).toContain('rel="next" href="/listings?category=technology-web&amp;page=3"');
    expect(html).not.toContain('/listings/non-public');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('page=2&category=technology-web'), { cache: 'no-store' });

    const lastPage = await serverHtml({ page: '3', category: 'technology-web' });
    expect(lastPage).toContain('href="/listings/last-dataset"');
    expect(lastPage).not.toContain('rel="next"');
  });

  it('keeps the interactive browse page available when sitemap visibility cannot be checked', async () => {
    mockPublicFeeds({ sitemapAvailable: false });
    const html = await serverHtml();
    expect(html).toContain('data-experience="browse"');
    expect(html).not.toContain('/listings/public-dataset');
  });
});
