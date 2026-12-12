import type { ListingDetail, PublicSourceReference } from '@/types';
import type { SummaryField } from './api';
import { formatPrice } from './format';
import { formatBytes } from './formatBytes';
import { isListingLicenseDetails } from './listingLicense';

type SummaryListing = Partial<Pick<ListingDetail,
  'title' | 'publisher' | 'data_format' | 'row_count' | 'file_breakdown' | 'update_frequency' |
  'at_a_glance' | 'license' | 'license_display' | 'license_status' | 'is_accessible_for_free' | 'purchasable'>> & {
  pricing?: Partial<ListingDetail['pricing']> | null;
};

function factText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text && !/^(?:unknown|n\/a|not (?:available|provided|specified))\.?$/i.test(text) ? text : undefined;
}

function summaryValue<T>(field?: SummaryField<T> | null) {
  return field?.provenance === 'absent' ? undefined : field?.value;
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function listedPrice(listing: SummaryListing, reference?: PublicSourceReference) {
  if (reference) return 'free access';
  const canAccessForFree = listing.purchasable !== false && listing.license_status !== 'pending_seller_terms';
  if (canAccessForFree && listing.is_accessible_for_free === true) return 'free access';

  const { price, pricing_type, subscription_price_monthly: monthly } = listing.pricing ?? {};
  if (pricing_type === 'subscription' && nonnegative(monthly) && monthly > 0) {
    return `a subscription price of ${formatPrice(monthly)} per month`;
  }
  if (nonnegative(price) && price > 0) return `a price of ${formatPrice(price)}`;
  if (price === 0 && pricing_type !== 'subscription' && canAccessForFree && listing.is_accessible_for_free !== false) return 'free access';
}

export function buildListingSummary(listing: SummaryListing, reference?: PublicSourceReference): string {
  const title = factText(listing.title);
  const publisher = factText(reference?.publisher ?? listing.publisher?.display_name);
  const format = factText(listing.data_format) ?? factText(summaryValue(listing.at_a_glance?.format));
  const rows = listing.row_count ?? summaryValue(listing.at_a_glance?.row_count);
  const groups = listing.file_breakdown;
  const size = summaryValue(listing.at_a_glance?.size_bytes) ??
    (groups?.length && groups.every(({ size_bytes }) => nonnegative(size_bytes))
      ? groups.reduce((total, { size_bytes }) => total + size_bytes, 0) : undefined);
  const cadence = factText(listing.update_frequency) ?? factText(summaryValue(listing.at_a_glance?.freshness));
  const license = reference?.license_url ?? listing.license_display?.license_label ??
    (isListingLicenseDetails(listing.license)
      ? listing.license.code === 'standard' ? `ai.market Standard Data Licence v${listing.license.version}` : 'the seller’s own licence'
      : factText(listing.license) ?? factText(summaryValue(listing.at_a_glance?.license)));
  const facts = [
    format && `${format} format`,
    nonnegative(rows) && `${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`,
    nonnegative(size) && `${formatBytes(size)} in size`,
    license && listing.license_status !== 'pending_seller_terms' && `${license} as the licence`,
    cadence && `an update cadence of ${cadence}`,
    listedPrice(listing, reference),
  ].filter((fact): fact is string => typeof fact === 'string');

  const introduction = title
    ? `“${title}” is a dataset${publisher ? ` from ${publisher}` : ''}.`
    : publisher ? `This dataset is from ${publisher}.` : '';
  const details = facts.length ? `The listing specifies ${new Intl.ListFormat('en-US').format(facts)}.` : '';
  return [introduction, details].filter(Boolean).join(' ');
}
