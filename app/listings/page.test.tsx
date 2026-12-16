import { PassThrough } from 'node:stream';
import { Children, isValidElement, Suspense } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BrowseListingsPage, { metadata } from './page';

vi.mock('@/components/search/MarketplaceSearchExperience', () => ({
  MarketplaceSearchExperience: ({ mode }: { mode: string }) => <div data-experience={mode} />,
}));

function mockPublicFeeds({ sitemapAvailable = true, hangingFeed }: { sitemapAvailable?: boolean; hangingFeed?: string } = {}) {
  const fetchMock = vi.fn(async (input: string, _options: RequestInit) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === hangingFeed) return new Promise<Response>(() => {});
    if (pathname === '/api/v1/public/sitemap-entries') {
      return sitemapAvailable
        ? Response.json({ entries: [{ slug: 'public-dataset' }, { slug: 'reviewed-dataset' }, { slug: 'last-dataset' }] })
        : new Response(null, { status: 503 });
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

async function serverHtml(params: Record<string, string> = {}, onShellChunk?: (html: string) => void) {
  const page = await BrowseListingsPage({ searchParams: Promise.resolve(params) });
  return new Promise<string>((resolve, reject) => {
    const output = new PassThrough();
    let html = '';
    output.setEncoding('utf8');
    output.on('data', chunk => {
      if (!html) onShellChunk?.(chunk);
      html += chunk;
    });
    output.on('end', () => resolve(html));
    output.on('error', reject);
    const stream = renderToPipeableStream(<html><head /><body>{page}</body></html>, {
      onShellReady: () => { if (onShellChunk) stream.pipe(output); },
      onAllReady: () => { if (!onShellChunk) stream.pipe(output); },
      onError: reject,
    });
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('/listings server HTML', () => {
  it('appends plain listing and category links using the public API and sitemap visibility', async () => {
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml();

    expect(html.indexOf('data-experience="browse"')).toBeLessThan(html.indexOf('All listings'));
    expect(html).toMatch(/<a href="\/listings\/public-dataset"[^>]*>Public Dataset<\/a>/);
    expect(html).toMatch(/<a href="\/listings\/reviewed-dataset"[^>]*>Reviewed &amp; Public<\/a>/);
    expect(html).toContain('href="/listings?category=technology"');
    expect(html).toContain('href="/listings?category=real-estate"');
    expect(html).not.toMatch(/\/listings\/(paused|withdrawn|test-seller)/);
    expect(html).toContain('rel="next" href="/listings?page=2"');
    expect(html).not.toContain('rel="prev"');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/listings\?page=1$/), { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/sitemap-entries$/), { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(metadata.alternates?.canonical).toBe('/listings');
  });

  it('keeps category and both pagination links even when every item on the page is excluded', async () => {
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', category: 'technology-web' });
    expect(html).toContain('rel="prev" href="/listings?category=technology-web"');
    expect(html).toContain('rel="next" href="/listings?category=technology-web&amp;page=3"');
    expect(html).not.toContain('/listings/non-public');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('page=2&category=technology-web'), { cache: 'no-store', signal: expect.any(AbortSignal) });

    const lastPage = await serverHtml({ page: '3', category: 'technology-web' });
    expect(lastPage).toContain('href="/listings/last-dataset"');
    expect(lastPage).not.toContain('rel="next"');
  });

  it.each(['true', 'false'])('forwards explicit SSR sort only with the FE flag on (%s)', async flag => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', flag);
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', category: 'technology-web', sort: 'price_desc' });
    const feed = new URL(fetchMock.mock.calls.find(([url]) => url.includes('/api/v1/public/listings'))![0]);
    expect(feed.searchParams.get('sort')).toBe(flag === 'true' ? 'price-desc' : null);
    expect(feed.searchParams.has('fulfillment_type')).toBe(false);
    const explicitSort = flag === 'true' ? '&amp;sort=price-desc' : '';
    expect(html).toContain(`rel="prev" href="/listings?category=technology-web${explicitSort}"`);
    expect(html).toContain(`rel="next" href="/listings?category=technology-web${explicitSort}&amp;page=3"`);
  });

  it('lets the flagged feed supply its default ranking and renders both sitemap-eligible shard links', async () => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/listings\?page=1$/), expect.anything());
    expect(html).toContain('href="/listings/public-dataset"');
    expect(html).toContain('href="/listings/reviewed-dataset"');
  });

  it('keeps the interactive browse page available when sitemap visibility cannot be checked', async () => {
    mockPublicFeeds({ sitemapAvailable: false });
    const html = await serverHtml();
    expect(html).toContain('data-experience="browse"');
    expect(html).not.toContain('/listings/public-dataset');
  });

  it('resets the index boundary when a filter changes on the same page and category', async () => {
    const boundaryKey = async (dataType: string) => {
      const page = await BrowseListingsPage({
        searchParams: Promise.resolve({ page: '2', category: 'technology-web', data_type: dataType }),
      });
      return Children.toArray(page.props.children)
        .filter(isValidElement)
        .find(child => child.type === Suspense)?.key;
    };

    const originalKey = await boundaryKey('csv');
    const nextKey = await boundaryKey('json');
    expect(originalKey).toBeDefined();
    expect(nextKey).toBeDefined();
    expect(nextKey).not.toBe(originalKey);
  });

  it.each(['/api/v1/public/listings', '/api/v1/public/sitemap-entries'])('streams browse immediately and omits the index when %s hangs', async (hangingFeed) => {
    const fetchMock = mockPublicFeeds({ hangingFeed });
    let receiveShell!: (html: string) => void;
    const shell = new Promise<string>(resolve => { receiveShell = resolve; });
    const complete = serverHtml({ page: '2', category: 'technology-web' }, receiveShell);

    expect(await shell).toContain('data-experience="browse"');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, { signal }] = fetchMock.mock.calls[0];
    expect(signal?.aborted).toBe(false);
    expect(fetchMock.mock.calls[1][1].signal).toBe(signal);

    expect(await complete).not.toContain('All listings');
    expect(signal?.aborted).toBe(true);
  });
});
