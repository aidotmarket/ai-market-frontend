'use client';

import {EstateHashDetails} from '@/components/seller-workspace/EstateAuthorityReview';
import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import { deliveryNotice, deliveryPermitted, REDACTED_NOTICE, UNAVAILABLE_NOTICE, verifiedPurchasedHtml, WITHDRAWN_NOTICE } from '@/lib/order-purchase-evidence';
import type { BuyerOrderDetail } from '@/types';

export default function PurchaseEvidence({ order, isBuyerOfRecord = false }: { order: BuyerOrderDetail; isBuyerOfRecord?: boolean }) {
  const presentation = order.purchased_presentation;
  const estateZip = isBuyerOfRecord && 'estate_zip_sha256' in order &&
    typeof order.estate_zip_sha256 === 'string' && /^[a-f0-9]{64}$/.test(order.estate_zip_sha256) ? order.estate_zip_sha256 : null;
  const html = estateZip ? null : verifiedPurchasedHtml(presentation);
  const notice = !isBuyerOfRecord && order.listing_notice === WITHDRAWN_NOTICE ? 'Withdrawn' : order.listing_notice;
  const presentationNotice = presentation?.notice ?? UNAVAILABLE_NOTICE;
  const blocked = !deliveryPermitted(order.delivery_access_state);
  return <section aria-label="Purchased listing evidence" className="space-y-3 rounded-lg border border-gray-200 p-6">
    {notice && <p role="status">{notice}</p>}
    {blocked && <div role="alert">
      <h2 className="font-semibold">Delivery unavailable</h2>
      {order.listing_notice !== deliveryNotice(order.delivery_access_state) && <p>{deliveryNotice(order.delivery_access_state)}</p>}
    </div>}
    {(presentation?.state === 'approved' || presentation?.state === 'redacted') && <h2 className="font-semibold">Listing description at purchase</h2>}
    {estateZip && <EstateHashDetails zip={estateZip}/>}
    {presentation?.state === 'redacted' ? <p>{presentation.notice ?? REDACTED_NOTICE}</p>
      : html !== null ? <>
        <ApprovedListingPreview title="Listing description for the purchased version" html={html} />
        <p className="break-all text-xs">Purchased version: {presentation?.listing_version_id}</p>
        <p className="break-all text-xs">Render hash: {presentation?.render_hash}</p>
      </> : !estateZip && presentationNotice !== notice && <p role="status">{presentationNotice}</p>}
  </section>;
}
