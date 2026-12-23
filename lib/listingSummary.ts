import type { ListingDetail, PublicSourceReference } from '@/types';
import type { SummaryField } from './api';
import { formatPrice } from './format';
import { formatBytes } from './formatBytes';
import { isListingLicenseDetails } from './listingLicense';
import { resolveListingProvenance } from './provenanceAttribution';

type SummaryListing = Partial<Pick<ListingDetail,
  'title' | 'publisher' | 'data_format' | 'row_count' | 'file_breakdown' | 'update_frequency' | 'fulfillment_type' |
  'at_a_glance' | 'license' | 'license_status' | 'is_accessible_for_free' | 'purchasable' | 'public_reference' |
  'purchase_hold_reason' | 'generated_sample'>> & {
  license_display?: { license_label?: unknown } | null;
  pricing?: Partial<ListingDetail['pricing']> | null;
};

function factText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(text) || /^unknown(?:\b|_)|^(?:n\/a|none|not (?:available|provided|specified))\.?$/i.test(text)) {
    return undefined;
  }
  return text;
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
  const { pricing, ...listingFacts } = listing;
  const provenance = resolveListingProvenance({ ...listingFacts, price: pricing?.price }, reference);
  const publisher = factText(provenance?.publisherName);
  const format = factText(listing.data_format) ?? factText(summaryValue(listing.at_a_glance?.format));
  const rows = listing.row_count ?? summaryValue(listing.at_a_glance?.row_count);
  const groups = listing.file_breakdown;
  const size = summaryValue(listing.at_a_glance?.size_bytes) ??
    (groups?.length && groups.every(({ size_bytes }) => nonnegative(size_bytes))
      ? groups.reduce((total, { size_bytes }) => total + size_bytes, 0) : undefined);
  const cadence = factText(listing.update_frequency) ?? factText(summaryValue(listing.at_a_glance?.freshness));
  const license = listing.license_display
    ? factText(listing.license_display.license_label)
    : isListingLicenseDetails(listing.license)
      ? listing.license.code === 'standard' ? `ai.market Standard Data Licence v${listing.license.version}` : 'the seller’s own licence'
      : factText(listing.license) ?? factText(summaryValue(listing.at_a_glance?.license));
  const referenceLicense = factText(reference?.license_url);
  const licenseFact = reference
    ? referenceLicense && `licence terms at ${referenceLicense}`
    : license && `${license} as the licence`;
  const facts = [
    format && `${format} format`,
    nonnegative(rows) && Number.isInteger(rows) && `${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`,
    nonnegative(size) && `${formatBytes(size)} in size`,
    listing.license_status !== 'pending_seller_terms' && licenseFact,
    cadence && (cadence.toLowerCase() === 'one_time' ? 'a one-time publication' : `${cadence.replace(/_/g, ' ')} updates`),
    listedPrice(listing, reference),
  ].filter((fact): fact is string => typeof fact === 'string');

  const offer = listing.fulfillment_type === 'model_access' ? 'offers model access'
    : listing.fulfillment_type === 'pipeline_invocation' ? 'offers pipeline access' : 'is a dataset';
  const source = publisher && provenance?.kind === 'public_source'
    ? `${provenance.badgeLabel}. Source: ${publisher}.` : '';
  const namedPublisher = source ? undefined : publisher;
  const introduction = title
    ? `“${title}” ${offer}${namedPublisher ? ` from ${namedPublisher}` : ''}.`
    : namedPublisher ? `This listing is from ${namedPublisher}.` : '';
  const details = facts.length ? `The listing specifies ${new Intl.ListFormat('en-US').format(facts)}.` : '';
  return [introduction, source, details].filter(Boolean).join(' ');
}
