'use client';

import {workspaceEditionsEnabled} from '@/lib/workspaceEditions';
import { useListingEditions } from '@/hooks/useListingEditions';
import Link from 'next/link';
import { formatDate } from '@/lib/format';
import type { BuyerOrder } from '@/types';

interface OrderVersionAccessSummaryProps {
  order: Pick<BuyerOrder, 'listing_id' | 'access_expires_at' | 'access_expired' | 'purchased_version' | 'newer_version_available'>;
  compact?: boolean;
}

function EditionAccess({order}: OrderVersionAccessSummaryProps) {
  const version = order.purchased_version;
  const { rows, copy, label } = useListingEditions(order.newer_version_available ? order.listing_id : undefined);
  const versionLabel = label(version?.version_label ?? version?.label, version?.published_at);
  const purchasedId = version?.version_id ?? version?.id;
  // The endpoint orders active and superseded rows by publication time, then ID, descending.
  const newer = rows && [...rows.values()].find(row => {
    if (row.status !== 'active' || row.version_id === purchasedId) return false;
    if (!version?.published_at) return true;
    if (!row.published_at) return false;
    const difference = Date.parse(row.published_at) - Date.parse(version.published_at);
    return difference > 0 || (difference === 0 && row.version_id > (purchasedId ?? ''));
  });
  const newerName = newer && label(newer.version_label, newer.published_at);
  return <>
    {versionLabel && <p className="text-gray-700">
      Purchased version: <span className="font-medium text-gray-900">{versionLabel}</span>
      {version?.status === 'superseded' && <span className="text-amber-700"> (superseded)</span>}
    </p>}
    {order.newer_version_available && <>
      <Link href={`/listings/${order.listing_id}`} prefetch={false} className="inline-block font-medium text-[#3F51B5] hover:underline">
        {copy.newer}{newerName && <> · {newerName}</>}
      </Link>
      <p className="text-gray-600">{copy.keep}</p>
    </>}
  </>;
}

export default function OrderVersionAccessSummary({ order, compact = false }: OrderVersionAccessSummaryProps) {
  const version = order.purchased_version ?? null;
  const versionLabel = version?.version_label ?? version?.label ?? null;
  const versionStatus = version?.status ?? null;
  const isSuperseded = versionStatus === 'superseded';
  const listingHref = `/listings/${order.listing_id}`;

  if (!version && !order.access_expires_at && !order.newer_version_available) return null;

  return (
    <div className={compact ? 'space-y-1 text-xs' : 'rounded-lg border border-gray-200 p-4 text-sm'}>
      {workspaceEditionsEnabled() && !compact ? <EditionAccess order={order}/> : <>
      {versionLabel && (
        <p className={compact ? 'text-gray-600' : 'text-gray-700'}>
          Purchased version: <span className="font-medium text-gray-900">{versionLabel}</span>
          {isSuperseded && <span className="text-amber-700"> (superseded)</span>}
        </p>
      )}
      {order.newer_version_available && (
        <Link href={listingHref} prefetch={false} className="inline-block font-medium text-[#3F51B5] hover:underline">
          Newer version available
        </Link>
      )}
      </>}
      {order.access_expires_at && (
        <p className={order.access_expired ? 'font-medium text-red-700' : 'text-gray-600'}>
          {order.access_expired
            ? `Download window ended ${formatDate(order.access_expires_at)}.`
            : `Download window ends ${formatDate(order.access_expires_at)} (${formatTimeRemaining(order.access_expires_at)} remaining).`}
        </p>
      )}
    </div>
  );
}

export function formatTimeRemaining(expiresAt: string, now = Date.now()) {
  const expiresMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return 'unknown time';
  const ms = expiresMs - now;
  if (ms <= 0) return 'expired';
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}
