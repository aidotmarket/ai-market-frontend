import { fetchPublicListings, fetchPublicListingSitemapSlugs } from '@/lib/api';
import { FALLBACK_MARKETPLACE_CATEGORIES } from '@/lib/marketplaceCategories';
import type { MarketplaceSearchParams } from '@/lib/marketplaceSearchRedirect';
import { record } from '@/lib/publicPresentation';

function browseHref(page: number, category?: string) {
  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (page > 1) query.set('page', String(page));
  if (!query.has('page')) query.set('page', '1');
  return `/listings?${query}`;
}

const INDEX_DEADLINE_MS = 2500;
const unavailable = (
  <p role="status" className="mx-auto max-w-7xl px-4 py-6 text-sm text-slate-600 sm:px-6 lg:px-8">
    The listings directory is temporarily unavailable.
  </p>
);

export default async function AllListingsIndex({ params }: { params: MarketplaceSearchParams }) {
  const rawPage = Array.isArray(params.page) ? params.page[0] : params.page;
  const requestedPage = rawPage && /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1;
  const page = Number.isSafeInteger(requestedPage) ? requestedPage : 1;
  const category = Array.isArray(params.category) ? params.category[0] : params.category;

  const signal = AbortSignal.timeout(INDEX_DEADLINE_MS);
  // Bound the render even if a fetch wrapper or body reader ignores cancellation.
  const deadline = new Promise<null>((resolve) => {
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  const feeds = await Promise.race([deadline, Promise.all([
    // The unfiltered public endpoint also includes legacy and reviewed data listings.
    fetchPublicListings({ page, category, fulfillmentTypes: [], signal }),
    fetchPublicListingSitemapSlugs(signal),
  ]).catch(() => null)]);
  if (!feeds?.[0] || !feeds[1]) return unavailable;
  const [listings, sitemapSlugs] = feeds;
  const { pagination } = listings;
  if (!Array.isArray(listings.items) || !pagination) return unavailable;

  const items = listings.items.flatMap((item) => {
    if (!item || !sitemapSlugs.has(item.slug)) return [];
    const title = 'public_fields' in item && record(item.public_fields) ? item.public_fields.title : item.title;
    return typeof title === 'string' && title.trim() ? [{ slug: item.slug, title }] : [];
  });

  return (
    <section aria-labelledby="all-listings" className="mx-auto max-w-7xl space-y-3 px-4 py-6 text-sm text-slate-600 sm:px-6 lg:px-8">
      <h2 id="all-listings" className="font-semibold text-slate-900">All listings</h2>
      <ul aria-label="Browse by category" className="flex flex-wrap gap-x-4 gap-y-1">
        {category && <li><a href={browseHref(1)} className="underline">All categories</a></li>}
        {FALLBACK_MARKETPLACE_CATEGORIES.map(({ name, value }) => (
          <li key={value}><a href={browseHref(1, value)} className="underline">{name}</a></li>
        ))}
      </ul>
      {listings.items.length === 0 && (
        <p>No listings on this page. <a href={browseHref(1)} className="underline">Go to the first page</a></p>
      )}
      {items.length > 0 && <ul className="list-inside list-disc sm:columns-2 lg:columns-3">
        {items.map(({ slug, title }) => (
          <li key={slug} className="break-inside-avoid py-0.5">
            <a href={`/listings/${encodeURIComponent(slug)}`} className="underline">{title}</a>
          </li>
        ))}
      </ul>}
      {(pagination.has_prev || pagination.has_next) && (
        <nav aria-label="All listings pagination" className="flex gap-4">
          {pagination.has_prev && <a rel="prev" href={browseHref(pagination.page - 1, category)} className="underline">Previous page</a>}
          {pagination.has_next && <a rel="next" href={browseHref(pagination.page + 1, category)} className="underline">Next page</a>}
        </nav>
      )}
    </section>
  );
}
