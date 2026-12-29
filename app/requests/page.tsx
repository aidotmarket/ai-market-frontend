import { plainTextExcerpt } from '@/lib/plainTextExcerpt';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { fetchDataRequests } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { requestDisplayTitle } from '@/lib/request-display-title';
import { requestUrgencyLabel } from '@/lib/request-urgency';
import type { DataRequestListItem, DataRequestUrgency } from '@/types';

export const metadata: Metadata = {
  alternates: { canonical: '/requests' },
  title: 'Data Requests',
  description: 'Browse open data requests on ai.market - tell the market what data you need.',
};

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 20;

const HIDDEN_SAMPLE_SLUGS = new Set([
  'seeking-10-000-entirely-synthetic-retail-transaction-records-for-testing-a-d31ab91e',
  'seeking-a-fully-synthetic-retail-sales-dataset-for-testing-a-ce9be9aa',
  'i-need-a-fully-synthetic-retail-transactions-dataset-to-test-a-sales-15228d5e',
  'i-need-a-fully-synthetic-retail-sales-dataset-for-testing-a-demand-49e7b84c',
  'seeking-a-fully-synthetic-retail-transactions-dataset-for-testing-a-sales-047d7cd2',
  'i-need-a-fully-synthetic-retail-transactions-dataset-to-test-a-sales-07e5b9a4',
  'i-need-a-fully-synthetic-retail-transactions-dataset-for-testing-a-sales-9d78ecb4',
  'i-need-a-fully-synthetic-retail-sales-dataset-for-testing-a-demand-40b47d84',
]);

const FULFILLED_EXAMPLES: { title: string; category: string }[] = [
  { title: 'Synthetic retail transaction records for a sales analytics dashboard', category: 'retail' },
  { title: 'Synthetic retail sales for a demand-forecasting demo', category: 'retail' },
  { title: 'Synthetic daily retail transactions for a sales analytics dashboard', category: 'retail' },
  { title: 'Synthetic retail sales and inventory for a demand-forecasting demo', category: 'retail' },
];

const URGENCY_BADGE: Record<DataRequestUrgency, string> = {
  low: 'bg-gray-100 text-gray-700',
  normal: 'bg-[#E8EAF6] text-[#3F51B5]',
  high: 'bg-amber-100 text-amber-800',
  urgent: 'bg-red-100 text-red-800',
};

interface Props {
  searchParams: Promise<{ page?: string | string[]; category?: string | string[]; search?: string | string[] }>;
}

export default async function BrowseRequestsPage({ searchParams }: Props) {
  const params = await searchParams;
  const parsedPage = typeof params.page === 'string' && /^\d+$/.test(params.page) ? Number(params.page) : NaN;
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const category = typeof params.category === 'string' ? params.category.trim() : '';
  const search = typeof params.search === 'string' ? params.search.trim() : '';
  const hasFilters = Boolean(category || search);

  function buildBoardQuery(targetPage?: number) {
    const query = new URLSearchParams();
    if (targetPage) query.set('page', String(targetPage));
    if (category) query.set('category', category);
    if (search) query.set('search', search);
    return query.toString();
  }

  const boardQuery = buildBoardQuery(parsedPage === page ? page : undefined);

  function buildPageUrl(targetPage: number) {
    return `/requests?${buildBoardQuery(targetPage)}`;
  }

  // A native GET includes empty controls. Canonicalize their values before fetching.
  if (params.category !== (category || undefined) || params.search !== (search || undefined)) {
    redirect(boardQuery ? `/requests?${boardQuery}` : '/requests');
  }

  const data = await fetchDataRequests({
    page,
    per_page: PAGE_SIZE,
    category: category || undefined,
    search: search || undefined,
  }).catch(() => null);

  const requests: DataRequestListItem[] = Array.isArray(data) ? data : data?.items ?? [];
  const total = Array.isArray(data) ? undefined : data?.total;
  const hasNext = typeof total === 'number' && Number.isSafeInteger(total) && total >= 0
    ? page * PAGE_SIZE < total
    : requests.length === PAGE_SIZE;

  const visibleRequests = requests
    .filter(({ is_sample, slug }) => !(is_sample === true && slug !== null && HIDDEN_SAMPLE_SLUGS.has(slug)))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const categoryFilter = category.toLowerCase();
  const keyword = search.toLowerCase();
  const matchingExamples = page === 1 ? FULFILLED_EXAMPLES.filter(({ title, category }) => {
    const exampleCategory = category.toLowerCase();
    return (!categoryFilter || exampleCategory === categoryFilter)
      && (!keyword || title.toLowerCase().includes(keyword) || exampleCategory.includes(keyword));
  }) : [];
  const hasMatchingExamples = matchingExamples.length > 0;
  const showFilterNotice = hasFilters && hasMatchingExamples && !hasNext;
  const exampleCards = matchingExamples.map(({ title }) => <RequestCard key={title} title={title} example />);

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Data Requests.</h1>
          <p className="mt-1 text-sm text-gray-500">
            Browse open data requests, or post your own. Sellers respond with matching datasets. The whole conversation happens here.
          </p>
        </div>
        <div className="shrink-0 sm:text-center">
          <Link
            href="/requests/new"
            aria-describedby="post-request-account"
            className="inline-flex items-center justify-center rounded-lg bg-[#3F51B5] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] transition-colors"
          >
            Post a Data Request
          </Link>
          <p id="post-request-account" className="mt-1 text-sm text-gray-600">Free account needed</p>
        </div>
      </div>

      {/* Board filters */}
      <div className="flex gap-3 mb-8">
        <form action="/requests" method="get" className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="request-search" className="text-sm font-medium text-gray-700">Keyword</label>
            <input
              key={search}
              id="request-search"
              name="search"
              type="search"
              defaultValue={search}
              className="min-w-0 max-w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
            />
          </div>
          <label htmlFor="request-category" className="text-sm font-medium text-gray-700">Category</label>
          <select
            key={category}
            id="request-category"
            name="category"
            defaultValue={category}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
          >
            <option value="">All Categories</option>
            <option value="healthcare">Healthcare</option>
            <option value="finance">Finance</option>
            <option value="technology">Technology</option>
            <option value="retail">Retail</option>
            <option value="real-estate">Real Estate</option>
            <option value="marketing">Marketing</option>
            <option value="government">Government</option>
            <option value="other">Other</option>
          </select>
          <button
            type="submit"
            className="rounded-lg bg-[#3F51B5] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] transition-colors"
          >
            Apply filter
          </button>
          {hasFilters && <Link href="/requests" className="text-sm font-medium text-[#3F51B5] underline">Clear filters</Link>}
        </form>
      </div>

      {data === null && (
        <div className="text-center py-16">
          <p className="text-gray-500 text-lg mb-2">Requests are unavailable</p>
          <p className="text-gray-400 text-sm mb-6">Please try again later.</p>
        </div>
      )}

      {/* Empty state */}
      {data !== null && visibleRequests.length === 0 && (
        <div className="text-center py-16">
          <p className="text-gray-700 text-lg mb-2">
            {page > 1 || hasNext ? 'No requests on this page'
              : showFilterNotice ? 'No open requests match these filters'
              : search ? 'No requests match your filters'
              : category ? 'No requests match this category' : 'No open data requests right now'}
          </p>
          {!showFilterNotice && (page > 1 || hasNext || hasFilters) && (
            <p className="text-gray-600 text-sm mb-6">
              {hasNext ? 'Try the next page.'
                : page > 1 ? 'Return to the first page or try the previous page.'
                : search ? 'Try a different keyword, clear your filters to browse all requests, or pick another category.'
                : 'Try another category, clear the filter to browse all requests, or search by keyword.'}
            </p>
          )}
          {hasFilters && (
            <Link href="/requests" className="text-sm font-medium text-[#3F51B5] underline">
              View all requests
            </Link>
          )}
          {page === 1 && !hasFilters && !hasNext && (
            <div className={hasMatchingExamples ? 'mt-4' : undefined}>
              <Link
                href="/requests/new"
                aria-describedby="empty-post-request-account"
                className="inline-flex rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
              >
                Post a Data Request
              </Link>
              <p id="empty-post-request-account" className="mt-1 text-sm text-gray-600">Free account needed</p>
            </div>
          )}
        </div>
      )}

      {/* Results */}
      {visibleRequests.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {visibleRequests.map((req) => (
            <RequestCard key={req.id} request={req} boardQuery={boardQuery} />
          ))}
          {exampleCards}
        </div>
      ) : hasMatchingExamples && (
        <section aria-labelledby="fulfilled-examples-heading">
          <h2 id="fulfilled-examples-heading" className="mb-4 text-lg font-semibold text-gray-900">Fulfilled examples (not open)</h2>
          <p className="-mt-2 mb-4 text-sm text-gray-600">
            Illustrative examples of past fulfilled requests. They are not open requests and do not link to a thread.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {exampleCards}
          </div>
        </section>
      )}

      {/* Pagination and empty-page recovery */}
      {data !== null && (page > 1 || hasNext) && (
        <div className="flex justify-center gap-2 mt-8">
          {page > 1 && visibleRequests.length === 0 && (
            <Link
              href={buildPageUrl(1)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50"
            >
              First page
            </Link>
          )}
          {page > 1 && (
            <Link
              href={buildPageUrl(page - 1)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50"
            >
              Previous
            </Link>
          )}
          {hasNext && (
            <Link
              href={buildPageUrl(page + 1)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50"
            >
              Next
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

type RequestCardProps =
  | { request: DataRequestListItem; boardQuery: string; example?: false }
  | { title: string; example: true };

function RequestCard(props: RequestCardProps) {
  const liveRequest = props.example ? null : props.request;
  const title = props.example ? props.title : requestDisplayTitle(props.request.title, props.request.description);
  const responseCount = liveRequest?.response_count;
  const hasResponseCount = typeof responseCount === 'number'
    && Number.isFinite(responseCount) && responseCount >= 0;
  const priceRange =
    liveRequest && (liveRequest.price_range_min != null || liveRequest.price_range_max != null)
      ? `${liveRequest.price_range_min != null ? `$${liveRequest.price_range_min.toLocaleString()}` : ''}${liveRequest.price_range_min != null && liveRequest.price_range_max != null ? ' – ' : ''}${liveRequest.price_range_max != null ? `$${liveRequest.price_range_max.toLocaleString()}` : ''} ${liveRequest.currency || 'USD'}`
      : null;
  const cardClass = 'block rounded-xl border border-gray-200 p-6';
  const badgeClass = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium shrink-0';
  const badge = (
    <span className={`${badgeClass} ${liveRequest ? URGENCY_BADGE[liveRequest.urgency] || URGENCY_BADGE.low : 'bg-[#E8EAF6] text-[#3F51B5]'}`}>
      {liveRequest ? requestUrgencyLabel(liveRequest.urgency) : 'Fulfilled'}
    </span>
  );

  const content = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-y-2 mb-3">
        <h3 className={`font-semibold text-gray-900 flex-1 mr-2${props.example ? '' : ' line-clamp-2'}`}>{plainTextExcerpt(title) || 'Buyer data request'}</h3>
        {liveRequest?.is_sample === true && (
          <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 shrink-0">
            (SAMPLE)
          </span>
        )}
        {props.example ? (
          <div className="flex items-center gap-1.5">
            {badge}
          </div>
        ) : badge}
      </div>

      {liveRequest && (
        <>
          <p className="text-sm text-gray-500 line-clamp-2 mb-4">{plainTextExcerpt(liveRequest.description)}</p>

          <div className="flex flex-wrap gap-1.5 mb-4">
            {liveRequest.categories.slice(0, 4).map((cat) => (
              <span
                key={cat}
                className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700"
              >
                {cat}
              </span>
            ))}
          </div>

          <div className="flex items-center justify-between text-xs text-gray-500">
            <span>{formatDate(liveRequest.created_at)}</span>
            <div className="flex items-center gap-3">
              {priceRange && <span className="font-medium text-gray-700">{priceRange}</span>}
              {hasResponseCount && (
                <span>{responseCount} response{responseCount !== 1 ? 's' : ''}</span>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );

  if (props.example) {
    return <article className={cardClass}>{content}</article>;
  }

  return (
    <Link
      href={`/requests/${props.request.slug}${props.boardQuery ? `?${props.boardQuery}` : ''}`}
      className={`${cardClass} hover:border-[#C5CAE9] hover:shadow-md transition-all`}
    >
      {content}
    </Link>
  );
}
