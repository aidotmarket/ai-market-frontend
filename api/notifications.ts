import { api, type OwnedRequest } from './client';
import { sessionCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';

export interface NotificationItem {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  metadata: Record<string, unknown>;
  link_url: string | null;
  read_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface NotificationListResponse {
  items: NotificationItem[];
  total: number;
  limit: number;
  offset: number;
  unread_only: boolean;
}

export interface NotificationUnreadCountResponse {
  unread_count: number;
}

export async function getNotifications(params?: { limit?: number; offset?: number; unread_only?: boolean }) {
  const res = await api.get<NotificationListResponse>('/notifications', { params });
  return res.data;
}

export async function getUnreadNotificationCount() {
  const res = await api.get<NotificationUnreadCountResponse>('/notifications/unread-count');
  return res.data;
}

export async function markNotificationRead(notificationId: string) {
  const res = await api.patch<NotificationItem>(`/notifications/${encodeURIComponent(notificationId)}/read`);
  return res.data;
}

export async function markAllNotificationsRead() {
  const res = await api.patch<{ updated: number }>('/notifications/read-all');
  return res.data;
}

export type CareEmailPreference = 'onboarding_activation' | 'ongoing_digests';

type CareEmailPreferences = Record<CareEmailPreference, boolean> & { transactional_enabled: true };

const carePreferencePath = '/notifications/preferences/care';

function effectiveCarePreferences(data: Partial<CareEmailPreferences> | null): CareEmailPreferences {
  if (typeof data?.onboarding_activation !== 'boolean' || typeof data.ongoing_digests !== 'boolean'
    || data.transactional_enabled !== true) {
    throw new Error('Invalid email preferences response');
  }
  const { onboarding_activation, ongoing_digests, transactional_enabled } = data;
  return { onboarding_activation, ongoing_digests, transactional_enabled };
}

export async function getCareEmailPreferences(signal: AbortSignal) {
  const { data } = await api.get<CareEmailPreferences>(carePreferencePath, { signal });
  return effectiveCarePreferences(data);
}

export async function updateCareEmailPreference(preference: CareEmailPreference, enabled: boolean, signal: AbortSignal) {
  const token = useAuthStore.getState().token;
  if (!token) throw new Error('FIRST_PARTY_SESSION_REQUIRED');

  const options = {
    signal,
    headers: { 'X-CSRF-Token': sessionCsrf(token) },
    skipAuthReplay: true,
    refreshAuthWithoutReplay: true,
  } satisfies Pick<OwnedRequest, 'signal' | 'skipAuthReplay' | 'refreshAuthWithoutReplay'> & { headers: Record<string, string> };
  // Omitting the sibling preference preserves any changes made through unsubscribe.
  const { data } = await api.put<CareEmailPreferences>(carePreferencePath, { [preference]: enabled }, options);
  return effectiveCarePreferences(data);
}
