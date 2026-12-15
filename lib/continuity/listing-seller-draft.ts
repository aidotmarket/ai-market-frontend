'use client';

import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import type { User } from '@/types';

export type ListingDraftScope = {
  listingId: string;
  destination: string;
  flowId?: string;
  visitId?: string;
  generation?: string;
};

type Draft = ListingDraftScope & {
  expiresAt: number;
  question: string;
  independentQuestion?: string;
  entry: 'login' | 'register';
  registrationAttempt?: symbol;
  registeredAccount?: string;
  loginAttempt?: symbol;
  binding?: { account: string; owner: number };
};

const DRAFT_LIFETIME_MS = 60 * 60 * 1000;

let draft: Draft | undefined;
let expire: ReturnType<typeof setTimeout> | undefined;
let unsubscribe: (() => void) | undefined;

function observeHistory() {
  observeListingSellerDraftRoute(window.location.pathname, window.location.search);
}

function clear() {
  draft = undefined;
  clearTimeout(expire);
  unsubscribe?.();
  unsubscribe = undefined;
  window.removeEventListener('pagehide', clear);
  window.removeEventListener('popstate', observeHistory);
}

export function stageListingSellerDraft(
  scope: ListingDraftScope, question: string, entry: Draft['entry'], independentQuestion?: string,
) {
  if (useAuthStore.getState().isAuthenticated || !question.trim()) return;
  clear();
  draft = { ...scope, expiresAt: Date.now() + DRAFT_LIFETIME_MS, question, independentQuestion, entry };
  expire = setTimeout(clear, DRAFT_LIFETIME_MS);
  window.addEventListener('pagehide', clear);
  window.addEventListener('popstate', observeHistory);
  const stopStore = useAuthStore.subscribe((state, previous) => {
    const prior = previous && authSessionIdentity(previous);
    if ((prior && prior !== authSessionIdentity(state)) || (state.isAuthenticated && !draft?.loginAttempt)) clear();
  });
  const stopOwner = subscribeAuthSessionOwner((change, attempt) => {
    if (change === 'restore' || draft?.binding || !attempt || attempt !== draft?.loginAttempt) clear();
  });
  unsubscribe = () => { stopStore(); stopOwner(); };
}

function currentDraft() {
  if (draft && Date.now() >= draft.expiresAt) clear();
  return draft;
}

function draftForAuth(destination: string | null) {
  const active = currentDraft();
  return active && active.destination === destination && !active.binding && !useAuthStore.getState().isAuthenticated
    ? active : undefined;
}

export function beginListingSellerRegistration(destination: string) {
  const active = draftForAuth(destination);
  if (!active || active.registeredAccount || active.registrationAttempt || active.loginAttempt) return;
  active.entry = 'register';
  return active.registrationAttempt = Symbol();
}

export function noteListingSellerRegistration(attempt: symbol | undefined, user: User | undefined) {
  const active = currentDraft();
  if (!attempt || active?.registrationAttempt !== attempt) return false;
  if (typeof user?.id !== 'string' || !user.id.trim()) {
    clear();
    return true;
  }
  active.registrationAttempt = undefined;
  active.registeredAccount = user.id;
  return false;
}

export function failListingSellerRegistration(attempt: symbol | undefined, definitiveRejection: boolean) {
  const active = currentDraft();
  if (!attempt || active?.registrationAttempt !== attempt) return false;
  if (definitiveRejection) active.registrationAttempt = undefined;
  else clear();
  return !definitiveRejection;
}

export function switchListingSellerToLogin(destination: string) {
  const active = draftForAuth(destination);
  if (active?.registrationAttempt) return false;
  if (active && !active.registeredAccount) active.entry = 'login';
  return true;
}

export function beginListingSellerLogin(destination: string | null) {
  const active = draftForAuth(destination);
  if (!active || active.registrationAttempt || active.loginAttempt
    || (active.entry === 'register' && !active.registeredAccount)) return;
  return active.loginAttempt = Symbol();
}

export function isListingSellerLoginInProgress(attempt: symbol | undefined) {
  const active = currentDraft();
  return Boolean(attempt && active?.loginAttempt === attempt && !active.binding);
}

export function cancelListingSellerLogin(attempt: symbol | undefined, retry = false) {
  const active = currentDraft();
  if (!attempt || active?.loginAttempt !== attempt) return;
  if (retry && !useAuthStore.getState().isAuthenticated) active.loginAttempt = undefined;
  else clear();
}

export function completeListingSellerAuth(attempt: symbol | undefined) {
  const active = currentDraft();
  if (!attempt || active?.loginAttempt !== attempt || active.binding) return;
  const state = useAuthStore.getState();
  const account = authSessionIdentity(state);
  if (typeof account !== 'string' || !account.trim() || !state.isAuthenticated) return clear();
  if (active.entry === 'register') {
    // GET /auth/me publishes this only for a verified email with a persisted timestamp.
    const verifiedAt = state.user?.email_verified_at;
    if (active.registeredAccount !== account
      || typeof verifiedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(verifiedAt)
      || !Number.isFinite(Date.parse(verifiedAt))) return clear();
  }
  active.binding = { account, owner: authSessionOwner() };
}

export function takeListingSellerDraft(scope: ListingDraftScope) {
  const active = currentDraft();
  if (!active) return;
  const { listingId, destination, flowId, visitId, generation, question, independentQuestion, binding } = active;
  clear();
  if (listingId !== scope.listingId || destination !== scope.destination || flowId !== scope.flowId
    || visitId !== scope.visitId || generation !== scope.generation) return;
  const state = useAuthStore.getState();
  if (binding
    ? state.isAuthenticated && authSessionIdentity(state) === binding.account && authSessionOwner() === binding.owner
    : !state.isAuthenticated && !active.registrationAttempt && !active.registeredAccount && !active.loginAttempt) {
    return { question, independentQuestion };
  }
}

// The auth screens share the marketplace layout across client navigation.
export function observeListingSellerDraftRoute(pathname: string, search: string) {
  const active = currentDraft();
  if (!active) return;
  if (pathname === active.destination && (active.binding
    || (!active.registrationAttempt && !active.registeredAccount && !active.loginAttempt))) return;
  const sameDestination = new URLSearchParams(search).get('redirect') === active.destination;
  if (sameDestination && pathname === '/register' && !active.loginAttempt) return;
  if (sameDestination && pathname === '/login' && !active.registrationAttempt
    && (active.entry === 'login' || active.registeredAccount)) return;
  clear();
}
