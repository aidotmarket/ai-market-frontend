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

vi.mock('@/store/auth', async original => ({
  ...await original<typeof import('@/store/auth')>(),
  useAuthStore: { getState: getAuth },
}));

const { getNotifications, getUnreadNotificationCount, getCareEmailPreferences, updateCareEmailPreference } = await import('./notifications');
const path = '/notifications/preferences/care';
const effective = { onboarding_activation: false, ongoing_digests: true, transactional_enabled: true };
const scope = { actor: 'fixture-account', isCurrent: () => true };
const token = `e30.${btoa(JSON.stringify({ sub: scope.actor }))}.fixture`;

describe('notifications API', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPut.mockReset();
    getAuth.mockReturnValue({ token, user: { id: scope.actor } });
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

    expect(await getCareEmailPreferences(scope, signal)).toEqual(effective);
    expect(apiGet).toHaveBeenCalledWith(path, expect.objectContaining({
      signal,
      adapter: expect.any(Function),
      fetchOptions: expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
    }));
  });

  it.each(['onboarding_activation', 'ongoing_digests'] as const)('sends only %s with session CSRF and leaves retry to the user', async preference => {
    const { signal } = new AbortController();
    apiPut.mockResolvedValue({ data: effective });

    expect(await updateCareEmailPreference(preference, false, scope, signal)).toEqual(effective);
    expect(apiPut).toHaveBeenCalledExactlyOnceWith(path, { [preference]: false }, expect.objectContaining({
      signal,
      adapter: expect.any(Function),
      headers: { 'X-CSRF-Token': sessionCsrf(token) },
      skipAuthReplay: true,
      refreshAuthWithoutReplay: true,
    }));
  });

  it.each([null, 'unreadable', 'e30.e30.fixture', `e30.${btoa('{"sub":42}')}.fixture`,
    `e30.${btoa('{"sub":"different-account"}')}.fixture`])('refuses care reads and writes with an unconfirmed subject (%j)', async credential => {
    getAuth.mockReturnValue({ token: credential, user: { id: scope.actor } });
    const { signal } = new AbortController();
    await expect(getCareEmailPreferences(scope, signal)).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(updateCareEmailPreference('onboarding_activation', true, scope, signal))
      .rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it.each([null, {}, { ...effective, ongoing_digests: 'false' }, { ...effective, transactional_enabled: false }])(
    'rejects an invalid consent response from either method (%j)', async data => {
      const { signal } = new AbortController();
      apiGet.mockResolvedValue({ data });
      apiPut.mockResolvedValue({ data });

      await expect(getCareEmailPreferences(scope, signal)).rejects.toThrow('Invalid email preferences response');
      await expect(updateCareEmailPreference('onboarding_activation', true, scope, signal)).rejects.toThrow('Invalid email preferences response');
    },
  );
});
