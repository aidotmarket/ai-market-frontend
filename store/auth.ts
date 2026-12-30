'use client';

import { create } from 'zustand';
import { authSessionOwner, advanceAuthSessionOwner, assertAuthSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import type { LoginResult, TokenResponse, User } from '@/types';
import * as authApi from '@/api/auth';
import { clearConnectorContinuation, setConnectorStatus } from '@/lib/aim-data-continuation';
import { clearListingPasswordTwoFactorReturn } from '@/lib/continuity/listing-password-auth';
import { retireReplyCheckpoints } from '@/lib/inquiry-reply-checkpoint';
import { clearEnterpriseAttemptsOnLogout, retireEnterpriseAttemptsForAccount } from '@/lib/enterprise-settlement-attempts';
import { clearProblemDraftsOnLogout } from '@/lib/order-problem-draft';
import { clearSponsoredCheckouts } from '@/lib/sponsoredCheckoutStorage';

export interface PendingTwoFactor {
  preAuthToken: string;
  expiresAt: number;
  attempt?: symbol;
}

export type AuthFlowResult = { requiresTwoFactor: boolean };
export type TwoFactorVerifyResult = { ok: true } | { ok: false; reason: 'invalid_code' | 'expired' | 'missing_challenge' };

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  hydrated: boolean;
  pendingTwoFactor: PendingTwoFactor | null;
  rotateSession: (tokenRes: TokenResponse) => Promise<void>;
  completeSession: (tokenRes: TokenResponse) => Promise<void>;
  login: (email: string, password: string, attempt?: symbol) => Promise<AuthFlowResult>;
  register: (email: string, password: string, firstName?: string, lastName?: string, role?: "buyer" | "seller" | "model_provider" | "admin", companyName?: string) => Promise<User | undefined>;
  oauthLogin: (provider: string, code: string, state: string, nonce: string) => Promise<AuthFlowResult>;
  magicLinkVerify: (token: string) => Promise<AuthFlowResult>;
  verifyTwoFactor: (code: string) => Promise<TwoFactorVerifyResult>;
  clearPendingTwoFactor: () => void;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<void>;
  hydrate: () => Promise<void>;
}

function isEmailVerificationRequiredError(error: unknown): boolean {
  const response = typeof error === 'object' && error !== null && 'response' in error
    ? (error as { response?: { status?: number; data?: unknown } }).response
    : undefined;

  if (response?.status !== 403) {
    return false;
  }

  const data = response.data;
  if (data && typeof data === 'object') {
    const detail = (data as { detail?: unknown; email_verification_required?: unknown }).detail;

    return (data as { email_verification_required?: unknown }).email_verification_required === true
      || detail === 'email_verification_required'
      || (detail !== null
        && typeof detail === 'object'
        && (detail as { email_verification_required?: unknown }).email_verification_required === true);
  }

  return false;
}

// Credential rotation keeps the same action owner; logout and account changes do not.
export const authSessionIdentity = (state: Pick<AuthState, 'user' | 'token'>): string | null =>
  state.token ? state.user?.id ?? null : null;

// A confirmed account keeps its own tab-scoped enterprise attempts (including
// through expiry and re-authentication) and retires every other account's.
// Inert while the enterprise build switch is off.
function confirmAccount(user: User): User {
  retireEnterpriseAttemptsForAccount(user?.id);
  clearSponsoredCheckouts(user?.id);
  return user;
}

export const useAuthStore = create<AuthState>((set, get) => {
  // An admitted login takes precedence over background session restoration.
  // Keep its owner so an older completion cannot release a replacement login.
  let pendingLogin: { owner: number } | null = null;
  const hasPendingLogin = () => pendingLogin !== null && isAuthSessionOwner(pendingLogin.owner);

  async function completeOwnedSession(tokenRes: TokenResponse, owner: number, attempt?: symbol) {
    assertAuthSessionOwner(owner);
    const session = advanceAuthSessionOwner(true, attempt);
    if (pendingLogin?.owner === owner) pendingLogin.owner = session;
    set({ token: tokenRes.access_token, user: null, isAuthenticated: true,
      pendingTwoFactor: null, isLoading: false, hydrated: true });
    const user = await authApi.getMe();
    assertAuthSessionOwner(session);
    set({ user: confirmAccount(user) });
  }

  async function acceptLogin(res: LoginResult, owner: number, attempt?: symbol): Promise<AuthFlowResult> {
    assertAuthSessionOwner(owner);
    if (authApi.isTwoFactorChallenge(res)) {
      advanceAuthSessionOwner(true, attempt);
      set({
        isLoading: false, hydrated: true,
        pendingTwoFactor: {
          preAuthToken: res.pre_auth_token,
          expiresAt: Date.now() + res.expires_in * 1000,
          ...(attempt && { attempt }),
        },
        token: null, user: null, isAuthenticated: false,
      });
      return { requiresTwoFactor: true };
    }
    await completeOwnedSession(res, owner, attempt);
    return { requiresTwoFactor: false };
  }

  async function runLogin(request: () => Promise<LoginResult>, attempt?: symbol, broadcastStart = true): Promise<AuthFlowResult> {
    const owner = advanceAuthSessionOwner(broadcastStart, attempt);
    pendingLogin = { owner };
    set({ pendingTwoFactor: null, isLoading: false, hydrated: true });
    const admitted = pendingLogin;
    try {
      return await acceptLogin(await request(), owner, attempt);
    } finally {
      if (pendingLogin === admitted) pendingLogin = null;
    }
  }

  return {
    user: null,
    token: null,
    isAuthenticated: false,
    isLoading: false,
    hydrated: false,
    pendingTwoFactor: null,

    rotateSession: async (tokenRes) => {
      const owner = authSessionOwner();
      // Keep the initiating session and install its new generation before /me.
      set({ token: tokenRes.access_token });
      const user = await authApi.getMe();
      assertAuthSessionOwner(owner);
      set({ user: confirmAccount(user) });
    },

    completeSession: async (tokenRes) => {
      await completeOwnedSession(tokenRes, authSessionOwner());
    },

    login: async (email, password, attempt) => {
      const { token, user, isAuthenticated } = get();
      // Fence older local requests without announcing an anonymous password
      // attempt before the server has accepted it.
      return runLogin(() => authApi.login({ email, password }), attempt, Boolean(token || user || isAuthenticated));
    },

    register: async (email, password, firstName, lastName, role = "buyer" as "buyer" | "seller" | "model_provider" | "admin", companyName) => {
      try {
        return await authApi.register({
          email,
          password,
          first_name: firstName,
          last_name: lastName,
          role,
          company_name: companyName,
        });
      } catch (error) {
        if (isEmailVerificationRequiredError(error)) {
          return;
        }

        throw error;
      }
    },

    oauthLogin: async (provider, code, state, nonce) => {
      return runLogin(() => authApi.oauthCallback(provider, code, state, nonce));
    },

    magicLinkVerify: async (token) => {
      return runLogin(() => authApi.magicLinkVerify(token));
    },

    verifyTwoFactor: async (code) => {
      const pending = get().pendingTwoFactor;
      if (!pending) {
        return { ok: false, reason: 'missing_challenge' };
      }

      const owner = advanceAuthSessionOwner(true, pending.attempt);
      let tokenRes: TokenResponse;
      try {
        tokenRes = await authApi.verify2FALogin(pending.preAuthToken, code);
      } catch (error) {
        assertAuthSessionOwner(owner);
        const status = typeof error === 'object' && error !== null && 'response' in error
          ? (error as { response?: { status?: number } }).response?.status
          : undefined;

        if (status === 400) {
          return { ok: false, reason: 'invalid_code' };
        }

        if (status === 401) {
          get().clearPendingTwoFactor();
          return { ok: false, reason: 'expired' };
        }

        throw error;
      }
      await completeOwnedSession(tokenRes, owner, pending.attempt);
      return { ok: true };
    },

    clearPendingTwoFactor: () => {
      clearListingPasswordTwoFactorReturn();
      if (get().pendingTwoFactor) {
        advanceAuthSessionOwner();
        set({ pendingTwoFactor: null });
      }
    },

    logout: async () => {
      const owner = advanceAuthSessionOwner();
      const clear = () => {
        clearConnectorContinuation();
        setConnectorStatus(false);
        clearEnterpriseAttemptsOnLogout();
        clearProblemDraftsOnLogout();
        clearSponsoredCheckouts();
        set({ user: null, token: null, isAuthenticated: false, pendingTwoFactor: null,
          isLoading: false, hydrated: true });
      };
      try {
        // Dispatch with the existing bearer for best-effort server revocation,
        // then clear locally without waiting for the response.
        const request = authApi.logout();
        clear();
        await request;
      } finally {
        if (isAuthSessionOwner(owner)) clear();
      }
    },

    refreshAuth: async () => {
      const owner = authSessionOwner();
      if (hasPendingLogin() || get().pendingTwoFactor) return;
      const previousToken = get().token;
      const { refreshAccessToken } = await import('@/api/client');
      assertAuthSessionOwner(owner);
      await refreshAccessToken(previousToken);
      assertAuthSessionOwner(owner);

      try {
        const user = await authApi.getMe();
        assertAuthSessionOwner(owner);
        set({ user: confirmAccount(user), isAuthenticated: true, pendingTwoFactor: null });
      } catch {
        // Keep the current authenticated state if reloading the user fails transiently.
      }
    },

    hydrate: async () => {
      const owner = authSessionOwner();
      // Restoration must not compete with an admitted login or 2FA challenge.
      if (hasPendingLogin() || get().pendingTwoFactor) return;
      set({ isLoading: true, pendingTwoFactor: null });

      try {
        const previousToken = get().token;
        const { refreshAccessToken } = await import('@/api/client');
        assertAuthSessionOwner(owner);
        await refreshAccessToken(previousToken);
        assertAuthSessionOwner(owner);
        const user = await authApi.getMe();
        assertAuthSessionOwner(owner);
        set({ user: confirmAccount(user), isAuthenticated: true, isLoading: false, hydrated: true, pendingTwoFactor: null });
      } catch {
        // refreshAccessToken owns terminal 401/403 clearing. Hydration must not
        // erase an existing session for a transient 429, network error, or 5xx.
        if (isAuthSessionOwner(owner)) set({ isLoading: false, hydrated: true });
      }
    },
  };
});

// Retire tab checkpoints even when the inquiry route has not loaded.
useAuthStore.subscribe((state, previous) => {
  retireReplyCheckpoints(authSessionIdentity(previous), authSessionIdentity(state));
});
