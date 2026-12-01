'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  getNotifications,
  getUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationItem,
} from '@/api/notifications';
import { useAllAI } from '@/components/allai/AllAIContext';

const SUPPORT_TYPES = new Set(['support_ticket_status_changed', 'support_ticket_message']);
const NOTIFICATION_PAGE_SIZE = 20;

function extractListingTitle(notification: Pick<NotificationItem, 'type' | 'metadata'>): string | null {
  if (notification.type !== 'inquiry_replied') return null;
  const raw = notification.metadata?.listing_title;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatNotificationType(type: NotificationItem['type']): string {
  switch (type) {
    case 'data_request_matched':
      return 'Data request match';
    case 'inquiry_replied':
      return 'Inquiry reply';
    case 'license_terminated':
      return 'Licence terminated';
    default: {
      if (!/^[a-z][a-z0-9_]*$/.test(type)) return 'Notification';
      const label = type.replace(/_+/g, ' ').trim();
      return label.charAt(0).toUpperCase() + label.slice(1);
    }
  }
}

function formatNotificationTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function extractPublicRef(notification: Pick<NotificationItem, 'metadata' | 'link_url' | 'body' | 'title'>): string | null {
  const metadataRef = notification.metadata.public_ref ?? notification.metadata.ticket_public_ref ?? notification.metadata.ticket_ref;
  if (typeof metadataRef === 'string' && metadataRef.trim()) return metadataRef.trim();

  const linkMatch = notification.link_url?.match(/\/support\/tickets\/([^/?#]+)/);
  if (linkMatch?.[1]) return decodeURIComponent(linkMatch[1]);

  const textMatch = `${notification.title} ${notification.body ?? ''}`.match(/\bT-[A-Z0-9-]+\b/i);
  return textMatch?.[0] ?? null;
}

export function getNotificationClickAction(notification: NotificationItem):
  | { kind: 'allai'; prompt: string }
  | { kind: 'route'; href: string }
  | { kind: 'inline' } {
  if (SUPPORT_TYPES.has(notification.type) || notification.link_url?.startsWith('/support/tickets/')) {
    const publicRef = extractPublicRef(notification);
    return { kind: 'allai', prompt: publicRef ? `status of ticket ${publicRef}` : 'show my support ticket status' };
  }

  if (notification.link_url) return { kind: 'route', href: notification.link_url };
  return { kind: 'inline' };
}

export function NotificationList({
  notifications,
  onNotificationClick,
}: {
  notifications: NotificationItem[];
  onNotificationClick: (notification: NotificationItem) => void;
}) {
  if (notifications.length === 0) {
    return <p className="px-4 py-6 text-sm text-gray-500">No notifications yet.</p>;
  }

  return (
    <ul className="max-h-96 overflow-y-auto divide-y divide-gray-100">
      {notifications.map((notification) => {
        const unread = !notification.read_at;
        const listingTitle = extractListingTitle(notification);
        return (
          <li key={notification.id}>
            <button
              type="button"
              onClick={() => onNotificationClick(notification)}
              className={`block w-full px-4 py-3 text-left transition-colors hover:bg-gray-50 ${unread ? 'bg-blue-50/60' : 'bg-white'}`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${unread ? 'bg-blue-600' : 'bg-gray-300'}`}
                  aria-hidden="true"
                />
                <span className="sr-only">{unread ? 'Unread notification' : 'Read notification'}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-3">
                    <span className="text-sm font-semibold text-gray-900">{notification.title}</span>
                    <span className="shrink-0 text-xs text-gray-500">{formatNotificationTime(notification.created_at)}</span>
                  </span>
                  {listingTitle && (
                    <span className="mt-0.5 block truncate text-xs font-medium text-gray-700">{listingTitle}</span>
                  )}
                  {notification.body && (
                    <span className="mt-1 block text-sm leading-snug text-gray-600">{notification.body}</span>
                  )}
                  <span className="mt-1 block text-xs text-gray-400">{formatNotificationType(notification.type)}</span>
                </span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function NotificationCenter({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const allAI = useAllAI();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [nextOffset, setNextOffset] = useState(0);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSavingReadStatus, setIsSavingReadStatus] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [isUnavailable, setIsUnavailable] = useState(false);
  // Only the latest read may replace the snapshot; writes and lifecycle cleanup invalidate it.
  const readVersion = useRef(0);
  const lifecycle = useRef(0);
  const pendingWrites = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const visibleUnreadCount = Math.min(unreadCount ?? 0, 99);
  const hasMore = totalCount !== null && nextOffset < totalCount;

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const version = ++readVersion.current;
    setIsLoading(true);
    setIsLoadingMore(false);
    setLoadMoreFailed(false);
    try {
      const [list, count] = await Promise.all([
        getNotifications({ limit: NOTIFICATION_PAGE_SIZE }),
        getUnreadNotificationCount(),
      ]);
      if (version !== readVersion.current) return;
      const nextItems = list.items;
      const nextCount = count.unread_count;
      setHasSnapshot(true);
      setIsUnavailable(false);
      setNotifications(nextItems);
      setTotalCount(typeof list.total === 'number' ? list.total : null);
      setNextOffset(nextItems.length);
      setLoadMoreFailed(false);
      setUnreadCount(nextCount);
    } catch {
      if (version !== readVersion.current) return;
      setIsUnavailable(true);
      setUnreadCount(null);
    } finally {
      if (version === readVersion.current) setIsLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
    return () => {
      readVersion.current += 1;
      lifecycle.current += 1;
      pendingWrites.current = 0;
      setIsSavingReadStatus(false);
    };
  }, [refresh]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [isOpen]);

  // A read during a save may observe pre-save state. Reconcile after every
  // overlapping save has settled (including failures), independent of read versions.
  const saveReadStatus = async (save: () => Promise<unknown>) => {
    const generation = lifecycle.current;
    pendingWrites.current += 1;
    setIsSavingReadStatus(true);
    readVersion.current += 1;
    setIsLoading(false);
    setIsLoadingMore(false);
    try {
      await save();
    } catch {
      // The paired refresh recovers the saved state without guessing a rollback.
    } finally {
      if (generation === lifecycle.current) {
        pendingWrites.current -= 1;
        if (pendingWrites.current === 0) {
          setIsSavingReadStatus(false);
          void refresh();
        }
      }
    }
  };

  if (!enabled) return null;

  const handleNotificationClick = async (notification: NotificationItem) => {
    if (!notification.read_at) {
      void saveReadStatus(() => markNotificationRead(notification.id));
      setNotifications((prev) =>
        prev.map((item) =>
          item.id === notification.id ? { ...item, read_at: new Date().toISOString() } : item
        )
      );
      setUnreadCount((prev) => prev === null ? null : Math.max(0, prev - 1));
    }

    const action = getNotificationClickAction(notification);
    setIsOpen(false);
    if (action.kind === 'allai') {
      allAI.open();
      await allAI.sendMessage(action.prompt);
    } else if (action.kind === 'route') {
      router.push(action.href);
    }
  };

  const loadMore = async () => {
    if (!enabled || isLoading || isLoadingMore || isUnavailable || isSavingReadStatus || pendingWrites.current > 0 || !hasMore) return;
    const version = readVersion.current;
    const offset = nextOffset;
    setIsLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const page = await getNotifications({ limit: NOTIFICATION_PAGE_SIZE, offset });
      if (version !== readVersion.current) return;
      if (!Array.isArray(page?.items)) {
        setLoadMoreFailed(true);
        return;
      }
      const incoming = page.items;
      setNotifications((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = incoming.filter((item) => !seen.has(item.id));
        return appended.length > 0 ? [...prev, ...appended] : prev;
      });
      const fetchedOffset = offset + incoming.length;
      setNextOffset(fetchedOffset);
      setTotalCount(
        incoming.length === 0
          ? fetchedOffset
          : typeof page.total === 'number'
            ? page.total
            : null
      );
    } catch {
      if (version !== readVersion.current) return;
      setLoadMoreFailed(true);
    } finally {
      if (version === readVersion.current) setIsLoadingMore(false);
    }
  };

  const handleMarkAllRead = async () => {
    void saveReadStatus(markAllNotificationsRead);
    setNotifications((prev) => prev.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
    setUnreadCount((prev) => prev === null ? null : 0);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          if (!isOpen) void refresh();
          setIsOpen(!isOpen);
        }}
        className="relative rounded-full p-2 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800"
        aria-label={`Notifications${unreadCount === null ? ', unread count unavailable' : unreadCount ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={isOpen}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8a6 6 0 00-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
          <path d="M13.73 21a2 2 0 01-3.46 0" />
        </svg>
        {unreadCount !== null && unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-blue-600 px-1.5 py-0.5 text-center text-[10px] font-semibold leading-none text-white">
            {visibleUnreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="absolute right-0 top-11 z-50 w-80 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-gray-900">Notifications</h2>
            <button
              type="button"
              onClick={handleMarkAllRead}
              disabled={isLoading || unreadCount === null || unreadCount === 0}
              className="text-xs font-medium text-blue-600 disabled:text-gray-300"
            >
              Mark all read
            </button>
          </div>
          {isLoading && (
            <p role="status" className="px-4 py-3 text-sm text-gray-500">Loading notifications...</p>
          )}
          {isUnavailable && (
            <div role="alert" className="px-4 py-3 text-sm text-gray-600">
              <p>Notifications unavailable. {hasSnapshot ? 'Previously loaded notifications may be out of date. ' : ''}Unread count unavailable.</p>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={isLoading}
                className="mt-2 text-xs font-medium text-blue-600 disabled:text-gray-300"
              >
                Retry
              </button>
            </div>
          )}
          {(notifications.length > 0 || (hasSnapshot && !isLoading && !isUnavailable)) && (
            <>
              <NotificationList notifications={notifications} onNotificationClick={handleNotificationClick} />
              {!isUnavailable && (hasMore || loadMoreFailed) && (
                <div className="border-t border-gray-100 px-4 py-2.5">
                  {loadMoreFailed && (
                    <p role="alert" className="mb-1.5 text-xs text-red-600">
                      Could not load more notifications.
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    {totalCount !== null && (
                      <span className="text-xs text-gray-500">
                        Showing {notifications.length} of {totalCount}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void loadMore()}
                      disabled={isLoading || isLoadingMore || isSavingReadStatus}
                      className="ml-auto text-xs font-medium text-blue-600 hover:text-blue-700 disabled:text-gray-300"
                    >
                      {isLoadingMore ? 'Loading more...' : 'Load more'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
