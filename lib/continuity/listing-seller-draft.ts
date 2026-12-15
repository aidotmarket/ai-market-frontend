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
  id: symbol;
  expiresAt: number;
  question: string;
  independentQuestion?: string;
  entry: 'login' | 'register';
  registeredAccount?: string;
  binding?: { account: string; owner: number };
};

const DRAFT_LIFETIME_MS = 60 * 60 * 1000;

let draft: Draft | undefined;
let expire: ReturnType<typeof setTimeout> | undefined;
let unsubscribe: (() => void) | undefined;

function clear() {
  draft = undefined;
  clearTimeout(expire);
  unsubscribe?.();
  unsubscribe = undefined;
  window.removeEventListener('pagehide', clear);
}

export function stageListingSellerDraft(
  scope: ListingDraftScope, question: string, entry: Draft['entry'], independentQuestion?: string,
) {
  if (useAuthStore.getState().isAuthenticated || !question.trim()) return;
  clear();
  draft = { ...scope, id: Symbol(), expiresAt: Date.now() + DRAFT_LIFETIME_MS, question, independentQuestion, entry };
  expire = setTimeout(clear, DRAFT_LIFETIME_MS);
  window.addEventListener('pagehide', clear);
  const stopStore = useAuthStore.subscribe((state, previous) => {
    const prior = previous && authSessionIdentity(previous);
    if (prior && prior !== authSessionIdentity(state)) clear();
  });
  const stopOwner = subscribeAuthSessionOwner(change => {
    if (draft?.binding || change === 'restore') clear();
  });
  unsubscribe = () => { stopStore(); stopOwner(); };
}

function currentDraft() {
  if (draft && Date.now() >= draft.expiresAt) clear();
  return draft;
}

export function listingSellerAuthAttempt(destination: string | null) {
  const active = currentDraft();
  return active && active.destination === destination && !active.binding ? active.id : undefined;
}

export function noteListingSellerRegistration(attempt: symbol | undefined, user: User | undefined) {
  const active = currentDraft();
  if (active && active.id === attempt && user?.id) {
    active.entry = 'register';
    active.registeredAccount = user.id;
  }
}

export function completeListingSellerAuth(attempt: symbol | undefined) {
  const active = currentDraft();
  if (!active || active.id !== attempt || active.binding) return;
  const state = useAuthStore.getState();
  const account = authSessionIdentity(state);
  if (!account || !state.isAuthenticated) return;
  if (active.entry === 'register' && (active.registeredAccount !== account || !state.user?.email_verified_at)) {
    clear();
    return;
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
    : !state.isAuthenticated) return { question, independentQuestion };
}

// The auth screens share the marketplace layout across client navigation.
export function observeListingSellerDraftRoute(pathname: string, search: string) {
  if (!draft || pathname === draft.destination) return;
  if ((pathname === '/login' || pathname === '/register')
    && new URLSearchParams(search).get('redirect') === draft.destination) return;
  clear();
}
