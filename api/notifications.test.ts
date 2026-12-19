import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionCsrf } from '@/lib/session-csrf';

const { apiGet, apiPut, getAuth } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  getAuth: vi.fn(),
}));

vi.mock('./client', () => ({
  api: { get: apiGet, put: apiPut },
}));

vi.mock('@/store/auth', () => ({ useAuthStore: { getState: getAuth } }));

const { getNotifications, getUnreadNotificationCount, getCareEmailPreferences, updateCareEmailPreference } = await import('./notifications');
const path = '/notifications/preferences/care';
const effective = { onboarding_activation: false, ongoing_digests: true, transactional_enabled: true };

describe('notifications API', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPut.mockReset();
    getAuth.mockReturnValue({ token: 'fixture' });
  });

  it('requests the notification list with its filters', async () => {
    apiGet.mockResolvedValue({
      data: { items: [], total: 0, limit: 20, offset: 0, unread_only: false },
    });

    await getNotifications({ limit: 20, unread_only: true });

    expect(apiGet).toHaveBeenCalledWith('/notifications', {
      params: { limit: 20, unread_only: true },
    });
  });

  it('requests the unread notification count', async () => {
    apiGet.mockResolvedValue({ data: { unread_count: 0 } });

    await getUnreadNotificationCount();

    expect(apiGet).toHaveBeenCalledWith('/notifications/unread-count');
  });

  it('reads the care preferences with cancellation and returns the effective values', async () => {
    const { signal } = new AbortController();
    apiGet.mockResolvedValue({ data: effective });

    expect(await getCareEmailPreferences(signal)).toEqual(effective);
    expect(apiGet).toHaveBeenCalledWith(path, { signal });
  });

  it.each(['onboarding_activation', 'ongoing_digests'] as const)('sends only %s with session CSRF and leaves retry to the user', async preference => {
    const { signal } = new AbortController();
    apiPut.mockResolvedValue({ data: effective });

    expect(await updateCareEmailPreference(preference, false, signal)).toEqual(effective);
    expect(apiPut).toHaveBeenCalledExactlyOnceWith(path, { [preference]: false }, {
      signal,
      headers: { 'X-CSRF-Token': sessionCsrf('fixture') },
      skipAuthReplay: true,
      refreshAuthWithoutReplay: true,
    });
  });

  it('does not send a write after losing the session', async () => {
    getAuth.mockReturnValue({ token: null });
    await expect(updateCareEmailPreference('onboarding_activation', true, new AbortController().signal))
      .rejects.toThrow('FIRST_PARTY_SESSION_REQUIRED');
    expect(apiPut).not.toHaveBeenCalled();
  });

  it.each([null, {}, { ...effective, ongoing_digests: 'false' }, { ...effective, transactional_enabled: false }])(
    'rejects an invalid consent response from either method (%j)', async data => {
      const { signal } = new AbortController();
      apiGet.mockResolvedValue({ data });
      apiPut.mockResolvedValue({ data });

      await expect(getCareEmailPreferences(signal)).rejects.toThrow('Invalid email preferences response');
      await expect(updateCareEmailPreference('onboarding_activation', true, signal)).rejects.toThrow('Invalid email preferences response');
    },
  );
});
