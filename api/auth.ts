'use client';

import { api, type OwnedRequest } from './client';
import { postSessionMutation } from './session-mutation';
import {
  clearListingPasswordTwoFactorReturn,
  isListingContinuityPrecommitRefusal,
  resolveListingPasswordAuthHeaders,
  retireListingPasswordRegistrationAttempt,
  stageListingPasswordTwoFactorReturn,
} from '@/lib/continuity/listing-password-auth';
import { useAuthStore } from '@/store/auth';
import type {
  LoginResult,
  PreAuthRequiredResponse,
  ReauthResponse,
  TokenResponse,
  User,
  LoginRequest,
  RegisterRequest,
  TOTPSetupResponse,
  TOTPVerifySetupResponse,
} from '@/types';
import { AxiosError, type AxiosRequestConfig } from 'axios';

export const SSO_MANAGED_2FA_MESSAGE = "Two-factor authentication for your account is managed by your organization's single sign-on.";

export function isSsoManaged2FAError(error: unknown): boolean {
  return error instanceof AxiosError && error.response?.status === 409 &&
    error.response.data?.detail === 'two_factor_managed_by_sso';
}

export function isTwoFactorChallenge(r: LoginResult): r is PreAuthRequiredResponse {
  return (r as PreAuthRequiredResponse).requires_2fa === true;
}

function isAnonymousAuthState(): boolean {
  const { isAuthenticated, token } = useAuthStore.getState();
  return !isAuthenticated && !token;
}

export async function login(data: LoginRequest): Promise<LoginResult> {
  const headers = resolveListingPasswordAuthHeaders('login', { anonymous: isAnonymousAuthState() });
  clearListingPasswordTwoFactorReturn();
  if (!headers) {
    const res = await api.post<LoginResult>('/auth/login', data);
    return res.data;
  }
  const res = await api.post<LoginResult>('/auth/login', data, { headers });
  if (isTwoFactorChallenge(res.data)) {
    stageListingPasswordTwoFactorReturn(res.data.pre_auth_token, headers);
  }
  return res.data;
}

export async function register(data: RegisterRequest): Promise<User> {
  const payload = { ...data, role: data.role ?? 'buyer' };
  const headers = resolveListingPasswordAuthHeaders('register', { anonymous: isAnonymousAuthState() });
  clearListingPasswordTwoFactorReturn();
  if (!headers) {
    const res = await api.post<User>('/auth/register', payload);
    return res.data;
  }
  // The correlated sequence is at most two submissions: the correlated request and, only after a
  // definite pre-commit refusal, one fresh uncorrelated fallback. Neither may be refreshed and
  // resubmitted by the shared 401 interceptor.
  const noReplay: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay'> = { skipAuthReplay: true };
  try {
    const res = await api.post<User>('/auth/register', payload, { headers, ...noReplay });
    return res.data;
  } catch (error) {
    // Only a definite pre-commit continuity refusal (no account created) is retried, exactly once,
    // as a fresh uncorrelated registration after retiring the stale attempt.
    if (!isListingContinuityPrecommitRefusal(error)) throw error;
    retireListingPasswordRegistrationAttempt(headers);
  }
  const res = await api.post<User>('/auth/register', payload, { ...noReplay });
  return res.data;
}

export async function getMe(): Promise<User> {
  const res = await api.get<User>('/auth/me');
  return res.data;
}

export async function logout(): Promise<void> {
  clearListingPasswordTwoFactorReturn();
  await api.post('/auth/logout');
}

export async function updateProfile(data: {
  first_name?: string;
  last_name?: string;
  company_name?: string;
  conversation_locale?: string | null;
}): Promise<User> {
  const res = await api.patch<User>('/auth/me', data);
  return res.data;
}

export async function forgotPassword(email: string): Promise<{ message: string }> {
  const res = await api.post<{ message: string }>('/auth/forgot-password', { email });
  return res.data;
}

export async function requestMagicLink(email: string, purpose: 'login' | 'register' = 'login'): Promise<{ message: string }> {
  const res = await api.post<{ message: string }>('/auth/magic-link/request', { email, purpose });
  return res.data;
}

export async function resetPassword(token: string, new_password: string): Promise<{ message: string }> {
  const res = await api.post<{ message: string }>('/auth/reset-password', { token, new_password });
  return res.data;
}

export async function oauthAuthorize(provider: string): Promise<{ authorization_url: string; nonce: string }> {
  const res = await api.get<{ authorization_url: string; nonce: string }>(`/auth/oauth/${provider}/authorize`);
  return res.data;
}

export async function oauthCallback(provider: string, code: string, state: string, nonce: string): Promise<LoginResult> {
  clearListingPasswordTwoFactorReturn();
  const res = await api.post<LoginResult>(`/auth/oauth/${provider}/callback`, { code, state, nonce });
  return res.data;
}

export async function magicLinkVerify(token: string): Promise<LoginResult> {
  clearListingPasswordTwoFactorReturn();
  const res = await api.post<LoginResult>('/auth/magic-link/verify', { token });
  return res.data;
}

export async function verifyReauthMagicLink(token: string): Promise<ReauthResponse> {
  clearListingPasswordTwoFactorReturn();
  const res = await api.post<ReauthResponse>('/auth/magic-link/verify', { token });
  return res.data;
}

export async function verify2FALogin(pre_auth_token: string, code: string): Promise<TokenResponse> {
  const payload = { pre_auth_token, code };
  const headers = resolveListingPasswordAuthHeaders('2fa/verify', {
    preAuthToken: pre_auth_token,
    anonymous: isAnonymousAuthState(),
  });
  if (!headers) {
    const res = await api.post<TokenResponse>('/auth/2fa/verify', payload);
    return res.data;
  }
  try {
    const res = await api.post<TokenResponse>('/auth/2fa/verify', payload, { headers });
    clearListingPasswordTwoFactorReturn(pre_auth_token);
    return res.data;
  } catch (error) {
    const status = error instanceof AxiosError ? error.response?.status
      : (typeof error === 'object' && error !== null && 'response' in error
        ? (error as { response?: { status?: number } }).response?.status
        : undefined);
    if (status !== 400) {
      clearListingPasswordTwoFactorReturn(pre_auth_token);
    }
    throw error;
  }
}

export const setup2FA = () => postSessionMutation<TOTPSetupResponse>('/auth/2fa/setup', {});

export const verify2FASetup = (code: string) =>
  postSessionMutation<TOTPVerifySetupResponse>('/auth/2fa/verify-setup', { code });

export const disable2FA = () => postSessionMutation<TokenResponse & { message: string }>('/auth/2fa/disable', {});

export const regenerateBackupCodes = () =>
  postSessionMutation<{ backup_codes: string[] }>('/auth/2fa/regenerate-backup-codes', {});

export async function verifyEmail(token: string): Promise<{ message: string }> {
  clearListingPasswordTwoFactorReturn();
  const res = await api.post<{ message: string }>(`/auth/verify-email?token=${encodeURIComponent(token)}`);
  return res.data;
}

export async function resendVerification(email: string): Promise<{ message: string }> {
  const res = await api.post<{ message: string }>('/auth/resend-verification', { email, purpose: 'login' });
  return res.data;
}
