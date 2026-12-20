'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import {
  accessTokenSessionClaims, authSessionEstablishmentVersion, authSessionOwner, installAuthSessionOwnerSignals,
  isAuthSessionAccountEstablished, isAuthSessionOwner, subscribeAuthSessionEstablishment, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { getListingOwnership } from '@/api/listings';
import { getMyOrders } from '@/api/orders';
import { isExistingPurchaseStatus } from '@/lib/order-status';
import { formatPrice } from '@/lib/format';
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_LISTING_ID, enterpriseSettlementRequestsEnabled,
} from '@/lib/enterprise-settlement';
import { listingLoginContinuationHref } from '@/lib/request-auth-return';
import { holdListingLoginReturn } from '@/lib/listing-login-return';
import {
  armEnterpriseRetry, disarmEnterpriseRetry, readEnterpriseAttempt, retireEnterpriseAttempts, sameEnterpriseAttempt,
  settleEnterpriseAttempt, writeNewEnterpriseAttempt, type StoredEnterpriseAttempt,
} from '@/lib/enterprise-settlement-attempts';
import {
  getEnterpriseSettlementReview, submitEnterpriseSettlementRequest,
  type EnterpriseSettlementAttempt, type EnterpriseSettlementFailure, type EnterpriseSettlementRail,
  type EnterpriseSettlementResult, type EnterpriseSettlementReview,
} from '@/lib/api';

export const ENTERPRISE_REQUEST_LABEL = 'Request Enterprise Wire / Escrow.com';
export const ENTERPRISE_PREFERENCE_COPY = 'Ask ai.market to review this payment preference. Submitting records your interest. ai.market will handle any follow-up through its mediated process.';
const RAIL_LABELS: Record<EnterpriseSettlementRail, string> = { corporate_wire: 'Corporate wire', escrow_com: 'Escrow.com' };

const REFUSED = 'This account can’t send an Enterprise Wire / Escrow.com request right now.';
const INELIGIBLE = 'This listing isn’t available for an Enterprise Wire / Escrow.com request right now.';
const LOAD_ERROR = 'We couldn’t load the current details. Please try again.';
const SESSION_ERROR = 'We couldn’t confirm your session for this request. Please try again.';
const HELD = 'This tab can’t confirm this request, so it can’t be retried from here and nothing new can be sent.';
const CONFLICT = 'This request doesn’t match what we already have for it, so nothing new was sent.';
const UNCERTAIN = 'We can’t confirm whether this tab holds an earlier request for this listing, so nothing new can be sent from here.';
const UNREADABLE = 'This browser tab can’t read its saved requests right now, so nothing new can be sent from here.';
const STORAGE_ERROR = 'This browser tab can’t keep a record of your request, so nothing was sent. Allow site storage for this tab and try again.';
const RETAINED_RECEIPT = 'This tab couldn’t clear its saved copy of this request. If it appears again, support can confirm it was received.';
const RETAINED_STALE = 'This tab couldn’t clear the earlier attempt, so a new request can’t be started here.';
const CHANGED = 'This listing changed since you reviewed it. Nothing was recorded.';
const INVALID = 'We couldn’t submit this request. Nothing was recorded.';

type PendingReason = 'restored' | 'ambiguous' | 'throttled' | 'unavailable' | 'closed' | 'session' | 'session-failed' | 'recovered' | 'refused';

const PENDING_COPY: Record<PendingReason, string> = {
  restored: 'Your earlier request on this listing hasn’t been confirmed yet. Retrying sends the same request and won’t create a duplicate.',
  ambiguous: 'We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.',
  throttled: 'Too many attempts right now. Wait a moment, then retry the same request.',
  unavailable: 'Requests are temporarily unavailable. Your request is kept in this tab so you can retry the same request.',
  closed: 'Requests aren’t available right now. If you already submitted, support can check whether it was received.',
  session: 'We need to confirm your session before checking this request. Your request is kept in this tab.',
  'session-failed': 'We couldn’t confirm your session. Your request is kept in this tab; try again in a moment.',
  recovered: 'Your session is confirmed. Retry the same request to check it; it won’t create a duplicate.',
  refused: `${REFUSED} Your request is kept in this tab.`,
};

/** Kept-attempt outcomes; an unknown failure is ambiguous and keeps the same key. */
function pendingReason(failure: EnterpriseSettlementFailure): PendingReason {
  if (failure === 'not_found') return 'closed';
  if (failure === 'throttled' || failure === 'unavailable' || failure === 'session' || failure === 'refused') return failure;
  return 'ambiguous';
}

// `/orders/mine` pages by offset (backend maximum 100) with no total; a short
// page ends the list. Beyond the bound the evidence is incomplete.
const ORDER_PAGE = 100;
const ORDER_PAGES = 20;

/**
 * True only when every page of the buyer's orders was read and well formed and
 * none for this listing is outside `cancelled`/`refunded` (the server predicate,
 * a superset of the order-status navigation exclusions). Malformed, oversized or
 * incomplete evidence throws and hides the entry.
 */
async function noBlockingOrder(listingId: string, active: () => boolean): Promise<boolean> {
  for (let page = 0; page < ORDER_PAGES; page += 1) {
    const orders: unknown = await getMyOrders({ limit: ORDER_PAGE, offset: page * ORDER_PAGE });
    if (!active()) throw new Error('stale');
    if (!Array.isArray(orders) || orders.length > ORDER_PAGE) throw new Error('Malformed orders');
    for (const order of orders as unknown[]) {
      const row = order && typeof order === 'object' && !Array.isArray(order) ? order as Record<string, unknown> : null;
      const orderListing = row?.listing_id;
      const status = row?.status;
      if (typeof orderListing !== 'string' || !ENTERPRISE_LISTING_ID.test(orderListing.toLowerCase())
          || typeof status !== 'string' || !status) throw new Error('Malformed order');
      if (orderListing.toLowerCase() === listingId
          && (isExistingPurchaseStatus(status) || !['cancelled', 'refunded'].includes(status))) return false;
    }
    if (orders.length < ORDER_PAGE) return true;
  }
  throw new Error('Order history exceeds the lookup bound');
}

function newIdempotencyKey(): string | null {
  try {
    const key = globalThis.crypto?.randomUUID?.();
    return key && ENTERPRISE_IDEMPOTENCY_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

interface Props {
  listingId: string;
  slug: string;
}

/**
 * Attempts are cleared by the auth lifecycle (`store/auth.ts`): explicit logout
 * in this or another participating tab clears all of them and a newly signed-in
 * account drops every other account's, also after this page has unmounted. A
 * same-account session (including after expiry) keeps its own.
 */
export default function EnterpriseSettlementRequest({ listingId, slug }: Props) {
  const { user, token, isAuthenticated, hydrated, isLoading } = useAuthStore();
  // Every page-session owner change (sign-in, logout, BFCache restore, cross-tab
  // signal) retires the control: outstanding work is abandoned and late results
  // are ignored. A signed-in viewer's account must be established at the session
  // level (`lib/auth-session-owner.ts`) for this owner generation before any
  // stored attempt, private lookup or token is used. That state outlives this
  // component, so a remount never trusts an unresolved owner change.
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  useSyncExternalStore(subscribeAuthSessionEstablishment, authSessionEstablishmentVersion, () => 0);
  useEffect(() => (enterpriseSettlementRequestsEnabled() ? installAuthSessionOwnerSignals() : undefined), []);
  if (!enterpriseSettlementRequestsEnabled()) return null;
  const identity = isAuthenticated && token ? user?.id : null;
  const id = listingId.toLowerCase();
  if (!ENTERPRISE_LISTING_ID.test(id)) return null;
  // Wait for auth hydration and for the signed-in account to load.
  if (!hydrated || isLoading || identity === undefined) return null;
  if (identity && !isAuthSessionAccountEstablished(owner, identity)) {
    return <ConfirmAccount key={`${owner}:${identity}`} owner={owner} slug={slug} />;
  }
  return <RequestControl key={`${id}:${identity ?? 'anonymous'}:${owner}`} listingId={id} slug={slug}
    userId={identity ?? undefined} owner={owner} />;
}

const CONFIRMING = 'Confirming your session…';

/**
 * The account is unknown until a refresh under this owner issues a new token and
 * reloads whichever account now holds the session (`refreshAuth` then records
 * it at the session level). Until then nothing account-specific is shown or
 * looked up. A different account's attempts leave with the old identity
 * (`store/auth.ts`) and a confirmed same account keeps its own. A terminal
 * refusal returns to this listing; after an explicit logout the attempts were
 * already cleared, otherwise it is expiry and they stay. Under a generation
 * that began with another tab's logout nothing can be established.
 */
function ConfirmAccount({ owner, slug }: { owner: number; slug: string }) {
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const live = useRef(true);
  const listingPath = `/listings/${encodeURIComponent(slug)}`;

  const resolve = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailed(false);
    const release = holdListingLoginReturn(listingPath, owner);
    try { await useAuthStore.getState().refreshAuth(); } catch { /* reported below */ } finally { release(); }
    busy.current = false;
    if (!live.current || !isAuthSessionOwner(owner)) return;
    const state = useAuthStore.getState();
    const identity = authSessionIdentity(state);
    // Established: the parent re-renders through the session-level subscription.
    if (isAuthSessionAccountEstablished(owner, identity)) return;
    const subject = accessTokenSessionClaims(state.token)?.sub;
    if (identity && typeof subject === 'string' && subject !== identity) {
      // The renewed credential names another account: a confirmed change.
      retireEnterpriseAttempts(identity, subject);
    }
    setFailed(true);
  };

  useEffect(() => {
    live.current = true;
    void resolve();
    return () => { live.current = false; };
    // One resolution per owner; this component is keyed by it.
  }, []);

  return <section aria-label="Enterprise Wire / Escrow.com request" aria-live="polite" aria-busy={!failed}
    className="mt-4 space-y-3 text-sm text-gray-600">
    {failed ? <>
      <p role="alert">{SESSION_ERROR}</p>
      <button type="button" onClick={() => void resolve()} className={secondaryButton}>Try again</button>
      <SupportHint />
    </> : <p role="status">{CONFIRMING}</p>}
  </section>;
}

type Phase =
  | { name: 'idle' }
  | { name: 'reviewing' }
  | { name: 'review'; review: EnterpriseSettlementReview; rail: EnterpriseSettlementRail | null }
  | { name: 'working'; attempt: EnterpriseSettlementAttempt; status: 'submitting' | 'restoring' }
  | { name: 'pending'; attempt: EnterpriseSettlementAttempt; reason: PendingReason }
  // Support only: no retry and no new request. A refusal tied to one session
  // token is retired once the session generation changes.
  | { name: 'support'; message: string; attempt?: EnterpriseSettlementAttempt; unreadable?: true; refusedToken?: string }
  | { name: 'received'; reference: string; retained: boolean }
  // `outcome`: the definitive answer to a submission, shown whatever the lookups decide.
  | { name: 'notice'; message: string; alert: boolean; action?: string; support?: true; outcome?: true };

/** What this tab already holds for the listing and account; only `none` admits a new request. */
function storedPhase(stored: StoredEnterpriseAttempt): Phase {
  // A restored attempt waits for an explicit retry; never auto-submit.
  if (stored.kind === 'pending') return { name: 'pending', attempt: stored.attempt, reason: 'restored' };
  if (stored.kind === 'held') return { name: 'support', message: HELD, attempt: stored.attempt };
  if (stored.kind === 'unknown') return { name: 'support', message: UNCERTAIN };
  if (stored.kind === 'unavailable') return { name: 'support', message: UNREADABLE, unreadable: true };
  return { name: 'idle' };
}

/** A vanished, replaced or unreadable record is uncertain intent: support only. */
const recheckedPhase = (stored: StoredEnterpriseAttempt): Phase =>
  stored.kind === 'none' ? { name: 'support', message: UNCERTAIN } : storedPhase(stored);

function reviewPhase(result: EnterpriseSettlementResult<EnterpriseSettlementReview> | null, token: string | null): Phase {
  if (!result) return { name: 'notice', message: SESSION_ERROR, alert: true, action: 'Try again', support: true };
  if (result.ok) return { name: 'review', review: result.value, rail: null };
  const { failure } = result;
  if (failure === 'session') return { name: 'notice', message: SESSION_ERROR, alert: true, action: 'Try again', support: true };
  if (failure === 'refused') return { name: 'support', message: REFUSED, refusedToken: token ?? undefined };
  if (failure === 'not_found' || failure === 'listing_ineligible') return { name: 'notice', message: INELIGIBLE, alert: false };
  return { name: 'notice', message: LOAD_ERROR, alert: true, action: 'Try again' };
}

/** `userId` is still the current, session-level established account under `owner`. */
function establishedFor(owner: number, userId: string | undefined): boolean {
  return !!userId && isAuthSessionOwner(owner) && authSessionIdentity(useAuthStore.getState()) === userId
    && isAuthSessionAccountEstablished(owner, userId);
}

function RequestControl({ listingId, slug, userId, owner }: Props & { userId?: string; owner: number }) {
  const router = useRouter();
  const currentToken = useAuthStore(state => state.token);
  const accountEstablished = () => establishedFor(owner, userId);
  // Mounted for a signed-in viewer only once established (see the parent).
  const [phase, setPhase] = useState<Phase>(() => userId && accountEstablished()
    ? storedPhase(readEnterpriseAttempt(listingId, userId)) : { name: 'idle' });
  const [lookup, setLookup] = useState<'checking' | 'eligible' | 'excluded'>('checking');
  const busy = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const live = useRef(true);
  const listingPath = `/listings/${encodeURIComponent(slug)}`;
  // The landed opt-in listing-local sign-in; it navigates only and never submits.
  const loginHref = listingLoginContinuationHref(listingPath) || `/login?redirect=${encodeURIComponent(listingPath)}`;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      controller.current?.abort();
    };
  }, []);

  // A refusal bound to an older session token is obsolete once the session changes.
  const view: Phase = phase.name === 'support' && phase.refusedToken && phase.refusedToken !== currentToken ? { name: 'idle' } : phase;
  // Signed-in viewers see a new-request entry only after both lookups pass. A
  // kept attempt stays visible without them; unreadable storage proves no
  // attempt, so it is shown only beside the entry. The definitive outcome of a
  // submission the buyer just made stays visible too; only its action waits.
  const kept = view.name === 'pending' || view.name === 'working' || view.name === 'received'
    || (view.name === 'support' && !view.unreadable);
  const outcome = view.name === 'notice' && !!view.outcome;
  const lookupWanted = !!userId && !kept;
  const lookupStarted = useRef(false);

  useEffect(() => {
    // Only a state that can lead to a new review needs the lookups, once per
    // mount; a restored pending or support-only attempt never starts them.
    if (!userId || !lookupWanted || lookupStarted.current || !establishedFor(owner, userId)) return;
    lookupStarted.current = true;
    // The same mounted account, owner and session-level establishment.
    const active = () => live.current && establishedFor(owner, userId);
    // A 401 here can start the shared refresh; its terminal refusal returns to
    // this listing while this owner's lookups are outstanding.
    const release = holdListingLoginReturn(listingPath, owner);
    // A pending, failed or malformed lookup never grants a new submission.
    (async () => {
      const isOwner = await getListingOwnership(listingId, { strict: true });
      if (!active()) return;
      if (isOwner !== false) { setLookup('excluded'); return; }
      const none = await noBlockingOrder(listingId, active);
      if (active()) setLookup(none ? 'eligible' : 'excluded');
    })().catch(() => { if (active()) setLookup('excluded'); }).finally(release);
  }, [listingId, userId, lookupWanted, listingPath, owner]);

  /** The same mounted listing, account and owner still own this asynchronous result. */
  const current = (request: AbortController) => live.current && controller.current === request && !request.signal.aborted
    && isAuthSessionOwner(owner) && authSessionIdentity(useAuthStore.getState()) === userId;

  const begin = () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    return request;
  };

  /** This account's token, only while it is established under this owner. */
  const sessionToken = (): string | null => {
    const state = useAuthStore.getState();
    if (!accountEstablished() || !state.token) return null;
    const subject = accessTokenSessionClaims(state.token)?.sub;
    return subject === undefined || subject === userId ? state.token : null;
  };

  /**
   * One refresh through the existing session recovery (`refreshAuth`). It counts
   * only when it issues a new token for this account under an unchanged owner. A
   * terminal refusal is cleared by the shared refresh, whose sign-in redirect uses
   * this listing's opt-in return while it is still the current page.
   */
  const refreshSession = async (): Promise<string | null> => {
    const before = useAuthStore.getState().token;
    const release = holdListingLoginReturn(listingPath, authSessionOwner());
    try { await useAuthStore.getState().refreshAuth(); } catch { return null; } finally { release(); }
    const state = useAuthStore.getState();
    if (!live.current || !isAuthSessionOwner(owner) || authSessionIdentity(state) !== userId
        || !state.token || state.token === before) return null;
    // `refreshAuth` re-established the account at the session level, or not.
    return sessionToken();
  };

  const eligible = !!userId && lookup === 'eligible';

  const review = async () => {
    if (!userId) {
      // Listing-local return; the buyer reviews and confirms again after signing in.
      router.push(loginHref);
      return;
    }
    if (busy.current || !eligible) return;
    // An unresolved, held or unreadable attempt is never replaced by a new review.
    const stored = readEnterpriseAttempt(listingId, userId);
    if (stored.kind !== 'none') { setPhase(storedPhase(stored)); return; }
    busy.current = true;
    const request = begin();
    setPhase({ name: 'reviewing' });
    try {
      // The read-only review allows one bounded refresh: up front without a
      // usable token, otherwise after a 401. Only the GET is repeated.
      let refreshed = false;
      let token = sessionToken();
      if (!token) {
        refreshed = true;
        token = await refreshSession();
        if (!current(request)) return;
      }
      let result = token ? await getEnterpriseSettlementReview(listingId, token, request.signal) : null;
      if (!current(request)) return;
      if (!refreshed && result && !result.ok && result.failure === 'session') {
        token = await refreshSession();
        if (!current(request)) return;
        result = token ? await getEnterpriseSettlementReview(listingId, token, request.signal) : null;
        if (!current(request)) return;
      }
      setPhase(reviewPhase(result, token));
    } catch {
      // Aborted by a listing, account or owner change; the result belongs to no one.
    } finally {
      if (controller.current === request) busy.current = false;
    }
  };

  const send = async (attempt: EnterpriseSettlementAttempt, fresh: boolean) => {
    if (!userId) return;
    const request = begin();
    setPhase({ name: 'working', attempt, status: 'submitting' });
    try {
      // After an owner change the account is re-established before any token is
      // used. The POST itself is never repeated automatically.
      let token = sessionToken();
      if (!token && !accountEstablished()) {
        token = await refreshSession();
        if (!current(request)) return;
      }
      if (!token) {
        // Nothing was sent: keep the exact attempt retryable after recovery.
        keepRetryable(attempt, 'session');
        return;
      }
      // Support only is the durable default while the POST is outstanding: an
      // interruption, a conflict or refused storage never leaves a retry behind.
      if (!disarmEnterpriseRetry(userId, attempt)) {
        setPhase({ name: 'support', message: HELD, attempt });
        return;
      }
      const result = await submitEnterpriseSettlementRequest(attempt, token, request.signal);
      if (!current(request)) return;
      if (result.ok) {
        setPhase({ name: 'received', reference: result.value.reference, retained: !settleEnterpriseAttempt(userId, attempt) });
        return;
      }
      const { failure } = result;
      if (failure === 'listing_changed' || failure === 'listing_ineligible' || (failure === 'invalid' && fresh)) {
        // Definitive: no intake was recorded for this key. A new request needs a
        // fresh review, an affirmative confirmation and a new key.
        // Its message stays visible even if the lookups then exclude this viewer.
        const retained = !settleEnterpriseAttempt(userId, attempt);
        if (failure === 'listing_ineligible') setPhase({ name: 'notice', message: INELIGIBLE, alert: false, outcome: true });
        else {
          const message = failure === 'listing_changed' ? CHANGED : INVALID;
          setPhase(retained ? { name: 'support', message: `${message} ${RETAINED_STALE}` }
            : { name: 'notice', message: `${message} Review the current details and confirm again.`, alert: true,
              action: 'Review current details', outcome: true });
        }
      } else if (failure === 'idempotency_conflict') {
        // Stop: support reconciles. The permission was disarmed before the POST
        // and is never restored, so no retry or replacement is offered here.
        setPhase({ name: 'support', message: CONFLICT, attempt });
      } else {
        keepRetryable(attempt, pendingReason(failure));
      }
    } catch {
      // Aborted by a scope change. The stored attempt stays support only for its own account.
    } finally {
      if (controller.current === request) busy.current = false;
    }
  };

  /** Ordinary ambiguity only: restore the exact retry permission, or else support only. */
  const keepRetryable = (attempt: EnterpriseSettlementAttempt, reason: PendingReason) => {
    setPhase(userId && armEnterpriseRetry(userId, attempt) ? { name: 'pending', attempt, reason }
      : { name: 'support', message: HELD, attempt });
  };

  const confirm = (selected: EnterpriseSettlementReview, rail: EnterpriseSettlementRail | null) => {
    // Synchronous in-flight guard before any state update or await.
    if (busy.current || !userId || !rail || !eligible) return;
    busy.current = true;
    const key = newIdempotencyKey();
    const attempt: EnterpriseSettlementAttempt | null = key ? {
      listing_id: listingId, idempotency_key: key, rail, review_revision: selected.review_revision,
      currency: selected.currency, price_cents: selected.price_cents,
    } : null;
    // Persist the exact attempt record, without a live retry permission, before
    // the POST; `send` then verifies the permission is disarmed. Otherwise send nothing.
    const written = attempt ? writeNewEnterpriseAttempt(userId, attempt) : null;
    if (!attempt || !written?.ok) {
      busy.current = false;
      setPhase(written && !written.ok && written.stored.kind !== 'none' ? storedPhase(written.stored)
        : { name: 'notice', message: STORAGE_ERROR, alert: true, action: 'Review current details' });
      return;
    }
    void send(attempt, true);
  };

  const retry = (attempt: EnterpriseSettlementAttempt) => {
    if (busy.current || !userId) return;
    const stored = readEnterpriseAttempt(listingId, userId);
    if (stored.kind === 'pending' && sameEnterpriseAttempt(stored.attempt, attempt)) {
      busy.current = true;
      void send(stored.attempt, false);
      return;
    }
    setPhase(recheckedPhase(stored));
  };

  /** Explicit session recovery for a kept attempt; the buyer then retries the same key. */
  const restore = async (attempt: EnterpriseSettlementAttempt) => {
    if (busy.current || !userId) return;
    busy.current = true;
    setPhase({ name: 'working', attempt, status: 'restoring' });
    const token = await refreshSession();
    // An owner or account change already retired this control and its presentation.
    if (!live.current || !isAuthSessionOwner(owner) || authSessionIdentity(useAuthStore.getState()) !== userId) return;
    busy.current = false;
    const stored = readEnterpriseAttempt(listingId, userId);
    setPhase(stored.kind === 'pending' && sameEnterpriseAttempt(stored.attempt, attempt)
      ? { name: 'pending', attempt: stored.attempt, reason: token ? 'recovered' : 'session-failed' }
      : recheckedPhase(stored));
  };

  if (userId && !eligible && !kept && !outcome) return null;
  const working = view.name === 'reviewing' || view.name === 'working';

  // The section stays mounted across phases, so its polite live region announces
  // each new status; errors use role="alert".
  return <section aria-label="Enterprise Wire / Escrow.com request" aria-live="polite" aria-busy={working}
    className="mt-4 space-y-3 text-sm text-gray-600">
    {view.name === 'idle' && <button type="button" onClick={() => void review()} className={secondaryButton}>
      {ENTERPRISE_REQUEST_LABEL}
    </button>}

    {view.name === 'reviewing' && <p role="status">Checking the current listing details…</p>}

    {view.name === 'review' && <ReviewForm
      review={view.review}
      rail={view.rail}
      onRail={rail => setPhase({ ...view, rail })}
      onSubmit={() => confirm(view.review, view.rail)}
      onCancel={() => setPhase({ name: 'idle' })}
    />}

    {view.name === 'working' && <>
      <AttemptSummary attempt={view.attempt} />
      <p role="status">{view.status === 'submitting' ? 'Submitting request…' : 'Confirming your session…'}</p>
      {view.status === 'submitting' && <button type="button" disabled aria-disabled="true" className={primaryButton}>Submit request</button>}
    </>}

    {view.name === 'received' && <>
      <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-4 text-green-900">
        <p className="font-medium">Request received</p>
        <p className="mt-1">Reference: <span className="font-mono">{view.reference}</span></p>
      </div>
      {view.retained && <p>{RETAINED_RECEIPT}</p>}
    </>}

    {view.name === 'pending' && <>
      <AttemptSummary attempt={view.attempt} />
      <p role={view.reason === 'restored' || view.reason === 'recovered' ? 'status' : 'alert'}>{PENDING_COPY[view.reason]}</p>
      {view.reason === 'session' || view.reason === 'session-failed'
        ? <button type="button" onClick={() => void restore(view.attempt)} className={secondaryButton}>Restore session</button>
        : <button type="button" onClick={() => retry(view.attempt)} className={secondaryButton}>Retry the same request</button>}
      <SupportHint />
    </>}

    {view.name === 'support' && <>
      {view.attempt && <AttemptSummary attempt={view.attempt} />}
      <p role="alert">{view.message}</p>
      <SupportHint />
    </>}

    {view.name === 'notice' && <>
      <p role={view.alert ? 'alert' : 'status'}>{view.message}</p>
      {/* A submission outcome's action is offered only to a viewer the lookups admit. */}
      {view.action && (!view.outcome || eligible) && <button type="button" onClick={() => void review()} className={secondaryButton}>{view.action}</button>}
      {view.support && <SupportHint />}
    </>}
  </section>;
}

const secondaryButton = 'w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50';
const primaryButton = 'w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#303F9F] disabled:cursor-not-allowed disabled:opacity-50';

function usd(cents: number) {
  return `${formatPrice(cents / 100)} USD`;
}

function AttemptSummary({ attempt }: { attempt: EnterpriseSettlementAttempt }) {
  return <p className="text-gray-700">{RAIL_LABELS[attempt.rail]} · {usd(attempt.price_cents)}</p>;
}

/** Authenticated support reconciles by the buyer's identity; no identifier goes in the link. */
function SupportHint() {
  return <p>
    You can also <Link href="/support" className="font-medium text-indigo-700 underline">contact support</Link> while
    signed in to this account. Support can look up your recent requests.
  </p>;
}

function ReviewForm({ review, rail, onRail, onSubmit, onCancel }: {
  review: EnterpriseSettlementReview;
  rail: EnterpriseSettlementRail | null;
  onRail: (rail: EnterpriseSettlementRail) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return <form
    aria-label={ENTERPRISE_REQUEST_LABEL}
    className="space-y-3 rounded-lg border border-gray-200 p-4"
    onSubmit={event => { event.preventDefault(); onSubmit(); }}
  >
    <p className="font-medium text-gray-900">{ENTERPRISE_REQUEST_LABEL}</p>
    <dl className="space-y-1">
      <div className="flex justify-between gap-4"><dt>Listing</dt><dd className="text-right text-gray-900">{review.listing_label}</dd></div>
      {review.active_version_label && <div className="flex justify-between gap-4">
        <dt>Current version</dt><dd className="text-right text-gray-900">{review.active_version_label}</dd>
      </div>}
      <div className="flex justify-between gap-4"><dt>Price</dt><dd className="text-right text-gray-900">{usd(review.price_cents)}</dd></div>
    </dl>
    <fieldset className="space-y-2">
      <legend className="font-medium text-gray-900">Payment preference</legend>
      {(Object.keys(RAIL_LABELS) as EnterpriseSettlementRail[]).map(value => <label key={value} className="flex items-center gap-2">
        <input type="radio" name="enterprise-settlement-rail" value={value} checked={rail === value} onChange={() => onRail(value)} />
        {RAIL_LABELS[value]}
      </label>)}
    </fieldset>
    <p>{ENTERPRISE_PREFERENCE_COPY}</p>
    <button type="submit" disabled={!rail} className={primaryButton}>Submit request</button>
    <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
  </form>;
}
