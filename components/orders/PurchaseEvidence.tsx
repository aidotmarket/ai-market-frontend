'use client';

import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import TechnicalDetails, { type TechnicalDetail } from '@/components/TechnicalDetails';
import { deliveryNotice, deliveryPermitted, REDACTED_NOTICE, UNAVAILABLE_NOTICE, verifiedPurchasedHtml, WITHDRAWN_NOTICE } from '@/lib/order-purchase-evidence';
import type { BuyerOrderDetail } from '@/types';

// Shown only after verifiedPurchasedHtml has matched the description to the
// hash stored with the seller's approval of the purchased version.
export const PURCHASED_DESCRIPTION_CHECKED = 'This is the description the seller approved for the purchased version. We checked that it has not changed since.';

// The delivery block leads the download area of the order page.
export function DeliveryBlockedNotice({ order }: { order: BuyerOrderDetail }) {
  if (deliveryPermitted(order.delivery_access_state)) return null;
  return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-red-900">
    <h2 className="text-lg font-semibold">Delivery unavailable</h2>
    <p className="mt-2 text-sm">{deliveryNotice(order.delivery_access_state)}</p>
  </div>;
}

export function purchaseEvidenceTechnicalDetails(order: BuyerOrderDetail): TechnicalDetail[] {
  const presentation = order.purchased_presentation;
  if (verifiedPurchasedHtml(presentation) === null || !presentation) return [];
  return [
    { label: 'Purchased version ID', value: String(presentation.listing_version_id) },
    { label: 'Description SHA-256', value: String(presentation.render_hash) },
  ];
}

export default function PurchaseEvidence({ order, isBuyerOfRecord = false, withDeliveryNotice = true, withTechnicalDetails = true }: {
  order: BuyerOrderDetail; isBuyerOfRecord?: boolean; withDeliveryNotice?: boolean; withTechnicalDetails?: boolean;
}) {
  const presentation = order.purchased_presentation;
  const html = verifiedPurchasedHtml(presentation);
  const notice = !isBuyerOfRecord && order.listing_notice === WITHDRAWN_NOTICE ? 'Withdrawn' : order.listing_notice;
  const presentationNotice = presentation?.notice ?? UNAVAILABLE_NOTICE;
  const blocked = !deliveryPermitted(order.delivery_access_state);
  // The delivery notice already says this text when it is shown separately.
  const listingNotice = blocked && !withDeliveryNotice && notice === deliveryNotice(order.delivery_access_state) ? null : notice;
  return <section aria-label="Purchased listing evidence" className="space-y-3 rounded-lg border border-gray-200 p-6">
    {listingNotice && <p role="status">{listingNotice}</p>}
    {blocked && withDeliveryNotice && <div role="alert">
      <h2 className="font-semibold">Delivery unavailable</h2>
      {order.listing_notice !== deliveryNotice(order.delivery_access_state) && <p>{deliveryNotice(order.delivery_access_state)}</p>}
    </div>}
    {(presentation?.state === 'approved' || presentation?.state === 'redacted') && <h2 className="font-semibold">Listing description at purchase</h2>}
    {presentation?.state === 'redacted' ? <p>{presentation.notice ?? REDACTED_NOTICE}</p>
      : html !== null ? <>
        <ApprovedListingPreview title="Listing description for the purchased version" html={html} />
        <p className="text-sm text-gray-700">{PURCHASED_DESCRIPTION_CHECKED}</p>
        {withTechnicalDetails && <TechnicalDetails items={purchaseEvidenceTechnicalDetails(order)} />}
      </> : presentationNotice !== notice && <p role="status">{presentationNotice}</p>}
  </section>;
}
