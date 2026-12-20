'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { accessTokenSessionClaims, authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { getListingOwnership } from '@/api/listings';
import { getMyOrders } from '@/api/orders';
import { isExistingPurchaseStatus } from '@/lib/order-status';
import { formatPrice } from '@/lib/format';
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_LISTING_ID, enterpriseSettlementRequestsEnabled,
} from '@/lib/enterprise-settlement';
import {
  markEnterpriseAttemptConflict, readEnterpriseAttempt, removeEnterpriseAttempt, sameEnterpriseAttempt,
  writeNewEnterpriseAttempt, type StoredEnterpriseAttempt,
} from '@/lib/enterprise-settlement-attempts';
import {
  getEnterpriseSettlementReview, submitEnterpriseSettlementRequest,
  type EnterpriseSettlementAttempt, type EnterpriseSettlementFailure, type EnterpriseSettlementRail,
  type EnterpriseSettlementReview,
} from '@/lib/api';

export const ENTERPRISE_REQUEST_LABEL = 'Request Enterprise Wire / Escrow.com';
export const ENTERPRISE_PREFERENCE_COPY = 'Ask ai.market to review this payment preference. Submitting records your interest. ai.market will handle any follow-up through its mediated process.';
const RAIL_LABELS: Record<EnterpriseSettlementRail, string> = { corporate_wire: 'Corporate wire', escrow_com: 'Escrow.com' };

// `/orders/mine` pages by offset (backend maximum 100) with no total; a short
// page ends the list. Beyond the bound the evidence is incomplete.
const ORDER_PAGE = 100;
const ORDER_PAGES = 20;

/**
 * True only when every page of the buyer's orders was read and well formed
 * and none for this listing is outside `cancelled`/`refunded` (the server
 * predicate, a superset of the order-status navigation exclusions). Any
 * malformed, oversized or incomplete evidence throws and hides the entry.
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

// ---------------------------------------------------------------------------

interface Props {
  listingId: string;
  slug: string;
}

/**
 * Attempts are cleared by the auth lifecycle (`store/auth.ts`): logout clears
 * all of them and a newly signed-in account drops every other account's,
 * including after this page has unmounted. A same-account session keeps its own.
 */
export default function EnterpriseSettlementRequest({ listingId, slug }: Props) {
  const { user, token, isAuthenticated, hydrated, isLoading } = useAuthStore();
  if (!enterpriseSettlementRequestsEnabled()) return null;
  const identity = isAuthenticated && token ? user?.id : null;
  const id = listingId.toLowerCase();
  if (!ENTERPRISE_LISTING_ID.test(id)) return null;
  // Wait for auth hydration and for the signed-in account to load.
  if (!hydrated || isLoading || identity === undefined) return null;
  return <RequestControl key={`${id}:${identity ?? 'anonymous'}`} listingId={id} slug={slug} userId={identity ?? undefined} />;
}

type Phase =
  | { name: 'idle' }
  | { name: 'reviewing' }
  | { name: 'review'; review: EnterpriseSettlementReview; rail: EnterpriseSettlementRail | null }
  | { name: 'review-error'; reason: 'session' | 'retry' }
  | { name: 'submitting'; attempt: EnterpriseSettlementAttempt }
  | { name: 'pending'; attempt: EnterpriseSettlementAttempt; reason: 'restored' | 'ambiguous' | 'throttled' | 'unavailable' | 'closed' | 'session' | 'invalid' }
  | { name: 'conflict'; attempt: EnterpriseSettlementAttempt }
  | { name: 'uncertain' }
  | { name: 'received'; reference: string }
  | { name: 'changed' }
  | { name: 'ineligible' }
  | { name: 'invalid' }
  | { name: 'storage-error' };

/** What this tab already holds for the listing and account; only `none` admits a new request. */
function storedPhase(stored: StoredEnterpriseAttempt): Phase {
  // A restored attempt waits for an explicit retry; never auto-submit.
  if (stored.kind === 'pending') return { name: 'pending', attempt: stored.attempt, reason: 'restored' };
  if (stored.kind === 'conflict') return { name: 'conflict', attempt: stored.attempt };
  if (stored.kind === 'unknown') return { name: 'uncertain' };
  return { name: 'idle' };
}

function RequestControl({ listingId, slug, userId }: Props & { userId?: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(() => userId ? storedPhase(readEnterpriseAttempt(listingId, userId)) : { name: 'idle' });
  const [ownership, setOwnership] = useState<'checking' | 'not-owner' | 'excluded'>('checking');
  const [purchase, setPurchase] = useState<'checking' | 'none' | 'excluded'>('checking');
  const busy = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const owner = useRef(authSessionOwner());

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    // A pending, failed or malformed lookup never grants a new submission.
    getListingOwnership(listingId, { strict: true }).then(isOwner => {
      if (!cancelled) setOwnership(isOwner === false ? 'not-owner' : 'excluded');
    }).catch(() => { if (!cancelled) setOwnership('excluded'); });
    return () => { cancelled = true; };
  }, [listingId, userId]);

  useEffect(() => {
    if (!userId || ownership !== 'not-owner') return;
    let cancelled = false;
    noBlockingOrder(listingId, () => !cancelled).then(none => {
      if (!cancelled) setPurchase(none ? 'none' : 'excluded');
    }).catch(() => { if (!cancelled) setPurchase('excluded'); });
    return () => { cancelled = true; };
  }, [listingId, userId, ownership]);

  /** The same listing, account and page session own this asynchronous result. */
  const current = (request: AbortController) => {
    const state = useAuthStore.getState();
    return !!userId && isAuthSessionOwner(owner.current) && authSessionIdentity(state) === userId
      && controller.current === request && !request.signal.aborted;
  };

  const sessionToken = (): string | null => {
    const state = useAuthStore.getState();
    if (!userId || authSessionIdentity(state) !== userId || !isAuthSessionOwner(owner.current) || !state.token) return null;
    const subject = accessTokenSessionClaims(state.token)?.sub;
    return subject === undefined || subject === userId ? state.token : null;
  };

  const loginHref = `/login?redirect=/listings/${encodeURIComponent(slug)}`;
  const eligible = !!userId && ownership === 'not-owner' && purchase === 'none';

  const review = async () => {
    if (!userId) {
      // Listing-local return; the buyer confirms again after signing in.
      router.push(loginHref);
      return;
    }
    if (busy.current || !eligible) return;
    // An unresolved, terminal or unreadable attempt is never replaced by a new review.
    const stored = readEnterpriseAttempt(listingId, userId);
    if (stored.kind !== 'none') { setPhase(storedPhase(stored)); return; }
    const token = sessionToken();
    if (!token) { setPhase({ name: 'review-error', reason: 'session' }); return; }
    busy.current = true;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setPhase({ name: 'reviewing' });
    try {
      const result = await getEnterpriseSettlementReview(listingId, token, request.signal);
      if (!current(request)) return;
      if (result.ok) setPhase({ name: 'review', review: result.value, rail: null });
      else if (result.failure === 'session') setPhase({ name: 'review-error', reason: 'session' });
      else if (result.failure === 'not_found' || result.failure === 'listing_ineligible') setPhase({ name: 'ineligible' });
      else setPhase({ name: 'review-error', reason: 'retry' });
    } catch {
      // Aborted by a listing or account change; the result belongs to no one.
    } finally {
      if (controller.current === request) busy.current = false;
    }
  };

  const send = async (attempt: EnterpriseSettlementAttempt, fresh: boolean) => {
    const token = sessionToken();
    if (!userId || !token) {
      busy.current = false;
      setPhase({ name: 'pending', attempt, reason: 'session' });
      return;
    }
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setPhase({ name: 'submitting', attempt });
    try {
      const result = await submitEnterpriseSettlementRequest(attempt, token, request.signal);
      if (!current(request)) return;
      if (result.ok) {
        // Removed only while the slot still holds this exact attempt.
        removeEnterpriseAttempt(userId, attempt);
        setPhase({ name: 'received', reference: result.value.reference });
        return;
      }
      const failure: EnterpriseSettlementFailure = result.failure;
      // A new claim that failed admission is definitive: nothing was recorded.
      if (failure === 'listing_changed' || failure === 'listing_ineligible' || (failure === 'invalid' && fresh)) {
        removeEnterpriseAttempt(userId, attempt);
        setPhase(failure === 'listing_changed' ? { name: 'changed' } : failure === 'invalid' ? { name: 'invalid' } : { name: 'ineligible' });
      } else if (failure === 'idempotency_conflict') {
        // Terminal across remounts and reloads: support only, never retry.
        markEnterpriseAttemptConflict(userId, attempt);
        setPhase({ name: 'conflict', attempt });
      } else {
        const reason = failure === 'not_found' ? 'closed' : failure === 'throttled' ? 'throttled'
          : failure === 'unavailable' ? 'unavailable' : failure === 'session' ? 'session'
            : failure === 'invalid' ? 'invalid' : 'ambiguous';
        setPhase({ name: 'pending', attempt, reason });
      }
    } catch {
      // Aborted by a scope change. The stored attempt stays for its own owner.
    } finally {
      if (controller.current === request) busy.current = false;
    }
  };

  const confirm = (selected: EnterpriseSettlementReview, rail: EnterpriseSettlementRail | null) => {
    // Synchronous in-flight guard before any state update or await.
    if (busy.current || !userId || !rail || !eligible) return;
    busy.current = true;
    const key = newIdempotencyKey();
    if (!key) {
      busy.current = false;
      setPhase({ name: 'storage-error' });
      return;
    }
    const attempt: EnterpriseSettlementAttempt = {
      listing_id: listingId, idempotency_key: key, rail, review_revision: selected.review_revision,
      currency: selected.currency, price_cents: selected.price_cents,
    };
    // Persist the exact attempt into an empty slot before the POST; otherwise send nothing.
    const written = writeNewEnterpriseAttempt(userId, attempt);
    if (!written.ok) {
      busy.current = false;
      setPhase(written.stored.kind === 'none' ? { name: 'storage-error' } : storedPhase(written.stored));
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
    // A vanished, replaced or unreadable record is uncertain intent: support only.
    setPhase(stored.kind === 'none' ? { name: 'uncertain' } : storedPhase(stored));
  };

  const heldAttempt = phase.name === 'pending' || phase.name === 'conflict' || phase.name === 'submitting' || phase.name === 'uncertain';
  // Signed-in viewers see a new-request entry only after both lookups pass.
  if (userId && !eligible && !heldAttempt && phase.name !== 'received') return null;

  return <section aria-label="Enterprise Wire / Escrow.com request" className="mt-4 space-y-3 text-sm text-gray-600">
    {phase.name === 'idle' && <button type="button" onClick={() => void review()} className={secondaryButton}>
      {ENTERPRISE_REQUEST_LABEL}
    </button>}

    {phase.name === 'reviewing' && <p role="status">Checking the current listing details…</p>}

    {phase.name === 'review' && <ReviewForm
      review={phase.review}
      rail={phase.rail}
      onRail={rail => setPhase({ ...phase, rail })}
      onSubmit={() => confirm(phase.review, phase.rail)}
      onCancel={() => setPhase({ name: 'idle' })}
    />}

    {phase.name === 'submitting' && <>
      <AttemptSummary attempt={phase.attempt} />
      <p role="status">Submitting request…</p>
      <button type="button" disabled aria-disabled="true" className={primaryButton}>Submit request</button>
    </>}

    {phase.name === 'received' && <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-4 text-green-900">
      <p className="font-medium">Request received</p>
      <p className="mt-1">Reference: <span className="font-mono">{phase.reference}</span></p>
    </div>}

    {phase.name === 'pending' && <>
      <AttemptSummary attempt={phase.attempt} />
      <p role={phase.reason === 'restored' ? 'status' : 'alert'}>{PENDING_COPY[phase.reason]}</p>
      {phase.reason === 'session' && <Link href={loginHref} className="font-medium text-indigo-700 underline">Sign in</Link>}
      <button type="button" onClick={() => retry(phase.attempt)} className={secondaryButton}>Retry the same request</button>
      <SupportHint />
    </>}

    {phase.name === 'conflict' && <>
      <AttemptSummary attempt={phase.attempt} />
      <p role="alert">This request doesn&apos;t match what we already have for it, so nothing new was sent.</p>
      <SupportHint />
    </>}

    {phase.name === 'uncertain' && <>
      <p role="alert">We can&apos;t confirm whether this tab holds an earlier request for this listing, so nothing new can be sent from here.</p>
      <SupportHint />
    </>}

    {phase.name === 'changed' && <>
      <p role="alert">This listing changed since you reviewed it. Nothing was recorded. Review the current details and confirm again.</p>
      <button type="button" onClick={() => void review()} className={secondaryButton}>Review current details</button>
    </>}

    {phase.name === 'invalid' && <>
      <p role="alert">We couldn&apos;t submit this request. Nothing was recorded. Review the current details and try again.</p>
      <button type="button" onClick={() => void review()} className={secondaryButton}>Review current details</button>
    </>}

    {phase.name === 'ineligible' && <p role="status">This listing isn&apos;t available for an Enterprise Wire / Escrow.com request right now.</p>}

    {phase.name === 'review-error' && (phase.reason === 'session' ? <>
      <p role="alert">Sign in again to review this request.</p>
      <Link href={loginHref} className="font-medium text-indigo-700 underline">Sign in</Link>
    </> : <>
      <p role="alert">We couldn&apos;t load the current details. Please try again.</p>
      <button type="button" onClick={() => void review()} className={secondaryButton}>Try again</button>
    </>)}

    {phase.name === 'storage-error' && <>
      <p role="alert">This browser tab can&apos;t keep a record of your request, so nothing was sent. Allow site storage for this tab and try again.</p>
      <button type="button" onClick={() => void review()} className={secondaryButton}>Review current details</button>
    </>}
  </section>;
}

const PENDING_COPY = {
  restored: 'Your earlier request on this listing hasn’t been confirmed yet. Retrying sends the same request and won’t create a duplicate.',
  ambiguous: 'We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.',
  throttled: 'Too many attempts right now. Wait a moment, then retry the same request.',
  unavailable: 'Requests are temporarily unavailable. Your request is kept in this tab so you can retry the same request.',
  closed: 'Requests aren’t available right now. If you already submitted, support can check whether it was received.',
  session: 'Sign in again to this account to check this request.',
  invalid: 'We couldn’t confirm this request. Retry the same request or ask support to check it.',
} as const;

const secondaryButton = 'w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50';
const primaryButton = 'w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#303F9F] disabled:cursor-not-allowed disabled:opacity-50';

function usd(cents: number) {
  return `${formatPrice(cents / 100)} USD`;
}

function AttemptSummary({ attempt }: { attempt: EnterpriseSettlementAttempt }) {
  return <p className="text-gray-700">{RAIL_LABELS[attempt.rail]} · {usd(attempt.price_cents)}</p>;
}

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
