import {readPublicLicenseDisplay, CORRECTION_NOTICE_BUYER} from '@/lib/publicPresentation';
import { useQuery } from '@tanstack/react-query';
import { formatMarketplaceCategoryName } from '@/lib/marketplaceCategories';
import GeneratedSampleCard from '@/components/listings/GeneratedSampleCard';
import { generatedSampleState } from '@/lib/generatedSample';
import Link from 'next/link';
import { fetchPublicListings } from '@/lib/api';
import { formatPrice, privacyScoreColor } from '@/lib/format';
import type { ListingListItem, SearchResultItem } from '@/types';

type CardListing = ListingListItem | SearchResultItem;

function purchaseLabel(listing: Pick<CardListing, 'purchasable' | 'purchase_hold_reason'>) {
  if (listing.purchase_hold_reason === 'public_source_reference') return 'Free';
  return listing.purchasable === false ? 'Unavailable for purchase' : null;
}

function LegacyZeroPrice({ listing, page = 1 }: { listing: CardListing; page?: number }) {
  // The legacy discovery feeds can omit purchasable. The public catalogue
  // includes it and can be shared across cards without recording detail views.
  const { data } = useQuery({
    queryKey: ['marketplace-purchase-availability', listing.category, page],
    queryFn: ({ signal }) => fetchPublicListings({ category: listing.category, page, per_page: 50, signal }),
  });
  const publicListing = data?.items.find(({ id }) => id === listing.id);
  const label = publicListing && purchaseLabel(publicListing);

  if (label) return <span className="text-right text-xs font-medium text-gray-600">{label}</span>;
  if (publicListing?.purchasable === true) {
    return <span className="whitespace-nowrap text-lg font-bold text-gray-900">{formatPrice(listing.price)}</span>;
  }
  if (!publicListing && data?.pagination?.has_next) return <LegacyZeroPrice listing={listing} page={page + 1} />;
  return <span className="text-right text-xs font-medium text-gray-600">See listing for availability</span>;
}

export function MarketplaceListingCard({ listing }: { listing: CardListing }) {
  if (generatedSampleState(listing) !== 'ordinary') return <GeneratedSampleCard listing={listing} />;
  let display;
  try {
    display = readPublicLicenseDisplay('license_display' in listing ? listing.license_display : null);
  } catch {
    // Contain invalid evidence to this card without emitting its licence line.
    display = null;
  }
  const tags = Array.isArray(listing.tags) ? listing.tags.slice(0, 3) : [];
  const views = 'view_count' in listing ? listing.view_count : undefined;
  const description = 'summary' in listing
    ? listing.summary ?? ''
    : listing.short_description || ('description' in listing ? listing.description : null);
  const availability = purchaseLabel(listing);
  return (
    <Link
      href={`/listings/${listing.slug}`}
      prefetch={false}
      className="flex h-full min-w-0 touch-manipulation flex-col rounded-2xl border border-gray-200 bg-white p-6 transition-all hover:border-[#C5CAE9] hover:shadow-md [@media(hover:hover)]:hover:-translate-y-0.5"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="line-clamp-2 flex-1 text-base font-semibold text-gray-900">
          {listing.title || 'Untitled dataset'}
        </h3>
        {availability ? <span className="text-right text-xs font-medium text-gray-600">{availability}</span>
          : listing.price === 0 && listing.purchasable !== true ? <LegacyZeroPrice listing={listing} />
          : <span className="whitespace-nowrap text-lg font-bold text-gray-900">{formatPrice(listing.price)}</span>}
      </div>

      {description && (
        <p className="mt-3 line-clamp-3 text-sm leading-6 text-gray-500">
          {description}
        </p>
      )}

      {display && <p className="mt-3 whitespace-normal wrap-normal text-xs text-gray-600">{display.license_label}. {CORRECTION_NOTICE_BUYER}</p>}
      <div className="mt-4 flex flex-wrap gap-1.5">
        <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
          {formatMarketplaceCategoryName(listing.category)}
        </span>
        {'data_format' in listing && listing.data_format && (
          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium uppercase tracking-wide text-emerald-700">
            {listing.data_format}
          </span>
        )}
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center rounded-full bg-[#E8EAF6] px-2.5 py-1 text-xs text-[#3F51B5]"
          >
            {tag}
          </span>
        ))}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-5 text-xs">
        {listing.privacy_score != null && (
          <span
            className={`inline-flex items-center rounded-full px-2 py-1 font-medium ${privacyScoreColor(
              listing.privacy_score
            )}`}
          >
            Privacy: {listing.privacy_score.toFixed(1)}
          </span>
        )}
        {typeof views === 'number' && (
          <span className="ml-auto text-gray-400">{views} views</span>
        )}
      </div>
    </Link>
  );
}
