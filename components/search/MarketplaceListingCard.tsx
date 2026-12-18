import {readPublicLicenseDisplay, CORRECTION_NOTICE_BUYER} from '@/lib/publicPresentation';
import { useQuery } from '@tanstack/react-query';
import { formatMarketplaceCategoryName } from '@/lib/marketplaceCategories';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { listingLanguageCopy, listingLanguageNames, parseListingLanguage } from '@/lib/i18n/listing-language';
import GeneratedSampleCard from '@/components/listings/GeneratedSampleCard';
import { generatedSampleState } from '@/lib/generatedSample';
import { getListingAvailability } from '@/lib/listingAvailability';
import { resolveListingProvenance } from '@/lib/provenanceAttribution';
import Link from 'next/link';
import { fetchPublicListings } from '@/lib/api';
import { formatPrice, privacyScoreColor } from '@/lib/format';
import type { ListingListItem, ReviewedCatalogListing, SearchResultItem } from '@/types';

type LegacyCardListing = ListingListItem | SearchResultItem;
type CardListing = LegacyCardListing | ReviewedCatalogListing;

const UNKNOWN_AVAILABILITY = 'See listing for availability';
const LEGACY_CATALOGUE_PAGE_LIMIT = 2;

function parseReviewedPrice(value: unknown) {
  const isDecimal = typeof value === 'string' && /^[0-9]{1,12}(?:\.[0-9]{1,2})?$/.test(value);
  return isDecimal ? Number(value) : Number.NaN;
}

function purchaseLabel(availability: ReturnType<typeof getListingAvailability>) {
  if (availability.kind === 'public-source-reference') return availability.reference ? 'Free' : UNKNOWN_AVAILABILITY;
  if (availability.kind === 'unavailable' || availability.kind === 'pending-seller-terms') return 'Unavailable for purchase';
  return null;
}

function LegacyZeroPrice({ listing, page = 1 }: { listing: LegacyCardListing; page?: number }) {
  // The legacy discovery feeds can omit purchasable. The public catalogue
  // includes it and can be shared across cards without recording detail views.
  const { data } = useQuery({
    queryKey: ['marketplace-purchase-availability', listing.category, page],
    queryFn: ({ signal }) => fetchPublicListings({ category: listing.category, page, per_page: 50, signal }),
  });
  const publicListing = data?.items.find(({ id }) => id === listing.id);
  if (publicListing) {
    const availability = getListingAvailability(publicListing);
    const price = publicListing.pricing?.price;
    if (availability.kind === 'purchasable' && Number.isFinite(price)) {
      return <span className="text-lg font-bold text-gray-900">{formatPrice(price)}</span>;
    }
    return <span className="text-xs font-medium text-gray-600">{purchaseLabel(availability) ?? UNKNOWN_AVAILABILITY}</span>;
  }
  if (page < LEGACY_CATALOGUE_PAGE_LIMIT && data?.pagination?.has_next) {
    return <LegacyZeroPrice listing={listing} page={page + 1} />;
  }
  return <span className="text-xs font-medium text-gray-600">{UNKNOWN_AVAILABILITY}</span>;
}

function ListingLanguageBadge({ value }: { value: unknown }) {
  const locale = useAllAILocale();
  const language = parseListingLanguage(value);
  if (!language) return null;

  return (
    <p lang={locale} className="mt-3 self-start rounded-md bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
      {listingLanguageCopy[locale].label}: <span lang={language}>{listingLanguageNames[language]}</span>
    </p>
  );
}

export function MarketplaceListingCard({ listing }: { listing: CardListing }) {
  const reviewed = 'public_fields' in listing;
  if (!reviewed && generatedSampleState(listing) !== 'ordinary') return <GeneratedSampleCard listing={listing} />;
  let display;
  try {
    display = readPublicLicenseDisplay(!reviewed ? listing.license_display : null);
  } catch {
    // Contain invalid evidence to this card without emitting its licence line.
    display = null;
  }
  const fields = reviewed ? listing.public_fields : listing;
  const tags = reviewed && typeof listing.public_fields.tags === 'string'
    ? [...new Set(listing.public_fields.tags.split(',').map(tag => tag.trim()).filter(Boolean))].slice(0, 3)
    : !reviewed && Array.isArray(listing.tags) ? listing.tags.slice(0, 3) : [];
  const views = !reviewed && 'view_count' in listing ? listing.view_count : undefined;
  const description = reviewed ? listing.public_fields.description
    : 'summary' in listing ? listing.summary ?? ''
      : listing.short_description || ('description' in listing ? listing.description : null);
  const formats = reviewed ? listing.public_fields.formats_available ?? []
    : listing.data_format ? [listing.data_format] : [];
  const privacyScore = !reviewed ? listing.privacy_score : undefined;
  const availability = getListingAvailability(reviewed ? {} : listing);
  const label = purchaseLabel(availability);
  const price = reviewed ? parseReviewedPrice(listing.public_fields.price) : listing.price;
  const provenance = reviewed ? null : resolveListingProvenance(listing);
  return (
    <Link
      href={`/listings/${listing.slug}`}
      prefetch={false}
      className="flex h-full min-w-0 touch-manipulation flex-col rounded-2xl border border-gray-200 bg-white p-6 transition-all hover:border-[#C5CAE9] hover:shadow-md [@media(hover:hover)]:hover:-translate-y-0.5"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <h3 className="min-w-0 flex-[1_1_6rem] wrap-anywhere text-base font-semibold text-gray-900">
          {fields.title || 'Untitled dataset'}
        </h3>
        <div className="ml-auto max-w-full shrink-0 wrap-anywhere text-right">
          {label ? <span className="text-xs font-medium text-gray-600">{label}</span>
            : !reviewed && price === 0 && availability.kind === 'unknown' ? <LegacyZeroPrice listing={listing} />
            : reviewed && !(price > 0) ? <span className="text-xs font-medium text-gray-600">{UNKNOWN_AVAILABILITY}</span>
            : <span className="text-lg font-bold text-gray-900">{formatPrice(price)}</span>}
        </div>
      </div>

      {description && (
        <p className="mt-3 line-clamp-3 text-sm leading-6 text-gray-500">
          {description}
        </p>
      )}

      {provenance && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-gray-600">
          {provenance.badgeLabel && (
            <span className="inline-flex items-center rounded-full bg-green-50 px-2.5 py-0.5 font-medium text-green-900">
              {provenance.badgeLabel}
            </span>
          )}
          <span className="min-w-0 wrap-anywhere">
            {provenance.kind === 'public_source' ? 'Source: ' : 'Publisher: '}
            <span className="font-medium text-gray-800">{provenance.publisherName}</span>
          </span>
        </div>
      )}

      {'listing_language' in listing && <ListingLanguageBadge value={listing.listing_language} />}
      {display && <p className="mt-3 whitespace-normal wrap-normal text-xs text-gray-600">{display.license_label}. {CORRECTION_NOTICE_BUYER}</p>}
      <div className="mt-4 flex flex-wrap gap-1.5">
        <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
          {formatMarketplaceCategoryName(reviewed ? listing.public_fields.category || 'uncategorized' : listing.category)}
        </span>
        {formats.map(format => (
          <span key={format} className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium uppercase tracking-wide text-emerald-700">
            {format}
          </span>
        ))}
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
        {privacyScore != null && (
          <span
            className={`inline-flex items-center rounded-full px-2 py-1 font-medium ${privacyScoreColor(
              privacyScore
            )}`}
          >
            Privacy: {privacyScore.toFixed(1)}
          </span>
        )}
        {typeof views === 'number' && (
          <span className="ml-auto text-gray-400">{views} views</span>
        )}
      </div>
    </Link>
  );
}
