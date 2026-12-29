'use client';

import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import TechnicalDetails, { type TechnicalDetail } from '@/components/TechnicalDetails';
import { deliveryNotice, deliveryPermitted, REDACTED_NOTICE, UNAVAILABLE_NOTICE, verifiedPurchasedHtml, WITHDRAWN_NOTICE } from '@/lib/order-purchase-evidence';
import type { BuyerOrderDetail } from '@/types';

// Shown only after verifiedPurchasedHtml has matched the description to the
// hash stored with the seller's approval of the purchased version.
export const PURCHASED_DESCRIPTION_CHECKED = 'This is the description the seller approved for the purchased version. It matches the record made when the seller approved it.';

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

// The listing notice (withdrawn, removed) and the notice that the purchase
// evidence is unavailable or does not match. withDeliveryNotice says whether
// the caller also shows the delivery notice itself, so its text is not repeated.
function purchaseNotices(order: BuyerOrderDetail, isBuyerOfRecord: boolean, withDeliveryNotice: boolean) {
  const presentation = order.purchased_presentation;
  const notice = !isBuyerOfRecord && order.listing_notice === WITHDRAWN_NOTICE ? 'Withdrawn' : order.listing_notice;
  const blocked = !deliveryPermitted(order.delivery_access_state);
  const listingNotice = blocked && !withDeliveryNotice && notice === deliveryNotice(order.delivery_access_state) ? null : notice;
  const presentationNotice = presentation?.notice ?? UNAVAILABLE_NOTICE;
  const unavailableNotice = presentation?.state !== 'redacted' && verifiedPurchasedHtml(presentation) === null
    && presentationNotice !== notice ? presentationNotice : null;
  // Red only when an approved description failed the check in this browser.
  // An unavailable state (no record for an older order, an unpaid or refunded
  // order) or a missing presentation is a normal state, so it stays amber.
  const evidenceMismatch = presentation?.state === 'approved';
  return { listingNotice, unavailableNotice, evidenceMismatch };
}

const MISMATCH_TONE = 'border-red-200 bg-red-50 text-red-900';
const NEUTRAL_TONE = 'border-amber-300 bg-amber-50 text-amber-900';

function NoticeLines({ listingNotice, unavailableNotice, evidenceMismatch }: ReturnType<typeof purchaseNotices>) {
  return <>
    {listingNotice && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-900">{listingNotice}</p>}
    {/* A mismatch is styled like the delivery block, but role="status": view recovery
        treats any role="alert" in the order view as a failed render (visiblyRendered). */}
    {unavailableNotice && <div role="status" className={`rounded-lg border p-6 ${evidenceMismatch ? MISMATCH_TONE : NEUTRAL_TONE}`} data-notice="evidence-unavailable">
      <p className="text-sm font-medium">{unavailableNotice}</p>
    </div>}
  </>;
}

// On the order page these stand directly under the summary, before the download area.
export function PurchaseNotices({ order, isBuyerOfRecord = false }: { order: BuyerOrderDetail; isBuyerOfRecord?: boolean }) {
  const notices = purchaseNotices(order, isBuyerOfRecord, false);
  if (!notices.listingNotice && !notices.unavailableNotice) return null;
  return <div className="space-y-3" data-order-section="notices"><NoticeLines {...notices} /></div>;
}

// True when PurchaseEvidence has a description or a redaction notice to show.
export function purchasedDescriptionShown(order: BuyerOrderDetail): boolean {
  return order.purchased_presentation?.state === 'redacted' || verifiedPurchasedHtml(order.purchased_presentation) !== null;
}

export default function PurchaseEvidence({ order, isBuyerOfRecord = false, withDeliveryNotice = true, withTechnicalDetails = true, withNotices = true }: {
  order: BuyerOrderDetail; isBuyerOfRecord?: boolean; withDeliveryNotice?: boolean; withTechnicalDetails?: boolean;
  // false when PurchaseNotices shows the notices elsewhere on the page.
  withNotices?: boolean;
}) {
  const presentation = order.purchased_presentation;
  const html = verifiedPurchasedHtml(presentation);
  const blocked = !deliveryPermitted(order.delivery_access_state);
  if (!withNotices && !purchasedDescriptionShown(order)) return null;
  return <section aria-label="Purchased listing evidence" className="space-y-3 rounded-lg border border-gray-200 p-6">
    {withNotices && <NoticeLines {...purchaseNotices(order, isBuyerOfRecord, withDeliveryNotice)} />}
    {blocked && withDeliveryNotice && <div role="alert">
      <h2 className="font-semibold">Delivery unavailable</h2>
      {order.listing_notice !== deliveryNotice(order.delivery_access_state) && <p>{deliveryNotice(order.delivery_access_state)}</p>}
    </div>}
    {(presentation?.state === 'approved' || presentation?.state === 'redacted') && <h2 className="font-semibold">Listing description at purchase</h2>}
    {presentation?.state === 'redacted' ? <p>{presentation.notice ?? REDACTED_NOTICE}</p>
      : html !== null && <>
        <ApprovedListingPreview title="Listing description for the purchased version" html={html} />
        <p className="text-sm text-gray-700">{PURCHASED_DESCRIPTION_CHECKED}</p>
        {withTechnicalDetails && <TechnicalDetails items={purchaseEvidenceTechnicalDetails(order)} />}
      </>}
  </section>;
}
