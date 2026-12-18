import type { PublicSourceReference, PublisherPublicInfo } from '@/types';
import { resolveListingProvenance, resolvePublicSourceProvenance } from '@/lib/provenanceAttribution';
import { VERIFIED_DOMAIN_CHIP, VERIFIED_DOMAIN_EXPLANATION, verifiedDomainAriaLabel, NO_RATINGS_YET, SELLER_RATINGS_UNAVAILABLE, SELLER_RATINGS_LABEL, sellerRatingText } from './publisherStrings';

export default function PublisherCard({ publisher, verifiedReference }: {
  publisher?: PublisherPublicInfo | null;
  verifiedReference?: PublicSourceReference | null;
}) {
  if (!publisher || publisher.kind === 'generated_sample') return null;
  const provenance = publisher.kind === 'reference'
    ? resolvePublicSourceProvenance(verifiedReference) : resolveListingProvenance({ publisher });
  if (provenance?.kind === 'public_source') {
    return (
      <div className="rounded-xl border border-gray-200 p-6">
        <h3 className="font-semibold text-gray-900 mb-3">Publisher</h3>
        <p className="text-sm text-gray-600">Source: {provenance.publisherName}</p>
        <p className="mt-1 text-xs text-gray-500">{provenance.badgeLabel}</p>
      </div>
    );
  }
  // Legacy publishers keep name-only presentation. Missing fields
  // are unknown, so they must never become zero purchases or zero ratings.
  const seller = publisher.kind === 'marketplace' && publisher.schema_version === 'seller-presentation-v1'
    ? publisher : null;
  const name = provenance?.publisherName;
  if (!name && !seller) return null;
  const stripeChip = seller?.stripe_connected === true ? <span
    className="inline-flex rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">
    Stripe connected
  </span> : null;
  return (
    <div className="rounded-xl border border-gray-200 p-6">
      <h3 className="font-semibold text-gray-900 mb-3">Publisher</h3>
      {name && <p className={seller ? 'text-sm text-gray-600 break-words' : 'text-sm text-gray-600'}>{name}</p>}
      {name && seller?.name_source === 'seller_supplied' && <p className="mt-1 text-xs text-gray-500">Business name supplied by the seller.</p>}
      {seller && <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
        <p className="text-sm text-gray-600">ai.market mediates sales and shows the seller&apos;s available verification signals here.</p>
        {seller.seller_domain_verified === true ? <div className="flex flex-wrap gap-2">
          {stripeChip}
          <span tabIndex={0} title={VERIFIED_DOMAIN_EXPLANATION} aria-label={verifiedDomainAriaLabel()}
            className="inline-flex rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700">{VERIFIED_DOMAIN_CHIP}</span>
        </div> : stripeChip}
        {stripeChip && <p className="text-xs text-gray-600">Stripe connected means the seller has connected a Stripe payout account.</p>}
        {seller.completed_order_count != null && <div>
          <p className="text-sm text-gray-600">
            {seller.completed_order_count > 0
              ? `${seller.completed_order_count} completed ${seller.completed_order_count === 1 ? 'purchase' : 'purchases'}`
              : 'No completed purchases yet'}
          </p>
          <p className="mt-1 text-xs text-gray-600">
            This count covers genuine completed paid purchases across this seller’s public listings. It excludes test
            purchases, self-purchases and orders that were refunded, disputed or revoked.
          </p>
        </div>}
        {seller.seller_rating_count != null && <div>
          <p className="text-sm text-gray-600" aria-label={SELLER_RATINGS_LABEL}>
            {seller.seller_rating_count > 0 && seller.seller_rating_average != null
              ? sellerRatingText(seller.seller_rating_average, seller.seller_rating_count)
              : seller.seller_rating_count === 0 ? NO_RATINGS_YET : SELLER_RATINGS_UNAVAILABLE}
          </p>
          <p className="mt-1 text-xs text-gray-600">
            Only eligible buyer ratings from genuine completed paid purchases across this seller’s public listings count.
          </p>
        </div>}
      </div>}
    </div>
  );
}
