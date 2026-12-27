'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import Link from 'next/link';
import TechnicalDetails, { DisclosureChevron } from '@/components/TechnicalDetails';
import { useParams } from 'next/navigation';
import { confirmLicenseRecordDeletion, downloadLicenseRecordPdf, getLicenseRecord } from '@/api/licenseRecords';
import { getOrder } from '@/api/orders';
import { formatDate } from '@/lib/format';
import { getSellerStatusPresentation } from '@/lib/sellerOrderStatus';
import type { BuyerOrderDetail, LicenseRecord, LicenseRecordCovenantDocument, LicenseRecordIdentifiedParty, LicenseRecordLicenseDocument, LicenseRecordReferencedParty, LicenseRecordRiderDocument } from '@/types';

type RecordDocument = LicenseRecordLicenseDocument | LicenseRecordCovenantDocument | LicenseRecordRiderDocument;
type RecordParty = LicenseRecordIdentifiedParty | LicenseRecordReferencedParty;
type PaymentStatus = { label: string; detail?: string };

function partyLabel(value: RecordParty, isViewer: boolean): string {
  if (isViewer && 'legal_name' in value) return `${value.legal_name} (${value.jurisdiction})`;
  if ('reference' in value) return value.reference;
  return 'Identified to ai.market for this order';
}

// Display-only: uses nothing beyond the record already loaded, and never
// reveals the counterparty's identity — it only explains why it is withheld.
export const COUNTERPARTY_IDENTITY_HELPER = 'Legal identity recorded at acceptance and held on file by ai.market (withheld from routine display).';

function PartyValue({ value, isViewer }: { value: RecordParty; isViewer: boolean }) {
  return <>
    <span>{partyLabel(value, isViewer)}</span>
    {!isViewer && !('legal_name' in value) && <span className="mt-0.5 block text-xs text-gray-500">{COUNTERPARTY_IDENTITY_HELPER}</span>}
  </>;
}

function sellerPaymentStatus(order: BuyerOrderDetail): PaymentStatus | null {
  if (order.amount === 0) return { label: 'No payment due' };
  const paidOn = 'paid_at' in order && typeof order.paid_at === 'string' && order.paid_at
    ? `Buyer payment received on ${formatDate(order.paid_at)}`
    : undefined;
  if (order.status === 'refunded') return { label: 'Refunded', detail: paidOn };
  if (order.status === 'partially_refunded') return { label: 'Partially refunded', detail: paidOn };
  if (paidOn) return { label: paidOn };
  return order.status === 'created' ? { label: 'Payment pending' } : null;
}

function sellerPayoutStatus(order: BuyerOrderDetail): string | null {
  const paid = typeof order.amount === 'number' && order.amount > 0
    && 'paid_at' in order && typeof order.paid_at === 'string' && Boolean(order.paid_at);
  if (!paid) return null;
  switch (order.status) {
    case 'pending_delivery': return 'Pending delivery — released after delivery is confirmed (see Sales for payout details)';
    case 'delivered': return 'Awaiting delivery confirmation — released after confirmation (see Sales for payout details)';
    case 'completed': return 'Order completed — see Sales for payout transfer details';
    case 'refunded': return 'Order refunded — see Sales for payout details';
    case 'disputed': return 'Order disputed — see Sales for payout details';
    case 'partially_refunded': return 'See Sales for adjusted payout details';
    default: return null;
  }
}

// sha256 is the value stored with the licence acceptance for this order. This
// page does not recompute it from the text, so the line claims no check.
export const RECORDED_AT_ACCEPTANCE = 'This is the document recorded for this order when the licence was accepted.';

function DocumentSection({ document, title }: { document: RecordDocument; title: string }) {
  return (
    <section className="rounded-lg border border-gray-200 p-4">
      <h2 className="font-semibold text-gray-900">{title}</h2>
      <p className="mt-2 text-sm text-gray-700">{RECORDED_AT_ACCEPTANCE}</p>
      <TechnicalDetails className="mt-2" items={[{ label: 'SHA-256', value: document.sha256 }]} />
      {document.text && <details open className="group/disclosure mt-3"><summary className="list-none [&::-webkit-details-marker]:hidden inline-flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-md border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-sm font-medium text-indigo-800 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3F51B5]"><DisclosureChevron /><span>Read exact recorded text</span></summary><pre dir="auto" className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words [tab-size:4] text-xs leading-5 text-gray-800">{document.text}</pre></details>}
    </section>
  );
}

export default function LicenseRecordView({ party, backHref }: { party: 'buyer' | 'seller'; backHref?: string }) {
  const { id } = useParams<{ id: string }>();
  const identity = useAuthStore(authSessionIdentity);
  const [accountVisit, setAccountVisit] = useState(0);
  useLayoutEffect(() => useAuthStore.subscribe((next, previous) => {
    if (authSessionIdentity(next) !== authSessionIdentity(previous)) {
      setAccountVisit((visit) => visit + 1);
    }
  }), []);
  return <LicenseRecordVisit key={JSON.stringify([id, party, identity, accountVisit])} id={id} party={party} backHref={backHref} />;
}

function LicenseRecordVisit({ id, party, backHref }: { id: string; party: 'buyer' | 'seller'; backHref?: string }) {
  const [record, setRecord] = useState<LicenseRecord | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [readAttempt, setReadAttempt] = useState(0);
  const [deliveryStatus, setDeliveryStatus] = useState('Loading…');
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | null>(null);
  const [payoutStatus, setPayoutStatus] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<'pdf' | 'confirmation' | null>(null);
  const live = useRef(false);
  const pending = useRef(false);
  const confirmed = useRef(false);

  // Retire retained callbacks before the replacement visit can accept actions.
  // Observe account transitions synchronously, including a batched A → B → A.
  useLayoutEffect(() => {
    live.current = true;
    const unsubscribe = useAuthStore.subscribe((next, previous) => {
      if (authSessionIdentity(next) !== authSessionIdentity(previous)) live.current = false;
    });
    return () => { live.current = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && live.current;
    setState('loading');
    setRecord(null);
    setDeliveryStatus('Loading…');
    setPaymentStatus(null);
    setPayoutStatus(null);
    async function read() {
      let value: LicenseRecord;
      try {
        value = await getLicenseRecord(id);
        if (!isCurrent()) return;
        setRecord(value);
        setState('ready');
      } catch {
        if (isCurrent()) setState('error');
        return;
      }

      if (party === 'seller') {
        try {
          const order = await getOrder(value.order.id, { signal: controller.signal });
          if (isCurrent()) {
            setDeliveryStatus(getSellerStatusPresentation(order.status).label);
            setPaymentStatus(sellerPaymentStatus(order));
            setPayoutStatus(sellerPayoutStatus(order));
          }
        } catch {
          if (isCurrent()) setDeliveryStatus('Status unavailable');
        }
      }
    }
    void read();
    return () => controller.abort();
  }, [id, party, readAttempt]);

  async function downloadPdf() {
    if (!live.current || state !== 'ready' || !record || pending.current) return;
    pending.current = true;
    setActionPending(true);
    setActionError(null);
    try {
      const blob = await downloadLicenseRecordPdf(id);
      if (!live.current) return;
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `licence-record-${id}.pdf`;
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      if (live.current) setActionError('pdf');
    } finally {
      if (live.current) { pending.current = false; setActionPending(false); }
    }
  }

  async function confirmDeletion() {
    if (!live.current || state !== 'ready' || !record || pending.current || confirmed.current ||
        party !== 'buyer' || record.status !== 'terminated' ||
        record.lifecycle_events.some((event) => event.event_type === 'deletion_confirmed')) return;
    pending.current = true;
    setActionPending(true);
    setActionError(null);
    try {
      const confirmation = await confirmLicenseRecordDeletion(id);
      if (!live.current) return;
      confirmed.current = true;
      setRecord((current) => current ? {
        ...current,
        lifecycle_events: [...current.lifecycle_events, {
          event_type: 'deletion_confirmed', reason: null, actor_type: 'buyer',
          occurred_at: confirmation.occurred_at,
          deletion_due_at: null, metadata: null,
        }],
      } : current);
    } catch {
      if (live.current) setActionError('confirmation');
    } finally {
      if (live.current) { pending.current = false; setActionPending(false); }
    }
  }

  if (state === 'loading') return <p className="text-sm text-gray-600">Loading licence record…</p>;
  if (state === 'error' || !record) return <div><p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-800">We could not load your licence record just now. Try again, or <Link href="/support" className="underline">contact support</Link> if it keeps happening.</p><button type="button" onClick={() => { if (live.current) setReadAttempt((attempt) => attempt + 1); }} className="mt-3 text-sm text-indigo-700 underline">Retry licence record</button></div>;

  const termination = record.lifecycle_events.find((event) => event.event_type === 'terminated');
  const deletionConfirmation = record.lifecycle_events.find((event) => event.event_type === 'deletion_confirmed');
  const canConfirmDeletion = party === 'buyer' && record.status === 'terminated' && !deletionConfirmation;
  const backTarget = backHref ?? (party === 'seller' ? '/dashboard/sales' : '/dashboard/orders');
  const backLabel = party === 'seller' ? 'sales' : 'purchases';

  return (
    <div className="space-y-6">
      <div>
        <Link href={backTarget} className="text-sm text-indigo-700 underline">← Back to {backLabel}</Link>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div><h1 className="text-2xl font-bold text-gray-900">Licence record</h1><p className="mt-1 text-sm text-gray-600">{record.listing.title}</p></div>
          <button type="button" disabled={actionPending} onClick={downloadPdf} className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{party === 'seller' && actionPending ? 'Preparing PDF…' : 'Download PDF'}</button>
        </div>
      </div>
      {actionError === 'pdf' && <p role="alert" className="text-sm text-red-800">The licence record PDF could not be downloaded. Please try again.</p>}
      <dl className="grid gap-4 rounded-lg border border-gray-200 p-5 text-sm sm:grid-cols-2">
        <div><dt className="text-gray-500">Order</dt><dd className="mt-1 break-all font-mono text-gray-900">{record.order.number ?? record.order.id}</dd></div>
        <div><dt className="text-gray-500">Accepted</dt><dd className="mt-1 text-gray-900">{formatDate(record.signature.accepted_at)}</dd></div>
        <div><dt className="text-gray-500">Buyer</dt><dd className="mt-1 text-gray-900"><PartyValue value={record.buyer} isViewer={party === 'buyer'} /></dd></div>
        <div><dt className="text-gray-500">Seller</dt><dd className="mt-1 text-gray-900"><PartyValue value={record.seller} isViewer={party === 'seller'} /></dd></div>
        <div className={party === 'seller' ? 'sm:col-span-2' : undefined}><dt className="text-gray-500">Signature</dt><dd className="mt-1 text-gray-900">{party === 'buyer' && 'typed_name' in record.signature ? (record.signature.typed_name ?? record.signature.principal_ref ?? record.signature.channel) : record.signature.channel}{party === 'buyer' && 'signer_title' in record.signature && record.signature.signer_title ? `, ${record.signature.signer_title}` : ''}</dd></div>
        <div><dt className="text-gray-500">Licence status</dt><dd className={`mt-1 font-semibold ${record.status === 'active' ? 'text-green-800' : 'text-red-800'}`}>{record.status === 'active' ? 'Active' : 'Terminated'}</dd></div>
        {party === 'seller' && <div><dt className="text-gray-500">Delivery status</dt><dd className="mt-1 font-semibold text-gray-900" aria-live="polite">{deliveryStatus}</dd></div>}
        {paymentStatus && (
          <div>
            <dt className="text-gray-500">Payment status</dt>
            <dd className="mt-1 text-gray-900">
              <span className="font-semibold">{paymentStatus.label}</span>
              {paymentStatus.detail && <span className="block text-xs text-gray-600">{paymentStatus.detail}</span>}
            </dd>
          </div>
        )}
        {party === 'seller' && payoutStatus && <div><dt className="text-gray-500">Payout status</dt><dd className="mt-1 font-semibold text-gray-900">{payoutStatus}</dd></div>}
      </dl>
      <p className="text-sm text-gray-700">{record.identity_notice}</p>
      {record.status === 'terminated' && (
        <section className="rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
          <h2 className="font-semibold">Deletion duty</h2>
          {actionError === 'confirmation' && <p role="alert" className="mt-2 text-red-800">The deletion confirmation could not be recorded. Please try again.</p>}
          <p className="mt-2">The licence is terminated. Delete the dataset and all copies under your control{termination?.deletion_due_at ? ` by ${formatDate(termination.deletion_due_at)}` : ' within the recorded deadline'}.</p>
          {deletionConfirmation ? <p className="mt-2 font-medium">Deletion confirmed {formatDate(deletionConfirmation.occurred_at)}.</p> : canConfirmDeletion && <button type="button" disabled={actionPending} onClick={confirmDeletion} className="mt-3 rounded-lg bg-amber-900 px-4 py-2 font-medium text-white disabled:opacity-50">Confirm deletion</button>}
        </section>
      )}
      <DocumentSection document={record.license} title={`${record.license.code} licence v${record.license.version}`} />
      <DocumentSection document={record.covenant} title={`${record.covenant.code} covenant v${record.covenant.version}`} />
      {record.rider && <DocumentSection document={record.rider} title="AI-Training Rider" />}
      {record.fulfilment_history.length > 0 && <section><h2 className="font-semibold text-gray-900">Fulfilment history</h2><ul className="mt-2 list-disc pl-5 text-sm text-gray-700">{record.fulfilment_history.map((event, index) => <li key={`${event.event_type}-${event.created_at}-${index}`}>{event.event_type.replaceAll('_', ' ')} — {formatDate(event.created_at)}</li>)}</ul></section>}
    </div>
  );
}
