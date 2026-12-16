'use client';

import {useState} from 'react';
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
    {!estateZip && (presentation?.state === 'approved' || presentation?.state === 'redacted') && <h2 className="font-semibold">Listing description at purchase</h2>}
    {estateZip && <EstateHashDetails zip={estateZip}/>}
    {presentation?.state === 'redacted' ? <p>{presentation.notice ?? REDACTED_NOTICE}</p>
      : html !== null ? <>
        <ApprovedListingPreview title="Listing description for the purchased version" html={html} />
        <p className="break-all text-xs">Purchased version: {presentation?.listing_version_id}</p>
        <p className="break-all text-xs">Render hash: {presentation?.render_hash}</p>
      </> : !estateZip && presentationNotice !== notice && <p role="status">{presentationNotice}</p>}
  </section>;
}

export function EstateHashDetails({document, zip}: {document?: unknown; zip?: unknown}) {
  const values = [['Authority document SHA-256', document], ['Estate ZIP SHA-256', zip]] as const;
  const [feedback, setFeedback] = useState('');
  const hashes = values.filter((entry): entry is readonly [typeof values[number][0], string] =>
    typeof entry[1] === 'string' && /^[a-f0-9]{64}$/.test(entry[1]));
  if (!hashes.length) return null;
  return <details>
    <summary className="cursor-pointer">Show details</summary>
    <dl>{hashes.map(([label, hash]) => <div key={label}>
      <dt>{label}</dt>
      <dd className="break-all"><code>{hash}</code> <button type="button" className="underline" aria-label={`Copy ${label}`}
        onClick={async () => {
          try { await navigator.clipboard.writeText(hash); setFeedback('Copied.'); }
          catch { setFeedback('Copy did not work. Select the value and copy it manually.'); }
        }}>Copy</button></dd>
    </div>)}</dl>
    {feedback && <p role="status">{feedback}</p>}
  </details>;
}
