import { PassThrough } from 'node:stream';
import Link from 'next/link';
import { Children, isValidElement, Suspense } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BrowseListingsPage, { metadata } from './page';

vi.mock('@/components/search/MarketplaceSearchExperience', () => ({
  MarketplaceSearchExperience: ({ mode }: { mode: string }) => (
    <div data-experience={mode}>
      <Link href="/listings/public-dataset">Public Dataset</Link>
    </div>
  ),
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
      if (page > 3) {
        return Response.json({ items: [], pagination: { page, has_prev: true, has_next: false } });
      }
      return Response.json({
        items: page === 2 ? [
          { slug: 'non-public', title: 'Non-public Dataset' },
          ...(!searchParams.has('category') ? [{ slug: 'last-dataset', title: 'Last Dataset' }] : []),
        ] : page === 3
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

async function serverHtml(params: Record<string, string | undefined> = {}, onShellChunk?: (html: string) => void) {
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

function linkedParams(html: string, label: string) {
  const href = html.match(new RegExp(`<a [^>]*href="([^"]+)"[^>]*>${label}</a>`))?.[1];
  if (!href) throw new Error(`Missing link: ${label}`);
  return Object.fromEntries(new URL(href.replaceAll('&amp;', '&'), 'https://ai.market').searchParams);
}

describe('/listings server HTML', () => {
  it('renders each listing title once on browse and in the directory', async () => {
    mockPublicFeeds();
    const browse = await serverHtml();
    expect(browse.match(/>Public Dataset</g)).toHaveLength(1);

    const directory = await serverHtml(linkedParams(browse, 'All listings'));
    expect(directory.match(/>Public Dataset</g)).toHaveLength(1);
  });

  it('follows Next page to new listings without repeating the first browse cards', async () => {
    mockPublicFeeds();
    const first = await serverHtml({ page: '1' });
    const next = await serverHtml(linkedParams(first, 'Next page'));

    expect(next).toContain('href="/listings/last-dataset"');
    expect(next).not.toContain('href="/listings/public-dataset"');
    expect(next).not.toContain('data-experience="browse"');

    const previous = await serverHtml(linkedParams(next, 'Previous page'));
    expect(previous).toContain('href="/listings/public-dataset"');
    expect(previous).not.toContain('data-experience="browse"');
  });

  it('renders plain listing and category links using the public API and sitemap visibility', async () => {
    const fetchMock = mockPublicFeeds();
    const browse = await serverHtml();
    expect(fetchMock).not.toHaveBeenCalled();
    const html = await serverHtml(linkedParams(browse, 'All listings'));

    expect(html).toMatch(/href="\/listings"[^>]*>Browse with filters<\/a>/);
    expect(html).toMatch(/<a href="\/listings\/public-dataset"[^>]*>Public Dataset<\/a>/);
    expect(html).toMatch(/<a href="\/listings\/reviewed-dataset"[^>]*>Reviewed &amp; Public<\/a>/);
    expect(html).toContain('href="/listings?category=technology&amp;page=1"');
    expect(html).toContain('href="/listings?category=real-estate&amp;page=1"');
    expect(html).not.toMatch(/\/listings\/(paused|withdrawn|test-seller)/);
    expect(html).toContain('rel="next" href="/listings?page=2"');
    expect(html).not.toContain('rel="prev"');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/listings\?page=1$/), { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/sitemap-entries$/), { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(metadata.alternates?.canonical).toBe('/listings');
  });

  it('shows the empty state and keeps both pagination links when every item is excluded', async () => {
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', category: 'technology-web' });
    expect(html).toContain('No listings on this page.');
    expect(html).toMatch(/href="\/listings\?page=1"[^>]*>Go to the first page<\/a>/);
    expect(html).toContain('rel="prev" href="/listings?category=technology-web&amp;page=1"');
    expect(html).toContain('rel="next" href="/listings?category=technology-web&amp;page=3"');
    expect(html).not.toContain('/listings/non-public');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('page=2&category=technology-web'), { cache: 'no-store', signal: expect.any(AbortSignal) });

    const lastPage = await serverHtml({ page: '3', category: 'technology-web' });
    expect(lastPage).toContain('href="/listings/last-dataset"');
    expect(lastPage).not.toContain('No listings on this page.');
    expect(lastPage).not.toContain('rel="next"');
  });

  it('links back to the first directory page when the API returns an empty page', async () => {
    mockPublicFeeds();
    const html = await serverHtml({ page: '4', category: 'technology-web' });

    expect(html).toContain('No listings on this page.');
    expect(html).toMatch(/href="\/listings\?page=1"[^>]*>Go to the first page<\/a>/);
  });

  it('routes paged sort URLs to interactive browse when catalog curation is off', async () => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'false');
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', sort: 'price-asc' });
    expect(html).toContain('data-experience="browse"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards sort and keeps sorted pagination in the directory when catalog curation is on', async () => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '2', category: 'technology-web', sort: 'price_desc' });
    expect(html).not.toContain('data-experience="browse"');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v1\/public\/listings\?page=2&category=technology-web&sort=price-desc$/),
      expect.anything(),
    );
    expect(linkedParams(html, 'Previous page')).toEqual({ category: 'technology-web', sort: 'price-desc', page: '1' });
    const nextParams = linkedParams(html, 'Next page');
    expect(nextParams).toEqual({ category: 'technology-web', sort: 'price-desc', page: '3' });

    const next = await serverHtml(nextParams);
    expect(next).toContain('href="/listings/last-dataset"');
    expect(next).not.toContain('data-experience="browse"');
  });

  it('lets the flagged feed supply its default ranking and renders both sitemap-eligible shard links', async () => {
    vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
    const fetchMock = mockPublicFeeds();
    const html = await serverHtml({ page: '1' });
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/public\/listings\?page=1$/), expect.anything());
    expect(html).toContain('href="/listings/public-dataset"');
    expect(html).toContain('href="/listings/reviewed-dataset"');
  });

  it('keeps the interactive browse page available when sitemap visibility cannot be checked', async () => {
    const fetchMock = mockPublicFeeds({ sitemapAvailable: false });
    const browse = await serverHtml();
    expect(browse).toContain('data-experience="browse"');
    expect(fetchMock).not.toHaveBeenCalled();
    const directory = await serverHtml(linkedParams(browse, 'All listings'));
    expect(directory).toContain('The listings directory is temporarily unavailable.');
    expect(directory).not.toContain('/listings/public-dataset');
  });

  it.each([{ listing_language: 'es' }, { per_page: '12', offset: '12', cursor: 'old' }])(
    'keeps interactive browse for paged URLs with %o',
    async params => {
      vi.stubEnv('NEXT_PUBLIC_CATALOG_CURATION_V2', 'true');
      const fetchMock = mockPublicFeeds();
      const html = await serverHtml({ page: '2', sort: 'price-asc', ...params });
      expect(html).toContain('data-experience="browse"');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('resets the index boundary when the category changes on the same page', async () => {
    const boundaryKey = async (category: string) => {
      const page = await BrowseListingsPage({
        searchParams: Promise.resolve({ page: '2', category }),
      });
      return Children.toArray(page.props.children)
        .filter(isValidElement)
        .find(child => child.type === Suspense)?.key;
    };

    const originalKey = await boundaryKey('technology-web');
    const nextKey = await boundaryKey('technology');
    expect(originalKey).toBeDefined();
    expect(nextKey).toBeDefined();
    expect(nextKey).not.toBe(originalKey);
  });

  it.each(['/api/v1/public/listings', '/api/v1/public/sitemap-entries'])('streams a way back to browse and omits the index when %s hangs', async (hangingFeed) => {
    const fetchMock = mockPublicFeeds({ hangingFeed });
    let receiveShell!: (html: string) => void;
    const shell = new Promise<string>(resolve => { receiveShell = resolve; });
    const complete = serverHtml({ page: '2', category: 'technology-web' }, receiveShell);

    expect(await shell).toMatch(/href="\/listings"[^>]*>Browse with filters<\/a>/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, { signal }] = fetchMock.mock.calls[0];
    expect(signal?.aborted).toBe(false);
    expect(fetchMock.mock.calls[1][1].signal).toBe(signal);

    expect(await complete).toContain('The listings directory is temporarily unavailable.');
    expect(signal?.aborted).toBe(true);
  });
});
