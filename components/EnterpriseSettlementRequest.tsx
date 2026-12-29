'use client';

// Listing-only Enterprise Wire / Escrow.com request (S2199 I3 AC7). Mounted by
// the listing page only where `enterpriseSettlementDisplayable` holds, which is
// never while NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED is off.
//
// Passive: nothing is fetched until a deliberate click. Mounting only reads this
// tab's stored attempt for the signed-in account (no network) so an interrupted
// attempt can be shown again; it is never sent or retried automatically. There
// are no listeners, timers or storage writes here: the #549 library owns
// storage, and the auth store owns logout and account cleanup.
//
// Every signed-in view runs under one immutable scope generation (listing,
// account, bearer, captured auth owner, its own AbortController). A change of
// any of them retires that generation for good. Late results from a retired
// generation are dropped, and a visible control from a retired generation
// cannot act: its click only opens a fresh generation.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner } from '@/lib/auth-session-owner';
import { listingLoginContinuationHref, listingReauthLoginHref } from '@/lib/request-auth-return';
import type { EnterpriseSettlementRail } from '@/lib/enterprise-settlement';
import {
  fetchEnterpriseSettlementReview, readEnterpriseBuyerEligibility,
  type EnterpriseFailure, type EnterpriseScope, type EnterpriseSettlementAttempt, type EnterpriseSettlementReview,
} from '@/lib/enterprise-settlement-api';
import {
  restoreEnterpriseAttempt, retryEnterpriseSettlementRequest, submitEnterpriseSettlementRequest,
  type EnterpriseOutcome,
} from '@/lib/enterprise-settlement-flow';
import { sameEnterpriseAttempt, type StoredEnterpriseAttempt } from '@/lib/enterprise-settlement-attempts';

export const ENTERPRISE_REQUEST_LABEL = 'Request Enterprise Wire / Escrow.com';
export const ENTERPRISE_REVIEW_COPY = 'Ask ai.market to review this payment preference. Submitting records your interest. ai.market will handle any follow-up through its mediated process.';
const RAIL_LABELS: Record<EnterpriseSettlementRail, string> = { corporate_wire: 'Corporate wire', escrow_com: 'Escrow.com' };

const SUPPORT_SIGNED_IN = 'Contact ai.market support while signed in to this account.';
const NOTICES = {
  signIn: 'Your session needs to be renewed. Sign in again to continue.',
  refused: `This account can't make an enterprise request. ${SUPPORT_SIGNED_IN}`,
  unavailableListing: "Enterprise requests aren't available for this listing right now.",
  throttled: 'Too many requests right now. Please wait a few minutes and try again.',
  serviceUnavailable: 'This service is temporarily unavailable. Please try again later.',
  orders: "We couldn't confirm your account's ownership and orders for this listing, so we can't offer this request right now. Please try again.",
  generic: "We couldn't load the request details. Please try again.",
  notSent: "Your request wasn't sent. Please try again.",
  owner: 'You own this listing, so you can\'t request it.',
  existingOrder: 'You already have an order for this listing. You can find it in your orders.',
  changed: "The listing's price or version changed before your request was recorded. Nothing was submitted. Review the current details to continue.",
  ineligible: 'This listing is no longer eligible for an enterprise request. Nothing was submitted.',
} as const;

type Notice = { text: string; tone: 'status' | 'alert'; signIn?: boolean };

type View =
  | { kind: 'idle'; notice?: Notice }
  | { kind: 'checking' }
  | { kind: 'review'; review: Readonly<EnterpriseSettlementReview> }
  | { kind: 'received'; reference: string }
  | { kind: 'changed' }
  /** Retryable stored attempt, exactly as read back from storage. */
  | { kind: 'pending'; attempt: EnterpriseSettlementAttempt; failure?: EnterpriseFailure; retryAfter?: number }
  /**
   * Support only, with the known retry key. `missing`: the attempt this tab
   * showed can no longer be read back as stored; `notSent`: an explicit retry of
   * it was refused before sending. Neither ever offers a fresh confirmation.
   */
  | { kind: 'held'; attempt: EnterpriseSettlementAttempt; conflict?: boolean; signIn?: boolean; missing?: boolean; notSent?: boolean }
  /**
   * Stored state that cannot be read: support by account identity and recent
   * requests. `unavailable`: tab storage could not be read when asked to start.
   */
  | { kind: 'uncertain'; unavailable?: boolean; signIn?: boolean };

interface Props {
  listingId: string;
  slug: string;
}

export default function EnterpriseSettlementRequest({ listingId, slug }: Props) {
  const { user, token, isAuthenticated, hydrated, isLoading, pendingTwoFactor } = useAuthStore();
  // Bumped when a retired generation is seen while still mounted.
  const [generation, setGeneration] = useState(0);
  // An opaque per-credential sequence: every bearer change (including A→B→A)
  // gets a new number, so the bearer itself never appears in a React key.
  const [credential, setCredential] = useState({ token, sequence: 0 });
  if (credential.token !== token) {
    setCredential({ token, sequence: credential.sequence + 1 });
    return null;
  }
  // Neutral through hydration, a pending sign-in and an unconfirmed account.
  if (!hydrated || isLoading || pendingTwoFactor) return null;
  if (!isAuthenticated && !token && !user) return <SignInControl slug={slug} />;
  if (!isAuthenticated || !token || !user?.id) return null;
  return <SignedInControl key={`${listingId}:${user.id}:${credential.sequence}:${generation}`} listingId={listingId} slug={slug}
    accountId={user.id} token={token} onRetired={() => setGeneration(value => value + 1)} />;
}

function listingPath(slug: string) {
  return `/listings/${slug}`;
}

function SignInControl({ slug }: { slug: string }) {
  const router = useRouter();
  const href = listingLoginContinuationHref(listingPath(slug));
  if (!href) return null;
  return <div className="mt-4 space-y-2 text-sm text-gray-600">
    <button type="button" onClick={() => router.push(href)} className={SECONDARY}>{ENTERPRISE_REQUEST_LABEL}</button>
    <p>You&apos;ll be asked to sign in first.</p>
  </div>;
}

type Generation = { scope: EnterpriseScope; retire: () => void };

/**
 * One immutable scope generation. `isCurrent` compares the captured owner,
 * account and bearer with the live owner and store at every use, and once false
 * it stays false (A→B→A cannot revive it).
 */
function openGeneration(listingId: string, accountId: string, token: string): Generation {
  const owner = authSessionOwner();
  const controller = new AbortController();
  let live = true;
  const isCurrent = () => {
    if (live) {
      const state = useAuthStore.getState();
      live = !controller.signal.aborted && authSessionOwner() === owner && state.isAuthenticated
        && state.token === token && state.user?.id === accountId;
    }
    return live;
  };
  return {
    scope: Object.freeze({ listingId, accountId, token, isCurrent, signal: controller.signal }),
    retire: () => { live = false; controller.abort(); },
  };
}

function SignedInControl({ listingId, slug, accountId, token, onRetired }: Props & {
  accountId: string; token: string; onRetired: () => void;
}) {
  const router = useRouter();
  const generationRef = useRef<Generation | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [rail, setRail] = useState<EnterpriseSettlementRail | null>(null);

  useEffect(() => {
    const opened = openGeneration(listingId, accountId, token);
    generationRef.current = opened;
    // Storage read only: show an interrupted attempt again, never send it. A
    // local refusal (e.g. an expired bearer) and storage that cannot be read
    // stay neutral until a click, which reads again and explains (no network).
    // A malformed record or an orphaned permission is shown and fails closed.
    const restored = restoreEnterpriseAttempt(opened.scope);
    setView(restored.kind === 'stored' && restored.stored.kind !== 'unavailable' ? storedView(restored.stored) : { kind: 'idle' });
    return () => {
      opened.retire();
      if (generationRef.current === opened) generationRef.current = null;
    };
  }, [listingId, accountId, token]);

  const isLive = (opened: Generation) => generationRef.current === opened && opened.scope.isCurrent();

  /** Synchronous in-flight guard, taken in the click handler before any call. */
  function admit(): Generation | null {
    if (inFlight.current) return null;
    const opened = generationRef.current;
    if (!opened || !opened.scope.isCurrent()) {
      // A control from a retired generation never acts.
      if (opened && generationRef.current === opened) onRetired();
      return null;
    }
    inFlight.current = true;
    setBusy(true);
    return opened;
  }

  function release(opened: Generation) {
    if (generationRef.current !== opened) return;
    inFlight.current = false;
    setBusy(false);
  }

  /** Apply a result only for the live generation; a retired one is replaced. */
  function settle(opened: Generation, next: () => View) {
    if (isLive(opened)) setView(next());
    else if (generationRef.current === opened) onRetired();
  }

  async function openReview() {
    const opened = admit();
    if (!opened) return;
    setView({ kind: 'checking' });
    try {
      const restored = restoreEnterpriseAttempt(opened.scope);
      if (restored.kind !== 'stored' || restored.stored.kind !== 'none') {
        settle(opened, () => viewFor(restored, opened.scope));
        return;
      }
      // Ownership and orders fail closed before any review is shown.
      const eligibility = await readEnterpriseBuyerEligibility(opened.scope);
      if (!eligibility.ok || eligibility.value !== 'eligible' || !isLive(opened)) {
        settle(opened, () => eligibility.ok
          ? { kind: 'idle', notice: ineligibleNotice(eligibility.value) }
          : { kind: 'idle', notice: eligibility.failure === 'unavailable' ? alertNotice(NOTICES.orders) : noticeFor(eligibility.failure) });
        return;
      }
      const review = await fetchEnterpriseSettlementReview(opened.scope);
      settle(opened, () => {
        if (!review.ok) return { kind: 'idle', notice: noticeFor(review.failure) };
        setRail(null);
        return { kind: 'review', review: review.value };
      });
    } finally {
      release(opened);
    }
  }

  async function submit(review: Readonly<EnterpriseSettlementReview>, chosen: EnterpriseSettlementRail | null) {
    if (!chosen) return;
    const opened = admit();
    if (!opened) return;
    try {
      const outcome = await submitEnterpriseSettlementRequest(opened.scope, { review, rail: chosen, confirmed: true });
      settle(opened, () => viewFor(outcome, opened.scope));
    } finally {
      release(opened);
    }
  }

  async function retry(shown: EnterpriseSettlementAttempt) {
    const opened = admit();
    if (!opened) return;
    try {
      const outcome = await retryEnterpriseSettlementRequest(opened.scope, shown);
      settle(opened, () => retryView(outcome, shown, opened.scope));
    } finally {
      release(opened);
    }
  }

  /**
   * Deliberate "Sign in again" only: the explicit listing re-authentication
   * marker lets the login form show even while this stale session is still
   * marked signed in. Nothing is sent or retried on return.
   */
  const reauthHref = listingReauthLoginHref(listingPath(slug));
  // No sign-in control at all where no canonical listing return exists.
  const signIn = reauthHref ? () => router.push(reauthHref) : undefined;

  if (!view) return null;
  return <section aria-label="Enterprise Wire / Escrow.com request" aria-busy={busy} className="mt-4 space-y-3 text-sm text-gray-600">
    {view.kind === 'idle' && <>
      <button type="button" onClick={openReview} disabled={busy} className={SECONDARY}>{ENTERPRISE_REQUEST_LABEL}</button>
      {view.notice && <NoticeLine notice={view.notice} onSignIn={signIn} />}
    </>}
    {view.kind === 'checking' && <p role="status">Checking request details…</p>}
    {view.kind === 'review' && <ReviewForm review={view.review} rail={rail} busy={busy}
      onRail={setRail} onSubmit={() => submit(view.review, rail)} onCancel={() => { if (!inFlight.current) setView({ kind: 'idle' }); }} />}
    {view.kind === 'received' && <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-4 text-green-900">
      <p className="font-medium">Request received</p>
      <p>Reference: <span className="font-mono">{view.reference}</span></p>
    </div>}
    {view.kind === 'changed' && <>
      <p role="alert">{NOTICES.changed}</p>
      <button type="button" onClick={openReview} disabled={busy} className={SECONDARY}>Review current details</button>
    </>}
    {view.kind === 'pending' && <>
      <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
        <p>{pendingCopy(view.failure)}</p>
        {view.retryAfter !== undefined && <p>The service asked to wait about {view.retryAfter} seconds.</p>}
        <AttemptSummary attempt={view.attempt} />
      </div>
      {needsSignIn(view.failure) && <SignInAgainButton onSignIn={signIn} disabled={busy} />}
      <button type="button" onClick={() => retry(view.attempt)} disabled={busy} className={SECONDARY}>Retry same request</button>
      {busy && <p role="status">Sending your request…</p>}
      <p>Or <SupportLink /> while signed in to this account and quote the retry key.</p>
    </>}
    {view.kind === 'held' && <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
      <p>{heldCopy(view)}</p>
      <p>Contact <SupportLink /> while signed in to this account and quote the retry key.</p>
      <AttemptSummary attempt={view.attempt} />
      {view.signIn && <SignInAgainNotice onSignIn={signIn} disabled={busy} />}
    </div>}
    {view.kind === 'uncertain' && <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
      <p>{view.unavailable ? UNAVAILABLE_STORAGE : UNREADABLE_STORAGE}</p>
      <p>Contact <SupportLink /> while signed in to this account. Support can look up your recent requests from your account.</p>
      {view.signIn && <SignInAgainNotice onSignIn={signIn} disabled={busy} />}
    </div>}
  </section>;
}

function ReviewForm({ review, rail, busy, onRail, onSubmit, onCancel }: {
  review: Readonly<EnterpriseSettlementReview>; rail: EnterpriseSettlementRail | null; busy: boolean;
  onRail: (rail: EnterpriseSettlementRail) => void; onSubmit: () => void; onCancel: () => void;
}) {
  return <div className="space-y-3 rounded-lg border border-gray-200 p-4">
    <h3 className="font-medium text-gray-900">{ENTERPRISE_REQUEST_LABEL}</h3>
    <dl className="space-y-1">
      <div className="flex justify-between gap-4"><dt>Listing</dt><dd className="text-right text-gray-900">{review.listing_label}</dd></div>
      {review.active_version_label !== null && <div className="flex justify-between gap-4"><dt>Active version</dt>
        <dd className="text-right text-gray-900">{review.active_version_label}</dd></div>}
      <div className="flex justify-between gap-4"><dt>Price</dt><dd className="text-right text-gray-900">{formatCents(review.price_cents)}</dd></div>
    </dl>
    <fieldset className="space-y-1" disabled={busy}>
      <legend className="font-medium text-gray-900">Payment preference</legend>
      {(Object.keys(RAIL_LABELS) as EnterpriseSettlementRail[]).map(value => <label key={value} className="flex items-center gap-2">
        <input type="radio" name="enterprise-settlement-rail" value={value} checked={rail === value} onChange={() => onRail(value)} />
        {RAIL_LABELS[value]}
      </label>)}
    </fieldset>
    <p>{ENTERPRISE_REVIEW_COPY}</p>
    <div className="flex gap-2">
      <button type="button" onClick={onSubmit} disabled={busy || !rail}
        className="flex-1 rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50">Submit request</button>
      <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg border border-gray-300 px-4 py-2.5 text-sm text-gray-700 disabled:opacity-50">Cancel</button>
    </div>
    {busy && <p role="status">Submitting your request…</p>}
  </div>;
}

/** The exact stored attempt; its key is for support and retry, never a receipt. */
function AttemptSummary({ attempt }: { attempt: EnterpriseSettlementAttempt }) {
  return <p>
    {RAIL_LABELS[attempt.rail]} · {formatCents(attempt.price_cents)}<br />
    Retry key (not a receipt): <span className="font-mono break-all">{attempt.idempotency_key}</span>
  </p>;
}

function SupportLink() {
  return <Link href="/support" prefetch={false} className="font-medium text-[#3F51B5] underline">ai.market support</Link>;
}

function NoticeLine({ notice, onSignIn }: { notice: Notice; onSignIn?: () => void }) {
  return <div className="space-y-2">
    <p role={notice.tone}>{notice.text}</p>
    {notice.signIn && <SignInAgainButton onSignIn={onSignIn} />}
  </div>;
}

function SignInAgainButton({ onSignIn, disabled }: { onSignIn?: () => void; disabled?: boolean }) {
  if (!onSignIn) return null;
  return <button type="button" onClick={onSignIn} disabled={disabled} className={SECONDARY}>Sign in again</button>;
}

/** Support only after a 401: a deliberate sign-in renews the session; nothing is sent again. */
function SignInAgainNotice({ onSignIn, disabled }: { onSignIn?: () => void; disabled?: boolean }) {
  return <>
    <p>{SESSION_SUPPORT}</p>
    <SignInAgainButton onSignIn={onSignIn} disabled={disabled} />
  </>;
}

/** The session or bearer needs renewing; only a deliberate sign-in can help. */
function needsSignIn(failure?: EnterpriseFailure): boolean {
  return failure === 'session' || failure === 'credential' || failure === 'account_mismatch';
}

const SECONDARY = 'w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50';

function alertNotice(text: string): Notice {
  return { text, tone: 'alert' };
}

/** A pre-intake refusal or failure: nothing is stored, a deliberate click may start over. */
function noticeFor(failure: EnterpriseFailure): Notice {
  switch (failure) {
    case 'credential': case 'session': case 'account_mismatch':
      return { text: NOTICES.signIn, tone: 'alert', signIn: true };
    case 'refused': return alertNotice(NOTICES.refused);
    case 'not_found': case 'listing_ineligible': case 'listing_changed': case 'disabled':
      return { text: NOTICES.unavailableListing, tone: 'status' };
    case 'throttled': return alertNotice(NOTICES.throttled);
    case 'unavailable': return alertNotice(NOTICES.serviceUnavailable);
    default: return alertNotice(NOTICES.generic);
  }
}

function ineligibleNotice(reason: 'eligible' | 'owner' | 'existing_order'): Notice {
  return { tone: 'status', text: reason === 'owner' ? NOTICES.owner : NOTICES.existingOrder };
}

function pendingCopy(failure?: EnterpriseFailure) {
  if (needsSignIn(failure)) return 'Your session needs to be renewed, so we couldn\'t confirm whether your request was recorded. Its details are kept in this tab. Sign in again, then retry the same request; it is not sent again unless you choose to.';
  if (failure === 'throttled') return 'Too many requests right now, so we couldn\'t confirm whether your request was recorded. Its details are kept in this tab. Wait a few minutes, then retry the same request.';
  if (failure === 'unavailable') return 'The service is temporarily unavailable, so we couldn\'t confirm whether your request was recorded. Its details are kept in this tab. Try the same request again later.';
  if (failure === undefined) return 'A request from this tab may not have been recorded. You can retry the same request; it is not sent again unless you choose to.';
  return "We couldn't confirm whether your request was recorded. You can retry the same request; retrying it never creates a second request.";
}

const UNREADABLE_STORAGE = "We can't read this tab's saved request details, so we can't tell whether a request was recorded. Please don't submit it again.";
const UNAVAILABLE_STORAGE = "This tab's saved request details can't be read right now, so a request can't be started or checked here. Nothing was sent. If you already sent one from this tab, please don't submit it again.";
const SESSION_SUPPORT = 'Your session also needs to be renewed. Sign in again before contacting support; nothing is sent again.';

function heldCopy(view: Extract<View, { kind: 'held' }>) {
  if (view.conflict) return 'This request conflicts with one already recorded, so nothing new was sent. Please don\'t submit it again.';
  if (view.notSent) return "Your retry wasn't sent, and we still can't confirm whether your earlier request was recorded. Please don't submit it again.";
  if (view.missing) return "This tab can no longer read this request's saved details, so it can't be retried here, and we can't confirm whether it was recorded. Please don't submit it again.";
  return "We can't confirm whether your request was recorded. Please don't submit it again.";
}

function storedView(stored: StoredEnterpriseAttempt): View {
  switch (stored.kind) {
    case 'none': return { kind: 'idle' };
    case 'pending': return { kind: 'pending', attempt: stored.attempt };
    case 'held': return { kind: 'held', attempt: stored.attempt };
    case 'unavailable': return { kind: 'uncertain', unavailable: true };
    default: return { kind: 'uncertain' };
  }
}

function showsAttempt(view: View, attempt: EnterpriseSettlementAttempt): boolean {
  return (view.kind === 'pending' || view.kind === 'held') && sameEnterpriseAttempt(view.attempt, attempt);
}

/**
 * The stored attempt after a send, for support or an explicit retry. With a
 * `known` attempt (one this tab showed), anything other than that exact attempt
 * keeps it support only with its key, never another attempt or a fresh start.
 */
function reread(scope: EnterpriseScope, conflict = false, known?: EnterpriseSettlementAttempt): View {
  const restored = restoreEnterpriseAttempt(scope);
  const stored: View = restored.kind === 'stored' ? storedView(restored.stored) : { kind: 'uncertain' };
  const view: View = known && !showsAttempt(stored, known) ? { kind: 'held', attempt: known, missing: true } : stored;
  if (view.kind === 'held' && conflict) return { ...view, conflict };
  // A stored attempt can no longer be read back: never treat that as nothing sent.
  return view.kind === 'idle' || view.kind === 'uncertain' ? { kind: 'uncertain' } : view;
}

/**
 * After an explicit retry of the `shown` attempt. Nothing here ever returns to
 * idle or a fresh confirmation, or shows a different attempt in its place.
 */
function retryView(outcome: EnterpriseOutcome, shown: EnterpriseSettlementAttempt, scope: EnterpriseScope): View {
  if (outcome.kind === 'not_sent') {
    // Refused locally for the session: keep the exact attempt and offer a
    // deliberate sign-in; it is compared again on the next explicit retry.
    // Any other refusal keeps it support only with its key.
    return needsSignIn(outcome.failure)
      ? { kind: 'pending', attempt: shown, failure: outcome.failure }
      : { kind: 'held', attempt: shown, notSent: true };
  }
  if (outcome.kind === 'stored') {
    // Nothing was sent: the shown attempt is gone, unreadable or replaced.
    const view = storedView(outcome.stored);
    return showsAttempt(view, shown) ? view : { kind: 'held', attempt: shown, missing: true };
  }
  return viewFor(outcome, scope, shown);
}

function viewFor(outcome: EnterpriseOutcome, scope: EnterpriseScope, known?: EnterpriseSettlementAttempt): View {
  switch (outcome.kind) {
    // Nothing was sent; the review is spent, so a deliberate click starts a fresh one.
    case 'not_sent': return { kind: 'idle', notice: outcome.failure === 'unavailable' ? alertNotice(NOTICES.notSent) : noticeFor(outcome.failure) };
    case 'not_eligible': return { kind: 'idle', notice: ineligibleNotice(outcome.reason) };
    case 'stored': return storedView(outcome.stored);
    // Only reached while the generation is live; a retired one is replaced before this.
    case 'stale': return reread(scope, false, known);
    case 'received': return { kind: 'received', reference: outcome.receipt.reference };
    case 'listing_changed':
      return outcome.cleared ? { kind: 'changed' } : reread(scope, false, known);
    case 'listing_ineligible':
      return outcome.cleared ? { kind: 'idle', notice: { tone: 'status', text: NOTICES.ineligible } } : reread(scope, false, known);
    case 'support': return reread(scope, outcome.failure === 'idempotency_conflict', known);
    case 'ambiguous': {
      const view = reread(scope, false, known);
      if (view.kind === 'pending' && outcome.retryable) {
        return { ...view, failure: outcome.failure, ...(outcome.retryAfter === undefined ? {} : { retryAfter: outcome.retryAfter }) };
      }
      // A 401 whose retry permission could not be restored, or whose record
      // cannot be read back, stays support only and still offers a sign-in.
      const signIn = needsSignIn(outcome.failure) ? { signIn: true } : {};
      if (view.kind === 'pending') return { kind: 'held', attempt: view.attempt, ...signIn };
      return view.kind === 'held' || view.kind === 'uncertain' ? { ...view, ...signIn } : view;
    }
  }
}

function formatCents(cents: number) {
  return `$${Math.floor(cents / 100).toLocaleString('en-US')}.${String(cents % 100).padStart(2, '0')} USD`;
}
