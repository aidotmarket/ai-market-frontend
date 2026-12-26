'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { getOrder, getSellerMoneyStatement, type SellerMoneyStatement } from '@/api/orders';
import { customerLoadError } from '@/lib/customerMessages';
import { formatDate, formatPrice } from '@/lib/format';
import type { BuyerOrderDetail, SellerOrder } from '@/types';

export default function SalesOrderDetails({ order }: { order: SellerOrder }) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const pendingDelivery = order.status === 'pending_delivery';
  const paidSale = Boolean(order.paid_at && order.amount_cents > 0);
  if (pendingDelivery && !order.needs_action) return null;

  return (
    <div className="font-sans text-sm">
      <button
        type="button"
        aria-controls={panelId}
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="inline-flex cursor-pointer items-center font-medium text-[#3F51B5] underline hover:text-[#303F9F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3F51B5]"
      >
        Order details
      </button>
      {expanded && (
        <div id={panelId} className="mt-2 min-w-48 space-y-2 text-gray-700">
          {pendingDelivery ? (
            <>
              <p>
                After you deliver the files, mark this order as delivered through your connected AI assistant, such
                as <Link href="/docs/claude" className="font-medium text-[#3F51B5] underline">Claude</Link>. Orders
                can’t be marked as delivered from this dashboard page or from website chat.
              </p>
              <p>{paidSale
                ? 'Once the order is marked as delivered, its confirmation timing and net payout details will appear here. Delivery is confirmed by the buyer (or automatically after the 7-day inspection window when scheduled); subject to checks and any hold under the Terms, standard Stripe payouts release 48 hours after confirmation (at least 30 days after buyer confirmation for international USDC payouts), less any actual Stripe card processing fee.'
                : 'Once the order is marked as delivered, its confirmation timing will appear here.'}</p>
            </>
          ) : (
            <>
              <ConfirmationDate key={order.id} orderId={order.id} />
              {paidSale && <CardFeeDetails key={`${order.id}-fee`} orderId={order.id} orderStatus={order.status} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ConfirmationDate({ orderId }: { orderId: string }) {
  const [result, setResult] = useState<{ detail: BuyerOrderDetail } | { failed: true }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void getOrder(orderId, { signal }).then((detail) => {
      if (detail.id !== orderId) throw new Error('Order response mismatch');
      if (!signal.aborted) setResult({ detail });
    }).catch(() => {
      if (!signal.aborted) setResult({ failed: true });
    });
    return () => controller.abort();
  }, [orderId, attempt]);

  if (!result) return <p role="status">Loading order details…</p>;
  if ('failed' in result) {
    return (
      <>
        <p>{customerLoadError('order details')}</p>
        <button type="button" className="font-medium text-[#3F51B5] underline" onClick={() => {
          setResult(undefined);
          setAttempt(attempt + 1);
        }}>Try again</button>
      </>
    );
  }

  const { status, auto_confirm_at, confirmed_at } = result.detail;
  const date = confirmed_at || (status === 'delivered' ? auto_confirm_at : null);
  if (!date && status === 'delivered') {
    return <p>No automatic confirmation date is scheduled for this order</p>;
  }
  if (!date) return <p>No confirmation date available.</p>;

  return (
    <dl>
      <dt className="font-medium">{confirmed_at ? 'Confirmed' : 'Expected auto-confirmation'}</dt>
      <dd><time dateTime={date}>{formatDate(date)}</time></dd>
    </dl>
  );
}

function CardFeeDetails({ orderId, orderStatus }: { orderId: string; orderStatus: SellerOrder['status'] }) {
  const [statement, setStatement] = useState<SellerMoneyStatement | null>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getSellerMoneyStatement(orderId, signal).then((value) => {
      if (!signal.aborted) setStatement(value ?? null);
    }).catch(() => {
      if (!signal.aborted) setStatement(null);
    });
    return () => controller.abort();
  }, [orderId]);

  if (statement === undefined) return <p role="status">Loading payout details…</p>;

  const recovery = statement?.fee_snapshot_state === 'frozen' ? statement.R : null;
  // The statement also returns zero before a transfer is posted.
  const postedPayout = statement?.provider_ids.transfer_id ? statement.net_transfer_cents : null;
  return (
    <div>
      <p>{recovery == null
        ? 'Any applicable card processing fee is deducted at payout.'
        : recovery > 0 ? 'A card processing fee applies to this sale’s payout.' : 'No card processing fee applies to this sale’s payout.'}</p>
      {postedPayout != null ? (
        <dl>
          <dt className="font-medium">Net payout transferred</dt>
          <dd>{formatPrice(postedPayout / 100)}</dd>
        </dl>
      ) : statement !== null && orderStatus === 'delivered' ? (
        <p>Net payout transfers after delivery is confirmed, and the transferred amount will appear here.</p>
      ) : statement !== null && orderStatus === 'completed' ? (
        <p>Net payout will appear here once your payout transfer is posted.</p>
      ) : (
        <p>Net payout amount unavailable.</p>
      )}
    </div>
  );
}
