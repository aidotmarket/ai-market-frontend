'use client';
import { customerLoadError, customerActionError } from '@/lib/customerMessages';
import PurchasedLicenseDisplay from '@/components/orders/PurchasedLicenseDisplay';
import PurchaseEvidence, { DeliveryBlockedNotice, PurchaseNotices, purchasedDescriptionShown, purchaseEvidenceTechnicalDetails } from '@/components/orders/PurchaseEvidence';
import TechnicalDetails, { type TechnicalDetail } from '@/components/TechnicalDetails';
import AcceptedLicenseDocument from '@/components/orders/AcceptedLicenseDocument';
import { deliveryPermitted } from '@/lib/order-purchase-evidence';

import { canonicalOrderId } from '@/lib/order-route';
import { ACTION_AUTH_REFRESH, isLegacyActionAuthError } from '@/lib/action-auth-error';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatBuyerOrderRef, orderStatusPresentation } from '@/lib/order-status';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { useParams, useSearchParams } from 'next/navigation';
import { getOrder, getOrderAccess, getOrderEvents, parseOrderDetail } from '@/api/orders';
import { RecoveryDisplayBoundary, RecoveryRenderBoundary, useViewRecovery } from '@/components/SessionViewRecovery';
import { authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { getTransaction, confirmTransaction, deliverTransaction } from '@/api/transactions';
import { formatPrice, formatDate } from '@/lib/format';
import { useToast } from '@/components/Toast';
import { useAuthStore } from '@/store/auth';
import WorkspaceDownload from '@/components/orders/WorkspaceDownload';
import { reportUnfinishedWorkspaceDownloads } from '@/components/orders/workspaceDownloadOutcome';
import WorkspacePurchaseRecovery from '@/components/orders/WorkspacePurchaseRecovery';
import OrderVersionAccessSummary from '@/components/orders/OrderVersionAccessSummary';
import OrderProblemReport from '@/components/orders/OrderProblemReport';
import { useTermsGate } from '@/components/legal/TermsGate';
import type { BuyerOrderDetail, OrderAccessResponse, OrderEvent, Transaction, TransactionStatus, TransactionEvent } from '@/types';
import { AxiosError } from 'axios';
import { useAllAI } from '@/components/allai/AllAIContext';
import GatewayDeliverySection from '@/components/orders/GatewayDeliverySection';

const ORDER_EVENT_LABELS: Record<string, string> = {
  created: 'Order placed',
  paid: 'Payment received',
  payment_received: 'Payment received',
  delivery_completed: 'Delivered',
  delivered: 'Delivered',
  confirmed: 'Confirmed',
  auto_confirmed: 'Confirmed',
  disputed: 'Issue reported',
  refunded: 'Refunded',
};

function orderEventLabel(event: OrderEvent): string {
  if (event.description?.trim()) return event.description;
  const type = event.event_type?.trim() ?? '';
  const readableType = type.replace(/_/g, ' ').trim();
  return ORDER_EVENT_LABELS[type] ?? (readableType ? readableType[0].toUpperCase() + readableType.slice(1) : 'Order updated');
}

const TX_STATUS_BADGE: Record<TransactionStatus, string> = {
  initiated: 'bg-gray-100 text-gray-600',
  quoted: 'bg-gray-100 text-gray-600',
  accepted: 'bg-[#E8EAF6] text-[#303F9F]',
  checkout_pending: 'bg-yellow-100 text-yellow-800',
  paid: 'bg-[#E8EAF6] text-[#303F9F]',
  fulfilling: 'bg-yellow-100 text-yellow-800',
  delivered: 'bg-indigo-100 text-indigo-800',
  confirmed: 'bg-green-100 text-green-800',
  settled: 'bg-green-100 text-green-800',
};

const TX_STATUS_LABEL: Record<TransactionStatus, string> = {
  initiated: 'Initiated',
  quoted: 'Quoted',
  accepted: 'Accepted',
  checkout_pending: 'Checkout Pending',
  paid: 'Paid',
  fulfilling: 'Fulfilling',
  delivered: 'Delivered',
  confirmed: 'Confirmed',
  settled: 'Settled',
};

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const orderId = canonicalOrderId(params.id);
  const txIdParam = searchParams.get('tx');
  const issueProposal = searchParams.get('issue_report');
  const userId = useAuthStore((s) => s.user?.id);
  const token = useAuthStore((s) => s.token);
  const sessionGeneration = useSessionGeneration(token);

  // Order/query/account changes retire the whole visit. Routine credential
  // rotation retires only transaction actions, preserving active downloads.
  return <OrderDetailVisit key={JSON.stringify([orderId, txIdParam, userId, issueProposal])}
    issueProposal={issueProposal} orderId={orderId} txIdParam={txIdParam} userId={userId} sessionGeneration={sessionGeneration} />;
}

function OrderDetailVisit({ orderId, txIdParam, userId, sessionGeneration, issueProposal }: {
  orderId: string; issueProposal: string | null; txIdParam: string | null; userId: string | undefined; sessionGeneration: number;
}) {
  const { openReportIssue } = useAllAI();
  useEffect(() => {
    if (userId && issueProposal && issueProposal.length <= 128) openReportIssue(orderId, issueProposal);
  }, [userId, issueProposal, orderId, openReportIssue]);
  const [order, setOrder] = useState<BuyerOrderDetail | null>(null);
  const isBuyerOfRecord = order !== null && order.id === orderId && userId === order.buyer_id;
  const isSellerOfRecord = order !== null && order.id === orderId && userId === order.seller_id;
  const [events, setEvents] = useState<OrderEvent[]>([]);
  const [orderAccess, setOrderAccess] = useState<{ orderId: string; buyerId: string; status: string; data: OrderAccessResponse } | null>(null);
  // Bumped after an earlier Workspace download was given back, to read access again.
  const [accessRead, setAccessRead] = useState(0);
  const accessReadSeen = useRef(0);
  // Keep legacy downloads hidden until the gateway check has completed for this order.
  const [nonGatewayOrderId, setNonGatewayOrderId] = useState<string | null>(null);
  const handleGatewayPresence = useCallback((present: boolean) => {
    setNonGatewayOrderId(present ? null : orderId);
  }, [orderId]);
  const [licenceTechnicalDetails, setLicenceTechnicalDetails] = useState<TechnicalDetail[]>([]);
  const [downloadLoading, setDownloadLoading] = useState(false);
  const [workspaceDownloadReady, setWorkspaceDownloadReady] = useState<string | null>(null);
  useEffect(() => {setWorkspaceDownloadReady(null);}, [orderId]);
  const [downloadError, setDownloadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const recoveryOwner = useRef(authSessionOwner());
  const readGeneration = useRef(0);
  const mounted = useRef(false);
  const [renderFailed, setRenderFailed] = useState(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; readGeneration.current++; }; }, []);
  // A mounted transaction owns its pending commands in a separate controller.
  // Keep that controller mounted and unresolved instead of rotating its action
  // generation for a display exception. Initial failed reads have no child yet.
  const recovery = useViewRecovery((!!error || (renderFailed && !txIdParam)) && !loading, {
    view: 'order_detail', target: orderId, failure: renderFailed ? 'render_failed' : 'normal_read_failed',
    current: () => mounted.current && isAuthSessionOwner(recoveryOwner.current) && useAuthStore.getState().user?.id === userId,
    snapshot: () => ({ saved_drafts: null, unsent_text: null, conversation_selection: { orderId, txIdParam, issueProposal },
      unknown_mutations: { downloadLoading, downloadError }, generation: readGeneration.current }),
    install: raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid order');
      const data = raw as BuyerOrderDetail;
      if (data.id !== orderId || (data.buyer_id !== userId && data.seller_id !== userId)
        || typeof data.status !== 'string' || typeof data.created_at !== 'string') throw new Error('Order scope changed');
      const value = parseOrderDetail(data);
      if (!Number.isFinite(value.amount)) throw new Error('Invalid order amount');
      setOrder(value); setError(''); setLoading(false); setRenderFailed(false); return value;
    },
  });

  useEffect(() => {
    let cancelled = false;
    readGeneration.current++;
    setOrder(null);
    setNonGatewayOrderId(null);
    setLoading(true);
    setError('');

    const fetches: [Promise<BuyerOrderDetail>, Promise<OrderEvent[]>] = [
      getOrder(orderId),
      getOrderEvents(orderId).catch(() => [] as OrderEvent[]),
    ];

    Promise.all(fetches)
      .then(([orderData, eventsData]) => {
        if (cancelled) return;
        setOrder(orderData);
        setEvents(eventsData);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof AxiosError && err.response?.status === 404) {
          setError('Order not found.');
        } else {
          setError(isLegacyActionAuthError(err) ? ACTION_AUTH_REFRESH : customerLoadError("order details"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [orderId, txIdParam, userId]);

  useEffect(() => {
    // A re-read after a give-back keeps the shown access until the new answer,
    // so a download panel already on screen stays mounted.
    const reread = accessRead !== accessReadSeen.current;
    accessReadSeen.current = accessRead;
    if (!reread) {
      setOrderAccess(null);
      setDownloadError('');
      setDownloadLoading(false);
    }
    if (!isBuyerOfRecord || !order || order.access_expired || !deliveryPermitted(order.delivery_access_state)) return;
    const status = String(order.status);
    if (status !== 'partially_refunded' && (order.workspace_delivery || !['fulfilled', 'delivered', 'completed'].includes(status))) return;
    const buyerId = order.buyer_id;

    let cancelled = false;
    if (!reread) setDownloadLoading(true);
    getOrderAccess(orderId)
      .then((data) => { if (!cancelled) setOrderAccess({ orderId, buyerId, status, data }); })
      .catch(error => { if (!cancelled) setDownloadError(isLegacyActionAuthError(error) ? ACTION_AUTH_REFRESH : 'We could not prepare your download access just now. Reload this order, or contact support if it keeps happening.'); })
      .finally(() => { if (!cancelled) setDownloadLoading(false); });
    return () => { cancelled = true; };
  }, [isBuyerOfRecord, order?.buyer_id, order?.workspace_delivery, order?.access_expired, order?.status, order?.delivery_access_state, orderId, accessRead]);

  // A Workspace download whose tab closed before it reported is reported at
  // this visit, unless another tab is still downloading it. This runs before
  // the panel decision: a partially refunded order with no downloads left shows
  // no panel until the give-back, so access is read again after one.
  const reportEarlierDownloads = isBuyerOfRecord && !!order?.workspace_delivery && !order.access_expired && deliveryPermitted(order.delivery_access_state);
  useEffect(() => {
    if (!reportEarlierDownloads) return;
    let cancelled = false;
    void reportUnfinishedWorkspaceDownloads(orderId).then(gaveBack => { if (gaveBack && !cancelled) setAccessRead(count => count + 1); });
    return () => { cancelled = true; };
  }, [reportEarlierDownloads, orderId]);

  if (loading || (order && order.id !== orderId)) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent"></div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
        {error || 'Order not found.'}
        <button type="button" onClick={() => openReportIssue(orderId, undefined, renderFailed ? 'order_detail:render_failed' : 'order_detail:normal_read_failed')}>Report Issue</button>
        {recovery.message && <p role="status">{recovery.message}</p>}
      </div>
    );
  }

  const access = orderAccess?.orderId === orderId && orderAccess.buyerId === userId && orderAccess.status === String(order.status)
    ? orderAccess.data : null;
  // Partial refunds retain only rights evidenced by this order's server read.
  // Workspace metadata never contains credentials; the explicit download still reauthorizes.
  const retainedPartialAccess = String(order.status) === 'partially_refunded' &&
    access?.order_id === orderId && access.is_delivered === true && access.is_revoked === false && access.access_open === true &&
    !order.access_expired && (order.workspace_delivery
      ? Number.isFinite(access.downloads_remaining) && (access.downloads_remaining ?? 0) > 0
      : access.delivery_type === 'reference' && access.can_download === true &&
        access.download_urls?.some((file) => /^https?:\/\//i.test(file.url)) === true);
  const deliveryAllowed = deliveryPermitted(order.delivery_access_state);
  const downloadEligible = deliveryAllowed && (['fulfilled', 'delivered', 'completed'].includes(String(order.status)) || retainedPartialAccess);

  const { badge: statusCss, label: statusLabel } = orderStatusPresentation(order.status);

  const party = isBuyerOfRecord || isSellerOfRecord;
  const sellerDownloadNote = order.status === 'fulfilled' && isSellerOfRecord && !isBuyerOfRecord;
  const downloadExpired = (['fulfilled', 'delivered', 'completed'].includes(String(order.status)) || order.workspace_delivery) && isBuyerOfRecord && order.access_expired;
  // Every child of the download area is gated on one of these. The gateway
  // section can still render nothing, so the wrapper also hides when empty.
  const downloadArea = (party && !deliveryAllowed) || sellerDownloadNote || downloadExpired || (isBuyerOfRecord && deliveryAllowed);
  const technicalDetails = party ? [...purchaseEvidenceTechnicalDetails(order), ...licenceTechnicalDetails] : [];

  // Reading order: summary, listing and evidence notices, download (a delivery
  // block leads it), actions, licence bought, description at purchase, history,
  // then technical details.
  return (
    <RecoveryDisplayBoundary attempt={recovery.attempt} display={recovery.progress?.display} installed={order}><div>
      <Link href="/dashboard/orders" className="text-sm text-[#3F51B5] hover:underline mb-4 inline-block">
        &larr; Back to Purchases
      </Link>

      <div className="space-y-6">
          <RecoveryRenderBoundary resetKey={order} onFailure={() => { setRenderFailed(true); if (recovery.attempt) void recovery.attempt.stop('failed'); }}>
          <div className="rounded-lg border border-gray-200 p-6" data-order-section="summary">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div>
                <h1 className="text-xl font-bold text-gray-900">{order.listing_title || `Order ${formatBuyerOrderRef(order)}`}</h1>
                {order.listing_title && <p className="mt-1 text-sm text-gray-500">Order {formatBuyerOrderRef(order)}</p>}
              </div>
              <span className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-medium ${statusCss}`}>
                {statusLabel}
              </span>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-gray-500">Seller</dt>
                <dd className="font-medium text-gray-900">Identified to ai.market for this order</dd>
              </div>
              <div>
                <dt className="text-gray-500">Amount Paid</dt>
                <dd className="font-medium text-gray-900">{formatPrice(order.amount)}</dd>
              </div>
              <div>
                <dt className="text-gray-500">Purchase Date</dt>
                <dd className="font-medium text-gray-900">{formatDate(order.created_at)}</dd>
              </div>
            </dl>
            <div className="mt-4">
              <OrderVersionAccessSummary order={order} />
            </div>
          </div>
          </RecoveryRenderBoundary>

          {/* Listing notice and purchase evidence notice, once, before the download. */}
          {party && <PurchaseNotices order={order} isBuyerOfRecord={isBuyerOfRecord} />}

          {/* Access / Download section. A blocked delivery is said first. */}
          {downloadArea && <div className="space-y-6 empty:hidden" data-order-section="download">
          {party && <DeliveryBlockedNotice order={order} />}

          {sellerDownloadNote && (
            <p>Downloads are available to the buyer of this order.</p>
          )}

          {downloadExpired && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-6">
              <h2 className="text-lg font-semibold text-red-900">Download window expired</h2>
              <p className="mt-2 text-sm text-red-700">
                This order&apos;s download window has ended. No download access is available for this purchase.
              </p>
            </div>
          )}

          {isBuyerOfRecord && deliveryAllowed && <GatewayDeliverySection key={`gateway:${order.id}`} orderId={order.id} onPresenceChange={handleGatewayPresence} />}

          {order.workspace_delivery && deliveryAllowed && isBuyerOfRecord && !order.access_expired && String(order.status)==='pending_delivery' && <WorkspacePurchaseRecovery key={`recovery:${order.id}`} orderId={order.id} onReady={setOrder} />}
          {order.workspace_delivery && isBuyerOfRecord && !order.access_expired && downloadEligible && (workspaceDownloadReady === `${orderId}:${userId}` ? <WorkspaceDownload key={`download:${order.id}`} orderId={order.id} deliveryAccessState={order.delivery_access_state} /> : <WorkspaceDownloadActivation key={`activation:${sessionGeneration}`} onReady={() => setWorkspaceDownloadReady(`${orderId}:${userId}`)} />)}

          {downloadEligible && !order.workspace_delivery && nonGatewayOrderId === order.id && isBuyerOfRecord && !order.access_expired && (
            <div className="rounded-lg border border-gray-200 p-6">
              <h2 className="text-lg font-semibold text-gray-900">Downloads</h2>
              {downloadLoading ? (
                <p className="mt-2 text-sm text-gray-600">Preparing download access...</p>
              ) : access?.delivery_type === 'reference' && access.can_download && access.download_urls?.some((file) => /^https?:\/\//i.test(file.url)) ? (
                <ul className="mt-4 space-y-3">
                  {access.download_urls.filter((file) => /^https?:\/\//i.test(file.url)).map((file) => (
                    <li key={file.url}>
                      <ReferenceDownload key={`${orderId}:${userId}:${sessionGeneration}`} url={file.url} filename={file.filename} />
                    </li>
                  ))}
                </ul>
              ) : (
                <div><p className="mt-2 text-sm text-gray-600">{downloadError || 'We could not prepare your download access just now. Reload this order, or contact support if it keeps happening.'}</p><button type="button" onClick={() => window.location.reload()} className="min-h-11 underline">Reload order</button> <Link href="/support" className="underline">Contact support</Link></div>
              )}
            </div>
          )}
          </div>}

          {/* Actions */}
          <div className="space-y-6" data-order-section="actions">
          <OrderTransaction key={`transaction:${sessionGeneration}`} issueProposal={issueProposal} orderId={orderId} txIdParam={txIdParam}
            isBuyerOfRecord={isBuyerOfRecord} isSellerOfRecord={isSellerOfRecord} />

          {(party || renderFailed) && <div className="rounded-lg border border-gray-200 p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-3">Actions</h2>
            {party && <Link href={`/dashboard/${isBuyerOfRecord ? 'orders' : 'sales'}/${encodeURIComponent(order.id)}/license-record`} className="mb-3 block text-sm text-indigo-700 underline">Original licence record</Link>}
            {/* A display failure keeps its own report, which carries what failed. */}
            {renderFailed && <button
              type="button"
              onClick={() => openReportIssue(orderId, undefined, 'order_detail:render_failed')}
              className="block w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 text-center hover:bg-gray-50 sm:w-auto"
            >
              Report this display problem
            </button>}
          </div>}
          {party && <OrderProblemReport key={`problem:${order.id}`} orderId={order.id} userId={userId} />}
          </div>

          {/* Licence bought */}
          {party && <div className="space-y-6" data-order-section="licence">
            {order.purchased_presentation !== undefined && <AcceptedLicenseDocument key={`accepted:${order.id}`} orderId={order.id} />}
            {isBuyerOfRecord && <PurchasedLicenseDisplay orderId={order.id} listingId={order.listing_id} omitOriginalEvidence onTechnicalDetails={setLicenceTechnicalDetails} />}
          </div>}

          {/* Description at purchase */}
          {party && purchasedDescriptionShown(order) && <div data-order-section="description"><PurchaseEvidence order={order} isBuyerOfRecord={isBuyerOfRecord} withDeliveryNotice={false} withTechnicalDetails={false} withNotices={false} /></div>}

          {/* Event Timeline */}
          {events.length > 0 && (
            <div className="rounded-lg border border-gray-200 p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Timeline</h2>
              <div className="space-y-4">
                {events.map((event) => (
                  <div key={event.id} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <div className="h-2 w-2 rounded-full bg-gray-400 mt-2"></div>
                      <div className="w-px flex-1 bg-gray-200"></div>
                    </div>
                    <div className="pb-4">
                      <p className="text-sm text-gray-900">{orderEventLabel(event)}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{formatDate(event.created_at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Technical details: exact values for support or a lawyer. */}
          {technicalDetails.length > 0 && <section aria-label="Order technical details" className="rounded-lg border border-gray-200 p-6" data-order-section="technical">
            <TechnicalDetails items={technicalDetails} />
          </section>}
      </div>
    </div></RecoveryDisplayBoundary>
  );
}

// A pending activation belongs to its credential generation; an activated downloader
// lives outside this boundary and keeps its operation and completed-file progress.
function WorkspaceDownloadActivation({ onReady }: { onReady: () => void }) {
  const { ensureTermsAccepted, TermsGatePrompt, checkingTerms } = useTermsGate('order_download');
  const lifetime = useRef<object | null>(null);
  useLayoutEffect(() => {
    lifetime.current = {};
    return () => { lifetime.current = null; };
  }, []);
  return <>
    <TermsGatePrompt />
    <button type="button" disabled={checkingTerms} onClick={() => {
      const owner = lifetime.current;
      return ensureTermsAccepted(() => { if (owner && lifetime.current === owner) onReady(); });
    }} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Continue to download</button>
  </>;
}

// Only transaction reads, Terms and action ownership restart on credential rotation.
function OrderTransaction({ orderId, txIdParam, isBuyerOfRecord, isSellerOfRecord }: {
  orderId: string; issueProposal: string | null; txIdParam: string | null; isBuyerOfRecord: boolean; isSellerOfRecord: boolean;
}) {
  const { toast } = useToast();
  const lifetime = useRef<object | null>(null);
  const actionPending = useRef(false);
  useLayoutEffect(() => {
    lifetime.current = {};
    return () => { lifetime.current = null; };
  }, []);
  // Confirm receipt is the buyer's action and Mark delivered the seller's: each asks its own question.
  const confirmGate = useTermsGate('order_confirm_receipt');
  const deliverGate = useTermsGate('order_mark_delivered');
  const checkingTerms = confirmGate.checkingTerms || deliverGate.checkingTerms;
  const [tx, setTx] = useState<Transaction | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [delivering, setDelivering] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (txIdParam) {
      getTransaction(txIdParam).then((data) => {
        if (!cancelled) setTx(data.order_id === orderId ? data : null);
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [orderId, txIdParam]);

  const handleConfirm = async () => {
    const owner = lifetime.current;
    let dispatched = false;
    await confirmGate.ensureTermsAccepted(async () => {
      if (!owner || lifetime.current !== owner || dispatched || actionPending.current || !isBuyerOfRecord || !tx) return;
      dispatched = true;
      actionPending.current = true;
      setConfirming(true);
      try {
        const updated = await confirmTransaction(tx.id);
        if (lifetime.current !== owner) return;
        if (updated.order_id !== orderId || updated.id !== tx.id) throw new Error('Transaction response mismatch');
        setTx(updated);
        toast('Receipt confirmed!', 'success');
      } catch (error) {
        if (lifetime.current === owner) toast(isLegacyActionAuthError(error) ? ACTION_AUTH_REFRESH : customerActionError("confirm receipt"), 'error');
      } finally {
        if (lifetime.current === owner) {
          actionPending.current = false;
          setConfirming(false);
        }
      }
    });
  };

  const handleDeliver = async () => {
    const owner = lifetime.current;
    let dispatched = false;
    await deliverGate.ensureTermsAccepted(async () => {
      if (!owner || lifetime.current !== owner || dispatched || actionPending.current || !isSellerOfRecord || !tx) return;
      dispatched = true;
      actionPending.current = true;
      setDelivering(true);
      try {
        const updated = await deliverTransaction(tx.id, { proof_type: 'manual', notes: 'Marked delivered by seller' });
        if (lifetime.current !== owner) return;
        if (updated.order_id !== orderId || updated.id !== tx.id) throw new Error('Transaction response mismatch');
        setTx(updated);
        toast('Marked as delivered!', 'success');
      } catch (error) {
        if (lifetime.current === owner) toast(isLegacyActionAuthError(error) ? ACTION_AUTH_REFRESH : customerActionError("mark as delivered"), 'error');
      } finally {
        if (lifetime.current === owner) {
          actionPending.current = false;
          setDelivering(false);
        }
      }
    });
  };

  return <>
    <confirmGate.TermsGatePrompt />
    <deliverGate.TermsGatePrompt />
          {/* Transaction detail */}
          {tx && (
            <div className="rounded-lg border border-gray-200 p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-gray-900">Transaction</h2>
                <span className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-medium ${TX_STATUS_BADGE[tx.status as TransactionStatus] || 'bg-gray-100 text-gray-600'}`}>
                  {TX_STATUS_LABEL[tx.status as TransactionStatus] || tx.status}
                </span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-gray-500">Transaction #</dt>
                  <dd className="font-mono font-medium text-gray-900">{tx.tx_number}</dd>
                </div>
                <div>
                  <dt className="text-gray-500">Amount</dt>
                  <dd className="font-medium text-gray-900">{formatPrice(tx.amount_cents / 100)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500">Platform Fee</dt>
                  <dd className="font-medium text-gray-900">{formatPrice(tx.platform_fee_cents / 100)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500">Seller Receives</dt>
                  <dd className="font-medium text-gray-900">{formatPrice(tx.seller_amount_cents / 100)}</dd>
                </div>
                {tx.paid_at && (
                  <div>
                    <dt className="text-gray-500">Paid At</dt>
                    <dd className="font-medium text-gray-900">{formatDate(tx.paid_at)}</dd>
                  </div>
                )}
                {tx.delivered_at && (
                  <div>
                    <dt className="text-gray-500">Delivered At</dt>
                    <dd className="font-medium text-gray-900">{formatDate(tx.delivered_at)}</dd>
                  </div>
                )}
              </dl>

              {/* Action buttons based on TX status */}
              <div className="mt-4 flex flex-col sm:flex-row gap-3">
                {tx.status === 'delivered' && isBuyerOfRecord && (
                  <button
                    onClick={handleConfirm}
                    disabled={confirming || checkingTerms}
                    className="rounded-lg bg-green-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {confirming || confirmGate.checkingTerms ? 'Confirming…' : 'Confirm Receipt'}
                  </button>
                )}
                {tx.status === 'fulfilling' && isSellerOfRecord && (
                  <button
                    onClick={handleDeliver}
                    disabled={delivering || checkingTerms}
                    className="rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {delivering || deliverGate.checkingTerms ? 'Marking…' : 'Mark Delivered'}
                  </button>
                )}
              </div>

              {/* Transaction events timeline */}
              {tx.events && tx.events.length > 0 && (
                <div className="mt-6 border-t border-gray-100 pt-4">
                  <h3 className="text-sm font-semibold text-gray-900 mb-3">Transaction Timeline</h3>
                  <div className="space-y-3">
                    {tx.events.map((evt: TransactionEvent) => (
                      <div key={evt.id} className="flex gap-3">
                        <div className="flex flex-col items-center">
                          <div className="h-2 w-2 rounded-full bg-blue-400 mt-2"></div>
                          <div className="w-px flex-1 bg-gray-200"></div>
                        </div>
                        <div className="pb-2">
                          <p className="text-sm text-gray-900">
                            {evt.event_type.replace(/_/g, ' ')}
                            {evt.from_status && evt.to_status && (
                              <span className="text-gray-500"> - {evt.from_status} → {evt.to_status}</span>
                            )}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">
                            {evt.actor_type} · {formatDate(evt.created_at)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

  </>;
}

function ReferenceDownload({ url, filename }: { url: string; filename?: string | null }) {
  const { ensureTermsAccepted, TermsGatePrompt, checkingTerms, termsAccepted } = useTermsGate('order_download', {
    preloadAcceptance: true,
    requireAcceptance: true,
  });
  const [ready, setReady] = useState(false);

  return (
    <>
      {ready && termsAccepted ? (
        <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          className="text-sm text-[#3F51B5] hover:underline">
          {filename ? `Open download ${filename}` : 'Open download'}
        </a>
      ) : (
        <button type="button" disabled={checkingTerms}
          onClick={() => {
            if (termsAccepted) {
              window.open(url, '_blank', 'noopener,noreferrer');
            } else {
              void ensureTermsAccepted(() => setReady(true));
            }
          }}
          className="text-sm text-[#3F51B5] hover:underline">
          {filename ? `Download ${filename}` : 'Download'}
        </button>
      )}
      <TermsGatePrompt />
    </>
  );
}
