'use client';

import type { ConversationStatus } from '@/types';

type BadgeConfig = { css: string; label: string };

const SHARED_STATUS_BADGE: Record<ConversationStatus, BadgeConfig> = {
  auto_answered: { css: 'bg-green-100 text-green-800', label: 'Auto-answered' },
  escalated: { css: 'bg-yellow-100 text-yellow-800', label: 'Escalated' },
  awaiting_seller: { css: 'bg-yellow-100 text-yellow-800', label: 'Awaiting seller' },
  seller_replied: { css: 'bg-[#E8EAF6] text-[#303F9F]', label: 'Seller replied' },
  awaiting_buyer: { css: 'bg-[#E8EAF6] text-[#303F9F]', label: 'Awaiting buyer' },
  closed: { css: 'bg-gray-100 text-gray-600', label: 'Closed' },
  resolved: { css: 'bg-gray-100 text-gray-600', label: 'Resolved' },
};

const SELLER_STATUS_OVERRIDES: Partial<Record<ConversationStatus, BadgeConfig>> = {
  escalated: { css: 'bg-red-100 text-red-800', label: 'Needs reply' },
  awaiting_seller: { css: 'bg-red-100 text-red-800', label: 'Awaiting your reply' },
  seller_replied: { css: 'bg-[#E8EAF6] text-[#303F9F]', label: 'Replied' },
};

export function InquiryStatusBadge({ status, role }: { status: ConversationStatus; role: 'buyer' | 'seller' }) {
  const s = (role === 'seller' ? SELLER_STATUS_OVERRIDES[status] : undefined)
    ?? SHARED_STATUS_BADGE[status]
    ?? { css: 'bg-gray-100 text-gray-600', label: status };
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${s.css}`}>
      {s.label}
    </span>
  );
}

export function InquiryListFailure({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
      {error} <button type="button" onClick={onRetry}>Retry inquiries</button>
    </div>
  );
}
