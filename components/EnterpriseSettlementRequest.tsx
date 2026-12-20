'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { accessTokenSessionClaims, authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { getListingOwnership } from '@/api/listings';
import { getMyOrders } from '@/api/orders';
import { isExistingPurchaseStatus } from '@/lib/order-status';
import { getListingAvailability } from '@/lib/listingAvailability';
import { generatedSampleState } from '@/lib/generatedSample';
import { formatPrice } from '@/lib/format';
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_LISTING_ID, ENTERPRISE_REVIEW_REVISION,
  getEnterpriseSettlementReview, isEnterpriseSettlementCents, submitEnterpriseSettlementRequest,
  type EnterpriseSettlementAttempt, type EnterpriseSettlementFailure, type EnterpriseSettlementRail,
  type EnterpriseSettlementReview,
} from '@/lib/api';

export const ENTERPRISE_REQUEST_LABEL = 'Request Enterprise Wire / Escrow.com';
export const ENTERPRISE_PREFERENCE_COPY = 'Ask ai.market to review this payment preference. Submitting records your interest. ai.market will handle any follow-up through its mediated process.';
export const ENTERPRISE_STORAGE_PREFIX = 'aim.enterprise-settlement.v1:';
const RAIL_LABELS: Record<EnterpriseSettlementRail, string> = { corporate_wire: 'Corporate wire', escrow_com: 'Escrow.com' };
const FULFILLMENT = ['ai_queryable', 'file_download', 'pipeline_invocation', 'model_access'];

/** Build-time switch; Next.js inlines the literal. Off renders nothing and sends nothing. */
export function enterpriseSettlementRequestsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED === 'true';
}

export interface EnterpriseSettlementCandidate {
  id: string;
  pricing?: { price: number; pricing_type: string; currency?: string } | null;
  purchasable?: boolean;
  purchase_hold_reason?: string | null;
  license_status?: 'bound' | 'pending_seller_terms' | null;
  approved_presentation?: unknown;
  public_reference?: unknown;
  fulfillment_type?: string;
  is_accessible_for_free?: boolean;
}

/**
 * Advisory display gate only: the USDC placement safeguards plus explicit
 * price, one-time, approval, covered-projection and synthetic checks. The server
 * review and write decide eligibility for every submission.
 */
export function enterpriseSettlementCandidate(
  listing: EnterpriseSettlementCandidate,
  context: { disabledReason?: string; syntheticTraffic?: boolean },
): boolean {
  const record = listing as unknown as Record<string, unknown>;
  const publicFields = record.public_fields;
  const pricing = listing.pricing;
  if (!enterpriseSettlementRequestsEnabled() || context.syntheticTraffic || context.disabledReason) return false;
  if (typeof listing.id !== 'string' || !ENTERPRISE_LISTING_ID.test(listing.id.toLowerCase())) return false;
  if (generatedSampleState(listing) !== 'ordinary') return false;
  if (listing.purchase_hold_reason || listing.purchasable !== true) return false;
  if (getListingAvailability(listing as Parameters<typeof getListingAvailability>[0]).kind !== 'purchasable') return false;
  // Authority-covered rows lack the purchase-panel projection; buyer approval is never self-serve.
  if (publicFields !== undefined || record.buyer_approval_required === true || record.approval_required === true) return false;
  if (listing.is_accessible_for_free === true || !FULFILLMENT.includes(listing.fulfillment_type ?? '')) return false;
  if (!pricing || pricing.pricing_type !== 'one_time' || (pricing.currency ?? 'USD') !== 'USD') return false;
  const cents = pricing.price * 100;
  return Number.isFinite(cents) && Math.abs(cents - Math.round(cents)) < 1e-6 && isEnterpriseSettlementCents(Math.round(cents));
}

// ---------------------------------------------------------------------------
// Same-tab attempt persistence. Only the immutable non-contact intent and its
// key are kept, scoped to listing and account; no token, contact or receipt.

function storageKey(listingId: string, userId: string) {
  return `${ENTERPRISE_STORAGE_PREFIX}${listingId}:${userId}`;
}

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

function sameAttempt(a: EnterpriseSettlementAttempt, b: EnterpriseSettlementAttempt) {
  return a.listing_id === b.listing_id && a.idempotency_key === b.idempotency_key && a.rail === b.rail
    && a.review_revision === b.review_revision && a.currency === b.currency && a.price_cents === b.price_cents;
}

export function readEnterpriseAttempt(listingId: string, userId: string): EnterpriseSettlementAttempt | null {
  const store = storage();
  let raw: string | null = null;
  try { raw = store?.getItem(storageKey(listingId, userId)) ?? null; } catch { return null; }
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw);
    const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join() : '';
    if (keys === 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,v' && value.v === 1
        && value.listing_id === listingId && typeof value.idempotency_key === 'string'
        && ENTERPRISE_IDEMPOTENCY_KEY.test(value.idempotency_key) && Object.hasOwn(RAIL_LABELS, value.rail)
        && typeof value.review_revision === 'string' && ENTERPRISE_REVIEW_REVISION.test(value.review_revision)
        && value.currency === 'USD' && isEnterpriseSettlementCents(value.price_cents)) {
      return { listing_id: value.listing_id, idempotency_key: value.idempotency_key, rail: value.rail,
        review_revision: value.review_revision, currency: 'USD', price_cents: value.price_cents };
    }
  } catch { /* fall through */ }
  // Unreadable state is not a usable attempt.
  try { store?.removeItem(storageKey(listingId, userId)); } catch { /* ignore */ }
  return null;
}

function writeAttempt(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(storageKey(attempt.listing_id, userId), JSON.stringify({ v: 1, ...attempt }));
    const stored = readEnterpriseAttempt(attempt.listing_id, userId);
    return !!stored && sameAttempt(stored, attempt);
  } catch {
    return false;
  }
}

function removeAttempt(listingId: string, userId: string) {
  try { storage()?.removeItem(storageKey(listingId, userId)); } catch { /* ignore */ }
}

/** Remove every stored attempt, or every one not owned by `keepUserId`. */
export function clearEnterpriseAttempts(keepUserId?: string) {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key?.startsWith(ENTERPRISE_STORAGE_PREFIX) && (!keepUserId || !key.endsWith(`:${keepUserId}`))) keys.push(key);
    }
    keys.forEach(key => store.removeItem(key));
  } catch { /* ignore */ }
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

export default function EnterpriseSettlementRequest({ listingId, slug }: Props) {
  const { user, token, isAuthenticated, hydrated, isLoading } = useAuthStore();
  const enabled = enterpriseSettlementRequestsEnabled();
  const ready = enabled && hydrated && !isLoading;
  const identity = isAuthenticated && token ? user?.id : null;
  const previous = useRef<string | null>(null);

  // Logout or an account change clears this tab's attempts; a signed-in mount
  // also drops attempts that belong to any other account.
  useEffect(() => {
    if (!ready || identity === undefined) return;
    if (previous.current && previous.current !== identity) clearEnterpriseAttempts();
    if (identity) clearEnterpriseAttempts(identity);
    previous.current = identity;
  }, [ready, identity]);

  if (!enabled) return null;
  const id = listingId.toLowerCase();
  if (!ENTERPRISE_LISTING_ID.test(id)) return null;
  // Wait for auth hydration and for the signed-in account to load.
  if (!ready || identity === undefined) return null;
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
  | { name: 'received'; reference: string }
  | { name: 'changed' }
  | { name: 'ineligible' }
  | { name: 'invalid' }
  | { name: 'storage-error' };

function RequestControl({ listingId, slug, userId }: Props & { userId?: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(() => {
    const attempt = userId ? readEnterpriseAttempt(listingId, userId) : null;
    // A restored attempt waits for an explicit retry; never auto-submit.
    return attempt ? { name: 'pending', attempt, reason: 'restored' } : { name: 'idle' };
  });
  const [ownership, setOwnership] = useState<'checking' | 'not-owner' | 'excluded'>('checking');
  const [purchase, setPurchase] = useState<'checking' | 'none' | 'excluded'>('checking');
  const busy = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const owner = useRef(authSessionOwner());

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    // A pending or failed lookup never grants a new submission.
    getListingOwnership(listingId).then(isOwner => {
      if (!cancelled) setOwnership(isOwner === false ? 'not-owner' : 'excluded');
    }).catch(() => { if (!cancelled) setOwnership('excluded'); });
    return () => { cancelled = true; };
  }, [listingId, userId]);

  useEffect(() => {
    if (!userId || ownership !== 'not-owner') return;
    let cancelled = false;
    getMyOrders().then(orders => {
      if (cancelled) return;
      // Any order outside cancelled/refunded blocks, matching the server predicate.
      const blocked = orders.some(order => order.listing_id?.toLowerCase() === listingId
        && (isExistingPurchaseStatus(order.status) || !['cancelled', 'refunded'].includes(order.status)));
      setPurchase(blocked ? 'excluded' : 'none');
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
    // An unresolved attempt is never replaced by a new review.
    if (readEnterpriseAttempt(listingId, userId)) return;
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
        removeAttempt(listingId, userId);
        setPhase({ name: 'received', reference: result.value.reference });
        return;
      }
      const failure: EnterpriseSettlementFailure = result.failure;
      // A new claim that failed admission is definitive: nothing was recorded.
      if (failure === 'listing_changed' || failure === 'listing_ineligible' || (failure === 'invalid' && fresh)) {
        removeAttempt(listingId, userId);
        setPhase(failure === 'listing_changed' ? { name: 'changed' } : failure === 'invalid' ? { name: 'invalid' } : { name: 'ineligible' });
      } else if (failure === 'idempotency_conflict') {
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
    const attempt: EnterpriseSettlementAttempt | null = key ? {
      listing_id: listingId, idempotency_key: key, rail, review_revision: selected.review_revision,
      currency: selected.currency, price_cents: selected.price_cents,
    } : null;
    // Persist the exact attempt before the POST; without it, send nothing.
    if (!attempt || !writeAttempt(userId, attempt)) {
      busy.current = false;
      setPhase({ name: 'storage-error' });
      return;
    }
    void send(attempt, true);
  };

  const retry = (attempt: EnterpriseSettlementAttempt) => {
    if (busy.current || !userId) return;
    const stored = readEnterpriseAttempt(listingId, userId);
    if (!stored || !sameAttempt(stored, attempt)) { setPhase({ name: 'idle' }); return; }
    busy.current = true;
    void send(stored, false);
  };

  const pendingAttempt = phase.name === 'pending' || phase.name === 'conflict' || phase.name === 'submitting';
  // Signed-in viewers see a new-request entry only after both lookups pass.
  if (userId && !eligible && !pendingAttempt && phase.name !== 'received') return null;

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
