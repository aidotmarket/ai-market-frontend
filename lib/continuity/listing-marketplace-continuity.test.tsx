// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { StrictMode, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import * as authApi from '@/api/auth';
import { api } from '@/api/client';
import { ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import { SupportPrivateBoundary } from '@/components/SupportPrivateBoundary';
import { TermsVersionProvider } from '@/components/legal/VersionedTermsCopy';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { LISTING_TAB_FENCE } from './listing-admission-discovery';
import type { ListingReturnOperation } from './listing-admission-http';
import {
  createMarketplaceListingContinuity,
  peekMarketplaceListingContinuity,
  type MarketplaceListingContinuity,
} from './listing-marketplace-continuity';
import {
  clearListingPasswordSignupTransition,
  clearListingPasswordTwoFactorReturn,
  DEFAULT_LISTING_CLOCK_BOUNDS,
  LISTING_FLOW_GRANT_HEADER,
  LISTING_RETURN_ATTEMPT_HEADER,
  LISTING_RETURN_DESTINATION_HEADER,
  LISTING_RETURN_FLOW_HEADER,
  LISTING_RETURN_LISTING_HEADER,
  LISTING_REVOKED_FLOWS,
  LISTING_WRITER_JOURNAL,
  recordListingFlowRevoked,
} from './listing-password-auth';
import {
  LISTING_CHECKPOINT_ABANDON_PATH,
  LISTING_CHECKPOINT_DOCUMENT_PATH,
  LISTING_CHECKPOINT_EDIT_PATH,
  LISTING_CHECKPOINT_NAVIGATION_PATH,
  LISTING_FLOW_REVOKE_PATH,
  LISTING_RETURN_ADVANCE_PATH,
  LISTING_RETURN_HANDOFF_PATH,
  LISTING_RETURN_RECONCILE_PATH,
  LISTING_RETURN_RESOLVE_PATH,
  LISTING_RETURN_RESTORE_PATH,
  LISTING_RETURN_STREAM_PATH,
  type ListingPasswordMethod,
} from './listing-password-http';
import { LISTING_RETURN_JOURNAL } from './listing-return-journal';
import { openListingCheckpoint, type ListingAdmission } from './listing';

const router = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn(), push: vi.fn() }));
const writes = vi.hoisted(() => ({ createInquiry: vi.fn(), replyToConversation: vi.fn(), getConversation: vi.fn() }));

vi.mock('next/navigation', () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock('next/link', () => ({
  default: ({ onNavigate, prefetch: _prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => (
    <a
      {...props}
      onClick={event => {
        event.preventDefault();
        let allowed = true;
        onNavigate?.({ preventDefault: () => { allowed = false; } });
        if (allowed) router.link(props.href);
      }}
    />
  ),
}));
vi.mock('@/api/conversations', () => writes);
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn().mockResolvedValue(false) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/Providers', () => ({ Providers: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/Layout', () => ({ Layout: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/PendingProfileChanges', () => ({ PendingProfileChanges: () => null }));
vi.mock('@/components/allai/AllAIContext', () => ({
  AllAIProvider: ({ children }: { children: ReactNode }) => children,
  useAllAILocale: () => 'en',
  usePublicListingAllAI: () => {},
}));
vi.mock('@/components/allai/AllAIFab', () => ({ default: () => null }));
vi.mock('@/components/allai/AllAIPanel', () => ({ default: () => null }));

const marketOrigin = 'https://market.example.test';
const apiOrigin = 'https://api.example.test';
const listingId = '01234567-aaaa-bbbb-cccc-0123456789ab';
const flowId = '01234567-abcd-4abc-8abc-0123456789ab';
const visitId = 'aa'.repeat(32);
const credential = 'bb'.repeat(32);
const attemptId = 'c1'.repeat(32);
const buyerA = '8a954578-e959-4675-95fc-d808e07d5a31';
const buyerB = '9b954578-e959-4675-95fc-d808e07d5a32';
const destination = '/listings/alpha';
const loginHref = '/login?redirect=%2Flistings%2Falpha';
const registerHref = '/register?redirect=%2Flistings%2Falpha';
const copy = anonymousAllAIResources('en').listingRecovery;

function makeJwt(sub: string): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '');
  const payload = btoa(JSON.stringify({ sub, session_id: '00000000-0000-4000-8000-000000000099' })).replace(/=+$/, '');
  return `${header}.${payload}.sig`;
}

function setAuth(accountId: string | null, verified = true) {
  useAuthStore.setState({
    user: accountId ? ({ id: accountId, email_verified_at: verified ? '2026-12-21T10:00:00Z' : null } as User) : null,
    token: accountId ? makeJwt(accountId) : null,
    isAuthenticated: Boolean(accountId),
    isLoading: false,
    hydrated: true,
    pendingTwoFactor: null,
  });
}

function route(href: string) {
  history.replaceState(null, '', href);
}

function sseResponse(urlPath: string, events: string) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(events));
      controller.close();
    },
  });
  const res = new Response(body, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/event-stream; charset=utf-8',
    },
  });
  Object.defineProperty(res, 'url', { value: apiOrigin + urlPath });
  return res;
}

/** The event ID a seal carries under one writer epoch (the documented derivation, recomputed independently here). */
function sealEventId(sealId: string, epoch: number, revision: number): string {
  const digest = sha256(utf8ToBytes(`ai-market:listing-writer-event:v1:${sealId}:${epoch}:${revision}`));
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Independent in-memory copy of a Storage area, modelling a native tab clone's copied sessionStorage. */
function copyStorage(source: Storage): Storage {
  const items = new Map<string, string>();
  for (let i = 0; i < source.length; i++) {
    const name = source.key(i)!;
    items.set(name, source.getItem(name)!);
  }
  const copied = {
    get length() { return items.size; },
    clear: () => items.clear(),
    getItem: (name: string) => items.get(name) ?? null,
    key: (index: number) => [...items.keys()][index] ?? null,
    removeItem: (name: string) => { items.delete(name); },
    setItem: (name: string, value: string) => { items.set(name, String(value)); },
  };
  return copied as Storage;
}

function createServerHarness() {
  const startedAt = 1_000_000;
  const expiresAt = startedAt + 60_000;
  let monotonic = 0;
  let minimumRevision = 0;
  let boundAccountId: string | null = null;
  let handoffMethod: ListingPasswordMethod = 'password';
  let handoffAccountId = buyerA;
  let registrationReplacement = false;
  let returnEndpointsStatus: 'mounted' | 404 | 403 = 'mounted';
  let readbackRevision: number | undefined;
  /**
   * Models the optional `readbackAcceptedEventId` on /return/restore. ON by default, matching the paired backend
   * (ai-market-backend 1a5e2ed6, `bound_restore_metadata`); a small set of scenarios also runs with it off (older server).
   */
  let reportAcceptedEvent = true;
  let pendingStream: Promise<Response> | undefined;
  /** Queued replies for the bound /return/stream; with none queued it refuses with 403 unavailable. */
  const boundStreamReplies: Array<{ sse: string } | { status: number; payload: object }> = [];
  let nextStreamEvents = [
    'event: progress\ndata: {"type":"progress","stage":"working"}\n\n',
    'event: answer\ndata: {"type":"answer","outcome":"answer","locale":"en","text":"Verified schema answer."}\n\n',
    'event: usage\ndata: {"token_usage":{"total_tokens":12}}\n\n',
    'event: done\ndata: {"outcome":"answer"}\n\n',
  ].join('');
  /**
   * The return reservation, modelled on `grant.prepared` in the custody Lua
   * (ai-market-backend app/services/listing_browser_credentials.py): an applied anonymous acquisition or edit
   * cancels it, navigation needs it uncanceled with the accepted revision, and a new reservation must name the
   * current one as its predecessor.
   */
  let prepared: { id: string; navigation: string; revision: number; canceled: boolean } | null = null;
  const reservationIds = new Map<string, string>();
  const reservationLog: Array<{ action: 'prepare' | 'cancel'; requestId: string; previousAttemptId: string | null;
    result: string | number }> = [];
  /** Real attempt IDs hash the whole navigation; the first one keeps the historical fixture value. */
  const navigationKey = (op: ListingReturnOperation) => JSON.stringify([op.flowId, op.listingId, op.destination,
    op.requestId, op.previousAttemptId, op.entry, op.revision, op.selection]);
  const attemptFor = (op: ListingReturnOperation) => {
    const key = navigationKey(op);
    let id = reservationIds.get(key);
    if (!id) {
      id = reservationIds.size === 0 ? attemptId : (0xc1 + reservationIds.size).toString(16).repeat(32);
      reservationIds.set(key, id);
    }
    return id;
  };
  const pendingReturn = () => prepared !== null && !prepared.canceled;
  /** `invalidate_navigation()`: only while the grant is not bound to an account. */
  const invalidateNavigation = () => {
    if (boundAccountId) return;
    acceptedNavigationAttemptId = null;
    acceptedNavigationRevision = 0;
    if (prepared) prepared.canceled = true;
  };
  let anonymousSourceRetired = false;
  let flowRevoked = false;
  let writerEpoch = 0;
  let activeActivationId: string | null = null;
  let acceptedEditEventId: string | null = null;
  let acceptedEditRevision = 0;
  let acceptedNavigationAttemptId: string | null = null;
  let acceptedNavigationRevision = 0;
  const docBindings = new Map<string, string>();
  let internalDocCounter = 0;
  let custodyDocumentId: string | null = null;
  const documentRequests: Array<Record<string, unknown>> = [];
  const editRecords = new Map<string, {
    bound: boolean;
    activationId: string;
    epoch: number;
    previousEventId: string | null;
    previousRevision: number;
    nextRevision: number;
    previousAttemptId?: string | null;
    previousCanceled?: boolean;
  }>();
  type InjectedFault =
    | 'network'
    | 403
    | 500
    | Promise<Response>
    | ((execute: () => Promise<Response>, body: unknown) => Promise<Response>);
  const pendingFailures = new Map<string, Array<InjectedFault>>();
  const calls: Array<{ path: string; body?: unknown; headers?: HeadersInit }> = [];
  const scope = {
    kind: 'listing' as const,
    resourceId: listingId,
    destination,
    visitId,
    generation: '1',
    flowId,
  };
  const serverTime = () => startedAt + 500 + monotonic;

  const jsonNoStore = (urlPath: string, payload: object | null, status = payload ? 200 : 204) => {
    const res = new Response(payload ? JSON.stringify(payload) : null, {
      status,
      headers: {
        'Cache-Control': 'no-store',
        ...(payload && { 'Content-Type': 'application/json' }),
      },
    });
    Object.defineProperty(res, 'url', { value: apiOrigin + urlPath });
    return res;
  };

  const keyBytes = () => Array(32).fill(23);

  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const path = url.startsWith(apiOrigin) ? url.slice(apiOrigin.length) : url;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, headers: init?.headers });

    const executeNormal = async (): Promise<Response> => {
    if (returnEndpointsStatus !== 'mounted' && [
      LISTING_RETURN_HANDOFF_PATH,
      LISTING_RETURN_RECONCILE_PATH,
      LISTING_RETURN_RESTORE_PATH,
      LISTING_RETURN_ADVANCE_PATH,
      LISTING_RETURN_STREAM_PATH,
    ].includes(path)) {
      return jsonNoStore(
        path,
        returnEndpointsStatus === 404 ? { detail: 'Not Found' } : { error: 'unavailable' },
        returnEndpointsStatus,
      );
    }

    if (flowRevoked && path !== '/listing-continuity/clock' && path !== LISTING_FLOW_REVOKE_PATH) {
      return jsonNoStore(path, { error: 'unavailable' }, 403);
    }

    switch (path) {
      case '/listing-continuity/clock':
        return jsonNoStore(path, { serverTime: serverTime() });
      case '/listing-continuity/visit':
        return jsonNoStore(path, null, 204);
      case '/listing-continuity/checkpoint':
        return jsonNoStore(path, {
          operation: 'start',
          authorization: {
            status: 'active',
            scope,
            accountId: null,
            credential,
            sessionGeneration: '1',
            startedAt,
            expiresAt,
            minimumRevision: 0,
          },
          key: keyBytes(),
        });
      case LISTING_FLOW_REVOKE_PATH:
        flowRevoked = true;
        anonymousSourceRetired = true;
        return jsonNoStore(path, null, 204);
      case LISTING_CHECKPOINT_DOCUMENT_PATH: {
        // Writer epoch contract (lifecycle doc, "Writer epoch acquisition and fenced-writer recovery"):
        // field validation, then the five decision steps in order. stale/pending change no custody state.
        const docReq = body as Record<string, unknown>;
        const allowed = new Set(['flowId', 'listingId', 'destination', 'epoch', 'activationId', 'acceptedRevision', 'acceptedEventId', 'recover']);
        const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
        const recover = docReq.recover === true;
        const hasRevision = Object.hasOwn(docReq, 'acceptedRevision');
        const hasEventId = Object.hasOwn(docReq, 'acceptedEventId');
        const reqEpoch = docReq.epoch;
        const reqActivation = docReq.activationId;
        if (!Object.keys(docReq).every(k => allowed.has(k))
          || typeof reqEpoch !== 'number' || !Number.isSafeInteger(reqEpoch) || reqEpoch < 0 || reqEpoch >= 99_999_999_999_999
          || (reqActivation !== null && (typeof reqActivation !== 'string' || !uuid.test(reqActivation)))
          || (docReq.recover !== undefined && typeof docReq.recover !== 'boolean')
          || hasRevision !== hasEventId
          || (!hasRevision && !recover)
          || (hasRevision && (typeof docReq.acceptedRevision !== 'number' || !Number.isSafeInteger(docReq.acceptedRevision)
            || docReq.acceptedRevision < 0
            || (docReq.acceptedRevision === 0
              ? docReq.acceptedEventId !== null
              : typeof docReq.acceptedEventId !== 'string' || !uuid.test(docReq.acceptedEventId))))) {
          return jsonNoStore(path, { error: 'unavailable' }, 403);
        }
        documentRequests.push({ ...docReq, bound: boundAccountId !== null });
        const docKey = `${reqEpoch}:${reqActivation ?? ''}`;
        // A non-recover attempt records its internal document before the comparison; it stays inert unless custody names it.
        if (!recover && reqActivation !== null && !docBindings.has(docKey)) docBindings.set(docKey, `doc-${++internalDocCounter}`);
        const projection = () => ({
          currentEpoch: writerEpoch,
          acceptedRevision: acceptedEditRevision,
          acceptedEventId: acceptedEditEventId,
          serverTime: serverTime(),
        });
        // Step 1: already-applied activation.
        const boundDoc = reqActivation === null ? null : docBindings.get(docKey);
        if (writerEpoch === reqEpoch + 1 && boundDoc !== undefined && custodyDocumentId === boundDoc) {
          return jsonNoStore(path, { status: 'applied', epoch: writerEpoch, serverTime: serverTime() });
        }
        // Step 2: epoch mismatch.
        if (writerEpoch !== reqEpoch) return jsonNoStore(path, { status: 'stale', ...projection() });
        // Step 3: proof present and not the current accepted edit.
        if (hasRevision && (docReq.acceptedRevision !== acceptedEditRevision || docReq.acceptedEventId !== acceptedEditEventId)) {
          return jsonNoStore(path, { status: 'stale', ...projection() });
        }
        // Step 4: read-only resolution.
        if (recover) return jsonNoStore(path, { status: 'pending', ...projection() });
        // Step 5: acquire.
        writerEpoch += 1;
        custodyDocumentId = boundDoc ?? null;
        activeActivationId = reqActivation as string | null;
        invalidateNavigation();
        return jsonNoStore(path, { status: 'applied', epoch: writerEpoch, serverTime: serverTime() });
      }
      case LISTING_CHECKPOINT_EDIT_PATH: {
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        const editReq = body as {
          eventId: string;
          activationId: string;
          epoch: number;
          previousEventId: string | null;
          previousRevision: number;
          nextRevision: number;
          previousAttemptId?: string | null;
          previousCanceled?: boolean;
          recover?: boolean;
        };
        const explicitAttempt = Object.hasOwn(editReq, 'previousAttemptId');
        if (editReq.epoch !== writerEpoch || editReq.activationId !== activeActivationId) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        const existing = editRecords.get(editReq.eventId);
        if (existing) {
          if (existing.bound
            || existing.activationId !== editReq.activationId
            || existing.epoch !== editReq.epoch
            || existing.previousEventId !== editReq.previousEventId
            || existing.previousRevision !== editReq.previousRevision
            || existing.nextRevision !== editReq.nextRevision
            || (explicitAttempt && (existing.previousAttemptId !== (editReq.previousAttemptId ?? null)
              || existing.previousCanceled !== (editReq.previousCanceled ?? false)))) {
            return jsonNoStore(path, { error: 'unavailable' }, 403);
          }
          if (acceptedEditEventId === editReq.eventId && acceptedEditRevision === editReq.nextRevision) {
            return jsonNoStore(path, {
              status: 'applied',
              acceptedRevision: editReq.nextRevision,
              epoch: editReq.epoch,
              serverTime: serverTime(),
            });
          }
        }
        // Router: the lifecycle revision must satisfy previousRevision <= grant.revision < nextRevision.
        if (!existing && !(editReq.previousRevision <= minimumRevision && minimumRevision < editReq.nextRevision)) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        // The reservation predecessor is named explicitly, or taken from the live reservation on first record.
        const recordedAttempt = existing?.previousAttemptId
          ?? (explicitAttempt ? editReq.previousAttemptId ?? null : prepared?.id ?? null);
        const recordedCanceled = existing?.previousCanceled
          ?? (explicitAttempt ? editReq.previousCanceled ?? false : prepared?.canceled ?? false);
        if (editReq.previousRevision !== acceptedEditRevision || editReq.previousEventId !== acceptedEditEventId
          || recordedAttempt !== (prepared?.id ?? null) || recordedCanceled !== (prepared?.canceled ?? false)) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (editReq.recover === true) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        editRecords.set(editReq.eventId, {
          bound: false,
          activationId: editReq.activationId,
          epoch: editReq.epoch,
          previousEventId: editReq.previousEventId,
          previousRevision: editReq.previousRevision,
          nextRevision: editReq.nextRevision,
          previousAttemptId: recordedAttempt,
          previousCanceled: recordedCanceled,
        });
        acceptedEditEventId = editReq.eventId;
        acceptedEditRevision = editReq.nextRevision;
        minimumRevision = Math.max(minimumRevision, editReq.nextRevision);
        invalidateNavigation();
        if (prepared) prepared.revision = editReq.nextRevision;
        return jsonNoStore(path, {
          status: 'applied',
          acceptedRevision: editReq.nextRevision,
          epoch: editReq.epoch,
          serverTime: serverTime(),
        });
      }
      case LISTING_CHECKPOINT_NAVIGATION_PATH: {
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        const navReq = body as ListingReturnOperation & {
          activationId: string;
          epoch: number;
          acceptedEventId: string;
          recover?: boolean;
        };
        // Router: the named accepted event must be a recorded edit at the navigation revision, else denied.
        const namedEdit = editRecords.get(navReq.acceptedEventId);
        if (!namedEdit || namedEdit.nextRevision !== navReq.revision) {
          return jsonNoStore(path, { error: 'unavailable' }, 403);
        }
        const navId = attemptFor(navReq);
        if (navReq.epoch !== writerEpoch
          || navReq.activationId !== activeActivationId
          || boundAccountId !== null
          || !pendingReturn()
          || prepared!.id !== navId
          || prepared!.navigation !== navigationKey(navReq)
          || prepared!.revision <= 0
          || acceptedEditRevision !== prepared!.revision
          || navReq.acceptedEventId !== acceptedEditEventId) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (acceptedNavigationAttemptId !== null) {
          return acceptedNavigationAttemptId === prepared!.id
            ? jsonNoStore(path, {
              status: 'applied',
              attemptId: navId,
              acceptedRevision: navReq.revision,
              epoch: navReq.epoch,
              serverTime: serverTime(),
            })
            : jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (navReq.recover === true) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        acceptedNavigationAttemptId = navId;
        acceptedNavigationRevision = acceptedEditRevision;
        return jsonNoStore(path, {
          status: 'applied',
          attemptId: navId,
          acceptedRevision: navReq.revision,
          epoch: navReq.epoch,
          serverTime: serverTime(),
        });
      }
      case '/listing-continuity/revalidate':
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        return jsonNoStore(path, {
          authorization: {
            status: 'active',
            scope,
            accountId: null,
            credential,
            sessionGeneration: '1',
            startedAt,
            expiresAt,
            minimumRevision,
          },
          serverTime: serverTime(),
        });
      case '/listing-continuity/restore':
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        return jsonNoStore(path, {
          operation: 'restore',
          authorization: {
            status: 'active',
            scope,
            accountId: null,
            credential,
            sessionGeneration: '1',
            startedAt,
            expiresAt,
            minimumRevision,
          },
          serverTime: serverTime(),
          key: keyBytes(),
        });
      case '/listing-continuity/stream':
        // `turn_begin` refuses while a reservation is pending or an attempt exists.
        if (anonymousSourceRetired || pendingReturn()) return jsonNoStore(path, { error: 'unavailable' }, 403);
        if (pendingStream) {
          const held = pendingStream;
          pendingStream = undefined;
          return held;
        }
        return sseResponse(path, nextStreamEvents);
      case '/listing-continuity/return/prepare':
      case '/listing-continuity/return/cancel': {
        // `return_prepare` / `return_cancel` in the custody Lua.
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        const op = body as ListingReturnOperation;
        const cancel = path.endsWith('/cancel');
        const id = attemptFor(op);
        const navigation = navigationKey(op);
        const refuse = () => {
          reservationLog.push({ action: cancel ? 'cancel' : 'prepare', requestId: op.requestId,
            previousAttemptId: op.previousAttemptId, result: 403 });
          return jsonNoStore(path, { error: 'unavailable' }, 403);
        };
        const reply = () => {
          reservationLog.push({ action: cancel ? 'cancel' : 'prepare', requestId: op.requestId,
            previousAttemptId: op.previousAttemptId, result: id });
          return jsonNoStore(path, { attemptId: id, expiresAt: expiresAt - 5_000 });
        };
        if (prepared && prepared.id === id) {
          if (prepared.navigation !== navigation) return refuse();
          if (cancel) {
            prepared.canceled = true;
            acceptedNavigationAttemptId = null;
            acceptedNavigationRevision = 0;
            return reply();
          }
          return pendingReturn() ? reply() : refuse();
        }
        if ((op.previousAttemptId ?? '') !== (prepared?.id ?? '') || op.revision < minimumRevision) return refuse();
        if (!cancel && op.revision <= 0) return refuse();
        if (!cancel) minimumRevision = op.revision;
        prepared = { id, navigation, revision: minimumRevision, canceled: cancel };
        acceptedNavigationAttemptId = null;
        acceptedNavigationRevision = 0;
        return reply();
      }
      case LISTING_RETURN_RESOLVE_PATH: {
        // `return_resolve` in the delivery mount Lua.
        const op = body as ListingReturnOperation;
        const id = attemptFor(op);
        let status: string;
        if (prepared && prepared.id === id) {
          status = prepared.navigation !== navigationKey(op) ? 'denied' : prepared.canceled ? 'stale' : 'applied';
        } else {
          status = (op.previousAttemptId ?? '') === (prepared?.id ?? '') ? 'never-sent' : 'stale';
        }
        return jsonNoStore(path, { status });
      }
      case LISTING_RETURN_HANDOFF_PATH:
      case LISTING_RETURN_RECONCILE_PATH: {
        const selected = (body as { attemptId?: string }).attemptId;
        if (boundAccountId === null && (acceptedNavigationAttemptId === null || selected !== acceptedNavigationAttemptId
          || prepared?.id !== selected || acceptedNavigationRevision !== prepared.revision)) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        boundAccountId = handoffAccountId;
        anonymousSourceRetired = true;
        return jsonNoStore(path, {
          status: 'completed',
          attemptId: selected,
          accountId: handoffAccountId,
          method: handoffMethod,
          checkpointRevision: prepared!.revision,
          attemptGeneration: 1,
          serverTime: serverTime(),
          ...(registrationReplacement && { registrationReplacement: true }),
        });
      }
      case LISTING_RETURN_RESTORE_PATH:
        return jsonNoStore(path, {
          operation: 'restore',
          authorization: {
            status: 'active',
            scope,
            accountId: boundAccountId ?? handoffAccountId,
            credential,
            sessionGeneration: 'auth-gen-1',
            startedAt,
            expiresAt,
            minimumRevision,
          },
          serverTime: serverTime(),
          key: keyBytes(),
          ...(readbackRevision !== undefined && { readbackRevision }),
          ...(reportAcceptedEvent && acceptedEditEventId !== null
            && acceptedEditRevision === (readbackRevision ?? minimumRevision) && { readbackAcceptedEventId: acceptedEditEventId }),
        });
      case LISTING_RETURN_ADVANCE_PATH: {
        const advance = body as {
          flowId?: string;
          listingId?: string;
          destination?: string;
          attemptId?: string;
          eventId?: string;
          activationId?: string;
          epoch?: number;
          previousEventId?: string;
          previousRevision?: number;
          nextRevision?: number;
          recover?: boolean;
        };
        if (!advance.eventId || !advance.activationId || typeof advance.epoch !== 'number'
          || !advance.previousEventId || typeof advance.previousRevision !== 'number'
          || typeof advance.nextRevision !== 'number') {
          return jsonNoStore(path, { error: 'unavailable' }, 403);
        }
        if (advance.epoch !== writerEpoch || advance.activationId !== activeActivationId) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        const existing = editRecords.get(advance.eventId);
        if (existing) {
          if (!existing.bound
            || existing.activationId !== advance.activationId
            || existing.epoch !== advance.epoch
            || existing.previousEventId !== advance.previousEventId
            || existing.previousRevision !== advance.previousRevision
            || existing.nextRevision !== advance.nextRevision) {
            return jsonNoStore(path, { error: 'unavailable' }, 403);
          }
          if (acceptedEditEventId === advance.eventId && acceptedEditRevision === advance.nextRevision) {
            return jsonNoStore(path, {
              status: 'applied',
              acceptedRevision: advance.nextRevision,
              epoch: advance.epoch,
              serverTime: serverTime(),
            });
          }
        }
        if (advance.previousRevision !== acceptedEditRevision || advance.previousEventId !== acceptedEditEventId) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (advance.recover === true) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        editRecords.set(advance.eventId, {
          bound: true,
          activationId: advance.activationId,
          epoch: advance.epoch,
          previousEventId: advance.previousEventId,
          previousRevision: advance.previousRevision,
          nextRevision: advance.nextRevision,
        });
        acceptedEditEventId = advance.eventId;
        acceptedEditRevision = advance.nextRevision;
        minimumRevision = Math.max(minimumRevision, advance.nextRevision);
        if (minimumRevision > (prepared?.revision ?? 0)) {
          readbackRevision = minimumRevision;
        }
        return jsonNoStore(path, {
          status: 'applied',
          acceptedRevision: advance.nextRevision,
          epoch: advance.epoch,
          serverTime: serverTime(),
        });
      }
      case LISTING_RETURN_STREAM_PATH: {
        const reply = boundStreamReplies.shift();
        if (!reply) return jsonNoStore(path, { error: 'unavailable' }, 403);
        if ('payload' in reply) return jsonNoStore(path, reply.payload, reply.status);
        const res = new Response(reply.sse, {
          status: 200,
          headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
        Object.defineProperty(res, 'url', { value: apiOrigin + path });
        return res;
      }
      default:
        return jsonNoStore(path, { detail: 'Not Found' }, 404);
    }
    };

    const injected = pendingFailures.get(path);
    if (injected && injected.length > 0) {
      const nextFault = injected.shift()!;
      if (nextFault === 'network') throw new Error(`Synthetic lost reply on ${path}`);
      if (typeof nextFault === 'number') {
        return jsonNoStore(path, { error: 'unavailable' }, nextFault);
      }
      if (typeof nextFault === 'function') {
        return await nextFault(executeNormal, body);
      }
      return await nextFault;
    }

    return await executeNormal();
  });

  let uuidCounter = 0;
  const createdContinuities: MarketplaceListingContinuity[] = [];

  function makeDocumentContinuity(storage: Storage = sessionStorage, clockBounds = DEFAULT_LISTING_CLOCK_BOUNDS) {
    const doc = document.implementation.createHTMLDocument();
    const reload = vi.fn();
    const proxyLocation = Object.defineProperties({}, {
      origin: { get: () => window.location.origin },
      pathname: { get: () => window.location.pathname },
      search: { get: () => window.location.search },
      hash: { get: () => window.location.hash },
      href: { get: () => window.location.href },
      reload: { value: reload },
    });
    const win = Object.assign(new EventTarget(), {
      document: doc,
      location: proxyLocation,
      fetch: fetcher,
      sessionStorage: storage,
      localStorage,
      Date: { now: () => 1_700_000_000_000 + monotonic },
      performance: { now: () => monotonic },
      crypto: { randomUUID: () => `01234567-abcd-4abc-8abc-${String(++uuidCounter).padStart(12, '0')}` },
      navigator: { locks: { request: (_name: string, work: () => Promise<unknown>) => work() } },
    });
    Object.defineProperties(doc, {
      defaultView: { value: win },
      visibilityState: { get: () => document.visibilityState },
    });
    const continuity = createMarketplaceListingContinuity(doc, {
      deployment: {
        marketplaceOrigin: marketOrigin,
        apiOrigin,
        clock: clockBounds,
      },
      originDocument: document,
    });
    createdContinuities.push(continuity);
    return { doc, win, reload, continuity };
  }

  return {
    fetcher,
    calls,
    makeDocumentContinuity,
    disposeAll: () => createdContinuities.forEach(c => c.dispose()),
    setStreamEvents: (events: string) => { nextStreamEvents = events; },
    holdNextStream: (promise: Promise<Response>) => { pendingStream = promise; },
    queueBoundStream: (...replies: Array<{ sse: string } | { status: number; payload: object }>) => {
      boundStreamReplies.push(...replies);
    },
    /** The SSE frames of a complete verified answer, as the anonymous stream default. */
    answerFrames: () => nextStreamEvents,
    setHandoff: (opts: {
      accountId?: string;
      method?: ListingPasswordMethod;
      registrationReplacement?: boolean;
    }) => {
      if (opts.accountId !== undefined) handoffAccountId = opts.accountId;
      if (opts.method !== undefined) handoffMethod = opts.method;
      if (opts.registrationReplacement !== undefined) registrationReplacement = opts.registrationReplacement;
    },
    setReturnEndpointsStatus: (status: 'mounted' | 404 | 403) => { returnEndpointsStatus = status; },
    setMinimumRevision: (rev: number) => { minimumRevision = rev; },
    setReadbackRevision: (rev: number | undefined) => { readbackRevision = rev; },
    setReportAcceptedEvent: (report: boolean) => { reportAcceptedEvent = report; },
    injectFailure: (path: string, fault: InjectedFault) => {
      const list = pendingFailures.get(path) ?? [];
      list.push(fault);
      pendingFailures.set(path, list);
    },
    isAnonymousSourceRetired: () => anonymousSourceRetired,
    isFlowRevoked: () => flowRevoked,
    advanceTime: (ms: number) => { monotonic += ms; },
    getAcceptedEditRevision: () => acceptedEditRevision,
    getMinimumRevision: () => minimumRevision,
    getWriterEpoch: () => writerEpoch,
    getAcceptedEditEventId: () => acceptedEditEventId,
    getNavigation: () => ({ attemptId: acceptedNavigationAttemptId, revision: acceptedNavigationRevision }),
    getReservation: () => (prepared ? { id: prepared.id, revision: prepared.revision, canceled: prepared.canceled } : null),
    /** Another tab's applied acquisition that names the current accepted edit (Lua step 5, unbound grant). */
    foreignAcquire: () => {
      writerEpoch += 1;
      custodyDocumentId = `foreign-doc-${writerEpoch}`;
      activeActivationId = `0f0f0f0f-0000-4000-8000-${String(writerEpoch).padStart(12, '0')}`;
      invalidateNavigation();
    },
    /** Another tab acquires and its edit is accepted at the next revision (Lua steps for document then edit). */
    foreignEdit: () => {
      writerEpoch += 1;
      custodyDocumentId = `foreign-doc-${writerEpoch}`;
      activeActivationId = `0f0f0f0f-0000-4000-8000-${String(writerEpoch).padStart(12, '0')}`;
      invalidateNavigation();
      const eventId = `0e0e0e0e-0000-4000-8000-${String(acceptedEditRevision + 1).padStart(12, '0')}`;
      editRecords.set(eventId, {
        bound: false, activationId: activeActivationId, epoch: writerEpoch, previousEventId: acceptedEditEventId,
        previousRevision: acceptedEditRevision, nextRevision: acceptedEditRevision + 1,
        previousAttemptId: prepared?.id ?? null, previousCanceled: true,
      });
      acceptedEditEventId = eventId;
      acceptedEditRevision += 1;
      minimumRevision = Math.max(minimumRevision, acceptedEditRevision);
      if (prepared) prepared.revision = acceptedEditRevision;
    },
    /**
     * Another signed-in tab of the same flow acquires (naming the current accepted edit) and advances with different
     * text at the next revision: the bound custody path (document then /return/advance). The handoff attempt and its
     * reservation are unchanged, as in the Lua once the grant is bound.
     */
    foreignBoundEdit: () => {
      writerEpoch += 1;
      custodyDocumentId = `foreign-doc-${writerEpoch}`;
      activeActivationId = `0f0f0f0f-0000-4000-8000-${String(writerEpoch).padStart(12, '0')}`;
      const eventId = `0b0b0b0b-0000-4000-8000-${String(acceptedEditRevision + 1).padStart(12, '0')}`;
      editRecords.set(eventId, {
        bound: true, activationId: activeActivationId, epoch: writerEpoch, previousEventId: acceptedEditEventId,
        previousRevision: acceptedEditRevision, nextRevision: acceptedEditRevision + 1,
      });
      acceptedEditEventId = eventId;
      acceptedEditRevision += 1;
      minimumRevision = Math.max(minimumRevision, acceptedEditRevision);
      if (minimumRevision > (prepared?.revision ?? 0)) readbackRevision = minimumRevision;
    },
    reservationLog,
    getCustody: () => ({
      epoch: writerEpoch,
      activationId: activeActivationId,
      documentId: custodyDocumentId,
      acceptedRevision: acceptedEditRevision,
      acceptedEventId: acceptedEditEventId,
      navigationAttemptId: acceptedNavigationAttemptId,
      navigationRevision: acceptedNavigationRevision,
    }),
    documentRequests,
  };
}

function renderMarketplaceSurface(continuity?: MarketplaceListingContinuity, key = 'surface') {
  const props = continuity
    ? {
        listingAdmissionProvider: continuity.admissionProvider,
        listingReturnAdapter: continuity.returnAdapter,
      }
    : {};
  return (
    <StrictMode>
      <SupportPrivateBoundary {...props}>
        {location.pathname === '/login' ? (
          <LoginForm />
        ) : location.pathname === '/register' ? (
          <TermsVersionProvider initialVersion="1.2">
            <RegisterForm />
          </TermsVersionProvider>
        ) : location.pathname === '/support/mailbox-account' ? (
          <main>Private mailbox view</main>
        ) : (
          <ListingInquiry
            key={key}
            listingId={listingId}
            listingSlug="alpha"
            listingTitle="Alpha Dataset"
            showSample={false}
            schemaHref="#listing-schema"
          />
        )}
      </SupportPrivateBoundary>
    </StrictMode>
  );
}

const editQuestion = (value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value } });
const currentQuestion = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).value;

const originalHydrate = useAuthStore.getState().hydrate;
const originalRefreshAuth = useAuthStore.getState().refreshAuth;
const originalApiAdapter = api.defaults.adapter;
let originalLocks: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  api.defaults.adapter = originalApiAdapter;
  sessionStorage.clear();
  localStorage.clear();
  route(destination);
  useAuthStore.setState({ hydrate: originalHydrate, refreshAuth: originalRefreshAuth });
  setAuth(null);
  originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, work: () => Promise<unknown>) => work() },
  });
});

afterEach(() => {
  cleanup();
  peekMarketplaceListingContinuity(document)?.dispose();
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  api.defaults.adapter = originalApiAdapter;
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('listing-marketplace-continuity return adapter, document owner and flag-off parity', () => {
  it('renders the flag-off path unchanged with zero continuity mounts, storage access or network calls', async () => {
    const fetcher = vi.fn<typeof fetch>(() => {
      throw new Error('Unexpected fetch while flags are OFF');
    });
    vi.stubGlobal('fetch', fetcher);
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    const baseline = render(
      <ListingInquiry
        listingId={listingId}
        listingSlug="alpha"
        listingTitle="Alpha Dataset"
        showSample={false}
        schemaHref="#listing-schema"
      />,
    );
    const baselineHtml = baseline.container.innerHTML;
    baseline.unmount();
    getItemSpy.mockClear();
    setItemSpy.mockClear();

    const wrapped = render(renderMarketplaceSurface());
    await act(async () => {});

    expect(wrapped.container.innerHTML).toBe(baselineHtml);
    expect(peekMarketplaceListingContinuity(document)).toBeUndefined();
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    expect(textarea.readOnly).toBe(false);
    for (const line of [copy.qaUnavailable, copy.qaUnavailableWithText, copy.qaEnded, copy.qaEndedWithDraft]) expect(screen.queryByText(line)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('stays dormant on private mailbox routes and fails closed when deployment origins are missing or non-HTTPS', async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    // Private mailbox creates nothing and mounts neither provider.
    route('/support/mailbox-account');
    const view = render(renderMarketplaceSurface());
    await act(async () => {});
    expect(screen.getByText('Private mailbox view')).toBeTruthy();
    expect(peekMarketplaceListingContinuity(document)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    view.unmount();

    // Insecure origin configuration fails closed without network requests.
    route(destination);
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://market.example.test');
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    const doc = document.implementation.createHTMLDocument();
    Object.defineProperties(doc, {
      defaultView: { value: window },
      visibilityState: { get: () => document.visibilityState },
    });
    const incapable = createMarketplaceListingContinuity(doc, { originDocument: document });
    render(renderMarketplaceSurface(incapable));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    expect(textarea.readOnly).toBe(true);
    expect(screen.getByText(copy.qaUnavailable)).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    incapable.dispose();
  });

  it('offers fresh signed-in questions with no tab grant and fences an unresolved journal', async () => {
    const server = createServerHarness();
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    setAuth(buyerA);
    const { continuity } = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(continuity));
    await screen.findByRole('button', { name: copy.askAllAI });
    editQuestion('Which fields are included?');
    expect(screen.getByRole('button', { name: copy.sendSeller })).toBeTruthy();
    expect(server.calls).toEqual([]);
    expect(sessionStorage.getItem(LISTING_TAB_FENCE)).toBeNull();
    act(() => setAuth(buyerB));
    expect(currentQuestion()).toBe('');
    sessionStorage.setItem(LISTING_RETURN_JOURNAL, 'unresolved');
    view.rerender(renderMarketplaceSurface(continuity, 'unresolved'));
    expect(await screen.findByText(copy.qaUnavailable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.askAllAI })).toBeNull();
    server.disposeAll();
  });

  it('keeps the first listing sealed while a second listing gets an empty ordinary question box', async () => {
    const server = createServerHarness();
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    const { continuity } = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(continuity));
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(field.readOnly).toBe(false));
    editQuestion('Private question for alpha');
    await screen.findByRole('button', { name: copy.askAllAI });
    const envelope = sessionStorage.getItem('ai-market:continuity:' + flowId);
    expect(envelope).toBeTruthy();
    route('/listings/beta');
    view.rerender(<SupportPrivateBoundary listingAdmissionProvider={continuity.admissionProvider}
      listingReturnAdapter={continuity.returnAdapter}>
      <ListingInquiry listingId={buyerA} listingSlug="beta" listingTitle="Beta" showSample={false} />
    </SupportPrivateBoundary>);
    await screen.findByRole('button', { name: copy.askAllAI });
    expect(currentQuestion()).toBe('');
    editQuestion('Question for beta');
    expect(screen.getByRole('button', { name: copy.askSeller })).toBeTruthy();
    expect(sessionStorage.getItem('ai-market:continuity:' + flowId)).toBe(envelope);
    server.disposeAll();
  });

  it.each(['/listing-continuity/visit', '/listing-continuity/checkpoint'])(
    'keeps this tab’s first edit usable after %s refuses it, without sending automatically', async path => {
      const server = createServerHarness();
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      server.injectFailure(path, 403);
      const { continuity } = server.makeDocumentContinuity();
      render(renderMarketplaceSurface(continuity));
      const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      await waitFor(() => expect(field.readOnly).toBe(false));
      editQuestion('Can I see the schema?');
      expect((await screen.findByRole<HTMLButtonElement>('button', { name: copy.askAllAI })).disabled).toBe(false);
      expect(currentQuestion()).toBe('Can I see the schema?');
      expect(screen.getByText(copy.qaUnavailableWithText)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
      expect(screen.getByRole('link', { name: copy.sellerSignIn })).toBeTruthy();
      expect(writes.createInquiry).not.toHaveBeenCalled();
      expect(server.calls.some(c => c.path.endsWith('/stream'))).toBe(false);
      expect(sessionStorage.getItem('ai-market:continuity:' + flowId)).toBeNull();
      server.disposeAll();
    },
  );

  it('wires both FE providers automatically in SupportPrivateBoundary when enabled', async () => {
    const server = createServerHarness();
    vi.stubGlobal('fetch', server.fetcher);
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    render(renderMarketplaceSurface());
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    expect(peekMarketplaceListingContinuity(document)).toBeDefined();

    editQuestion('Does default SupportPrivateBoundary seal this draft?');
    expect(await screen.findByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    expect(currentQuestion()).toBe('Does default SupportPrivateBoundary seal this draft?');
    expect(server.calls.map(c => c.path)).toEqual([
      '/listing-continuity/clock',
      '/listing-continuity/visit',
      '/listing-continuity/checkpoint',
      '/listing-continuity/revalidate',
      LISTING_CHECKPOINT_DOCUMENT_PATH,
      LISTING_CHECKPOINT_EDIT_PATH,
    ]);
    peekMarketplaceListingContinuity(document)?.dispose();
  });

  it('restores ordered Q&A and interrupted pending turns across same-tab reload while keeping password return disabled when password flag is OFF', async () => {
    const server = createServerHarness();
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'false');

    const firstDoc = server.makeDocumentContinuity();
    let view = render(renderMarketplaceSurface(firstDoc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('First answered question?');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    await screen.findByText('Verified schema answer.');

    // Password return flag is OFF: choosing seller and clicking Sign in refuses prepare and shows unavailable notice.
    editQuestion('Draft before disabled auth');
    fireEvent.click(screen.getAllByRole('button', { name: copy.askSeller }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    expect(screen.getByText(copy.sellerAuthUnavailable)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    expect(server.calls.some(c => c.path === '/listing-continuity/return/prepare')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: copy.cancel }));

    // Begin a second turn that stays in-flight across immediate reload.
    let releasePending!: (res: Response) => void;
    server.holdNextStream(new Promise<Response>(resolve => { releasePending = resolve; }));
    editQuestion('Interrupted second question?');
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    expect(await screen.findByText('Checking public information…')).toBeTruthy();
    editQuestion('Unsent draft before reload');

    // Simulate same-tab reload into a fresh document owner.
    view.unmount();
    firstDoc.continuity.dispose();
    advanceAuthSessionOwner(false);

    const reloadedDoc = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(reloadedDoc.continuity, 'reloaded'));
    const list = await screen.findByRole('list', { name: 'Private listing Q&A' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('First answered question?');
    expect(items[0].textContent).toContain('Verified schema answer.');
    expect(items[1].textContent).toContain('Interrupted second question?');
    expect(items[1].textContent).toContain('allAI did not finish answering this question.');
    expect(currentQuestion()).toBe('Unsent draft before reload');
    expect(writes.createInquiry).not.toHaveBeenCalled();

    // BFCache persisted pageshow retires live authority and triggers one reload when visible.
    await act(async () => {
      const persistedShow = new Event('pageshow') as PageTransitionEvent;
      Object.defineProperty(persistedShow, 'persisted', { value: true });
      reloadedDoc.win.dispatchEvent(persistedShow);
    });
    expect(reloadedDoc.continuity.admissionProvider.requiresFreshDocument?.()).toBe(true);
    expect(reloadedDoc.reload).toHaveBeenCalledTimes(1);

    releasePending(sseResponse('/listing-continuity/stream', ''));
    view.unmount();
    server.disposeAll();
  });

  it.each(['password', 'password-2fa'] as const)(
    'completes %s return end-to-end with external ordering, disarmed restore and post-handoff reload floor checks',
    async method => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method });
      server.setStreamEvents([
        'event: progress\ndata: {"type":"progress","stage":"working"}\n\n',
        'event: safe_failure\ndata: {"type":"safe_failure","outcome":"no_matches","locale":"en","text":"No public match."}\n\n',
        'event: done\ndata: {"outcome":"no_matches"}\n\n',
      ].join(''));
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

      const doc1 = server.makeDocumentContinuity();
      let view = render(renderMarketplaceSurface(doc1.continuity));
      const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      await waitFor(() => expect(textarea.readOnly).toBe(false));

      editQuestion('Which regions are covered in v2?');
      await screen.findByRole('button', { name: 'Ask allAI' });
      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
      const list = await screen.findByRole('list', { name: 'Private listing Q&A' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);

      editQuestion('Independent unsent draft');
      fireEvent.click(within(list).getByRole('button', { name: copy.askSeller }));
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

      route(loginHref);
      view.rerender(renderMarketplaceSurface(doc1.continuity));
      const tokenResponse = { access_token: makeJwt(buyerA), token_type: 'bearer' };
      vi.spyOn(authApi, 'getMe').mockResolvedValue({ id: buyerA, email_verified_at: '2026-12-21T10:00:00Z' } as User);
      const loginSpy = vi.spyOn(authApi, 'login').mockResolvedValue(
        method === 'password-2fa'
          ? { requires_2fa: true, pre_auth_token: 'pre-auth-1', expires_in: 300 }
          : tokenResponse,
      );
      const verify2FASpy = vi.spyOn(authApi, 'verify2FALogin').mockResolvedValue(tokenResponse);

      fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'buyer@example.test' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-pass-1' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
      });
      expect(loginSpy).toHaveBeenCalledExactlyOnceWith({
        email: 'buyer@example.test',
        password: 'test-pass-1',
      });

      if (method === 'password-2fa') {
        expect(router.replace).not.toHaveBeenCalled();
        fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '123456' } });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
        });
        expect(verify2FASpy).toHaveBeenCalledExactlyOnceWith('pre-auth-1', '123456');
      }

      expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
      route(destination);
      view.rerender(renderMarketplaceSurface(doc1.continuity));

      // Verify restored ordered turn, independent draft, disarmed seller selection, and external ordering.
      await waitFor(() => expect(currentQuestion()).toBe('Independent unsent draft'));
      expect(screen.getByRole('list', { name: 'Private listing Q&A' }).textContent).toContain('Which regions are covered in v2?');
      expect(screen.getByText(copy.sellerDraft)).toBeTruthy();
      expect(writes.createInquiry).not.toHaveBeenCalled();

      const returnCalls = server.calls
        .map(c => c.path)
        .filter(p => p.startsWith('/listing-continuity/return/'));
      expect(returnCalls).toEqual([
        '/listing-continuity/return/prepare',
        LISTING_RETURN_HANDOFF_PATH,
        LISTING_RETURN_RESTORE_PATH,
        LISTING_RETURN_ADVANCE_PATH,
      ]);

      // Subsequent focus revalidates via reconcile (not handoff) and preserves post-auth edits.
      editQuestion('Edited after authenticated handoff');
      await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
      await waitFor(() =>
        expect(server.calls.some(c => c.path === LISTING_RETURN_RECONCILE_PATH)).toBe(true),
      );
      expect(currentQuestion()).toBe('Edited after authenticated handoff');
      expect(writes.createInquiry).not.toHaveBeenCalled();

      // Same-tab reload after bound edits requires server-approved revision floor.
      const latestAdvance = [...server.calls].reverse().find(c => c.path === LISTING_RETURN_ADVANCE_PATH)
        ?.body as { nextRevision: number } | undefined;
      expect(latestAdvance?.nextRevision).toBeGreaterThan(0);
      const approvedRevision = latestAdvance!.nextRevision;

      view.unmount();
      doc1.continuity.dispose();
      advanceAuthSessionOwner(false);

      // Unapproved stale server revision floor withholds private data on replacement.
      server.setMinimumRevision(approvedRevision - 1);
      server.setReadbackRevision(approvedRevision - 1);
      const staleReloadDoc = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(staleReloadDoc.continuity, 'stale-reload'));
      await act(async () => {});
      expect(currentQuestion()).toBe('');
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
      view.unmount();
      staleReloadDoc.continuity.dispose();

      // Server-approved revision floor restores full bound checkpoint disarmed.
      server.setMinimumRevision(approvedRevision);
      server.setReadbackRevision(approvedRevision);
      advanceAuthSessionOwner(false);
      const validReloadDoc = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(validReloadDoc.continuity, 'valid-reload'));
      await waitFor(() => expect(currentQuestion()).toBe('Edited after authenticated handoff'));
      expect(screen.getByRole('list', { name: 'Private listing Q&A' }).textContent).toContain('Which regions are covered in v2?');
      expect(writes.createInquiry).not.toHaveBeenCalled();

      view.unmount();
      server.disposeAll();
    },
  );

  it('resumes mounted and replacement registration documents after verified sign-in and refuses wrong-account sessions', async () => {
    const server = createServerHarness();
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc1 = server.makeDocumentContinuity();
    let view = render(renderMarketplaceSurface(doc1.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Registration handoff question?');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignUp }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(registerHref));

    route(registerHref);
    view.rerender(renderMarketplaceSurface(doc1.continuity));

    const registerSpy = vi.spyOn(authApi, 'register').mockResolvedValue({
      id: buyerA,
      email: 'newbuyer@example.test',
      email_verified_at: null,
    } as User);
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'newbuyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });
    expect(registerSpy).toHaveBeenCalledOnce();
    expect(screen.getByText(/We sent a verification link/)).toBeTruthy();

    // Unverified session stays pending on /register with zero navigation or disclosure.
    server.setHandoff({ accountId: buyerA, method: 'verified-email-sign-in', registrationReplacement: true });
    const hydrateSpy = vi.fn(async () => {
      setAuth(buyerA, true);
    });
    useAuthStore.setState({ hydrate: hydrateSpy });
    await act(async () => {
      doc1.win.dispatchEvent(new FocusEvent('focus'));
      window.dispatchEvent(new FocusEvent('focus'));
    });
    expect(hydrateSpy).toHaveBeenCalledOnce();
    await waitFor(() => expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination));

    // Replacement document on /register after fresh verified sign-in as correlated account buyerA.
    router.replace.mockClear();
    view.unmount();
    doc1.continuity.dispose();
    advanceAuthSessionOwner(false);
    setAuth(buyerA, true);

    const replacementRegDoc = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(replacementRegDoc.continuity, 'reg-replacement'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination));

    route(destination);
    await act(async () => {
      view.rerender(renderMarketplaceSurface(replacementRegDoc.continuity, 'landed'));
    });
    await waitFor(() => expect(currentQuestion()).toBe('Registration handoff question?'));
    expect(screen.getByText(copy.sellerDraft)).toBeTruthy();
    expect(writes.createInquiry).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });

  it('refuses wrong-account sessions on registration return with zero disclosure or navigation', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'verified-email-sign-in', registrationReplacement: true });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Confidential signup question');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignUp }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(registerHref));

    route(registerHref);
    view.rerender(renderMarketplaceSurface(doc.continuity));
    await screen.findByRole('heading', { name: 'Create your account' });

    await act(async () => { setAuth(buyerB, true); });
    await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
    await waitFor(() =>
      expect(server.calls.some(c => c.path === LISTING_RETURN_HANDOFF_PATH)).toBe(true),
    );
    expect(router.replace).not.toHaveBeenCalled();
    expect(server.calls.some(c => c.path === LISTING_RETURN_RESTORE_PATH)).toBe(false);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    view.unmount();
    server.disposeAll();
  });

  it('fails closed when parallel BE return endpoints are unmounted (404) or deny (403)', async () => {
    const server = createServerHarness();
    server.setReturnEndpointsStatus(404);
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Question sealed before unmounted handoff');
    await screen.findByRole('button', { name: 'Ask allAI' });
    const sealedEnvelope = sessionStorage.getItem(`ai-market:continuity:${flowId}`);
    expect(sealedEnvelope).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    // Authenticate and return to destination while BE handoff/restore mount returns 404.
    setAuth(buyerA, true);
    route(destination);
    view.rerender(renderMarketplaceSurface(doc.continuity, 'after-404'));
    await waitFor(() =>
      expect(server.calls.some(c => c.path === LISTING_RETURN_HANDOFF_PATH)).toBe(true),
    );
    expect(currentQuestion()).toBe('');
    expect(screen.getByText(copy.qaUnavailable)).toBeTruthy();
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBe(sealedEnvelope);
    expect(writes.createInquiry).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });

  it('revokes access, clears sealed tab state and blocks A -> B -> A account switches and sign-out', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Private buyer A question');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledOnce());

    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(doc.continuity, 'authed-a'));
    await waitFor(() => expect(currentQuestion()).toBe('Private buyer A question'));

    // Switch A -> B -> A: revokes immediately, wipes local envelope & journal, and blocks A on return.
    await act(async () => { setAuth(buyerB, true); });
    expect(currentQuestion()).toBe('');
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeNull();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
    expect(sessionStorage.getItem(LISTING_REVOKED_FLOWS)).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_TAB_FENCE)).toBeTruthy();

    await act(async () => { setAuth(buyerA, true); });
    await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
    expect(currentQuestion()).toBe('');
    expect(screen.getByText(copy.qaUnavailable)).toBeTruthy();
    const revokeCalls = server.calls.filter(c => c.path === LISTING_FLOW_REVOKE_PATH);
    expect(revokeCalls).toHaveLength(1);
    expect(revokeCalls[0]!.body).toEqual({ flowId, listingId, destination });
    const revokeHeaders = new Headers(revokeCalls[0]!.headers);
    expect(revokeHeaders.get(LISTING_FLOW_GRANT_HEADER)).toBe(credential);
    expect(revokeHeaders.get('authorization')).toBeNull();
    expect(revokeHeaders.get('x-csrf-token')).toBeNull();

    view.unmount();
    server.disposeAll();
  });

  it('isolates continuity and password-return flags with HTTPS origins configured and keeps flag-off HTML unchanged', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    const baseline = render(
      <ListingInquiry
        listingId={listingId}
        listingSlug="alpha"
        listingTitle="Alpha Dataset"
        showSample={false}
        schemaHref="#listing-schema"
      />,
    );
    const baselineHtml = baseline.container.innerHTML;
    baseline.unmount();

    // OFF/OFF and OFF/ON with valid HTTPS origins stay completely dormant and match unwrapped HTML.
    for (const passwordFlag of ['false', 'true']) {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'false');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', passwordFlag);
      const unexpectedFetch = vi.fn<typeof fetch>(() => {
        throw new Error('Unexpected fetch while continuity flag is OFF');
      });
      vi.stubGlobal('fetch', unexpectedFetch);
      const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

      const wrapped = render(renderMarketplaceSurface(undefined, `off-${passwordFlag}`));
      await act(async () => {});
      expect(wrapped.container.innerHTML).toBe(baselineHtml);
      expect(peekMarketplaceListingContinuity(document)).toBeUndefined();
      expect(unexpectedFetch).not.toHaveBeenCalled();
      expect(getItemSpy).not.toHaveBeenCalled();
      expect(setItemSpy).not.toHaveBeenCalled();

      wrapped.unmount();
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    }

    // ON/OFF enables anonymous continuity delivery while isolating password return OFF.
    const server = createServerHarness();
    vi.stubGlobal('fetch', server.fetcher);
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'false');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity, 'on-off'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Anonymous continuity active while password return stays OFF');
    await screen.findByRole('button', { name: 'Ask allAI' });
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
    expect(server.calls.some(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH)).toBe(true);
    expect(server.calls.some(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toBe(true);

    // Reconcile immediately reports unavailable when password return is OFF.
    const reconcileOff = await doc.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(reconcileOff).toEqual({ status: 'unavailable' });

    view.unmount();
    server.disposeAll();
  });

  it('gates bound revision advance on server acknowledgement and replays lost replies idempotently without advancing', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Question before handoff');
    await screen.findByRole('button', { name: 'Ask allAI' });
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
    const anonEditCall = server.calls.find(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)!;
    const anonEventId = (anonEditCall.body as { eventId: string }).eventId;

    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(doc.continuity, 'authed-bound'));
    await waitFor(() => expect(currentQuestion()).toBe('Question before handoff'));

    const initialCompletion = await doc.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(initialCompletion.status).toBe('completed');
    if (initialCompletion.status !== 'completed') throw new Error('Expected completed handoff');

    const scope = initialCompletion.intent.scope;
    const currentMinimumRevision = () => {
      const auth = initialCompletion.admission.options.authorization(scope, credential);
      if (auth.status !== 'active') throw new Error(`Expected active bound grant, got ${auth.status}`);
      return auth.minimumRevision;
    };
    // Handoff account-binding checkpoint advance (1 -> 2) completes first.
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1),
    );
    await waitFor(() => expect(currentMinimumRevision()).toBe(2));
    const bindAdvanceBody = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[0]!.body as Record<string, unknown>;
    expect(bindAdvanceBody).toMatchObject({
      flowId,
      listingId,
      destination,
      attemptId,
      epoch: 1,
      previousEventId: anonEventId,
      previousRevision: 1,
      nextRevision: 2,
    });

    // 1. Hold /return/advance in flight on the user's bound edit (2 -> 3): floor/lastRevision MUST NOT advance before server ack.
    let rejectHeldAdvance!: (reason?: unknown) => void;
    const heldAdvance = new Promise<Response>((_, reject) => {
      rejectHeldAdvance = reject;
    });
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, heldAdvance);

    editQuestion('First bound edit while advance is held');
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(2),
    );
    const firstAdvanceCall = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[1]!;
    const firstBody = firstAdvanceCall.body as Record<string, unknown>;
    expect(Object.keys(firstBody).sort()).toEqual([
      'activationId',
      'attemptId',
      'destination',
      'epoch',
      'eventId',
      'flowId',
      'listingId',
      'nextRevision',
      'previousEventId',
      'previousRevision',
    ]);
    expect(firstBody).toMatchObject({
      flowId,
      listingId,
      destination,
      attemptId,
      epoch: 1,
      previousEventId: bindAdvanceBody.eventId,
      previousRevision: 2,
      nextRevision: 3,
    });
    // Still unacknowledged while in flight -> minimumRevision MUST stay 2!
    expect(currentMinimumRevision()).toBe(2);

    // Re-running reconcile while advance is unacknowledged also MUST NOT advance lastRevision from local storage.
    // Queue a 500 fault for the background sync queued by reconcile so both lost-reply and 500 fail closed.
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, 500);
    const midFlightCompletion = await doc.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(midFlightCompletion.status).toBe('completed');
    expect(currentMinimumRevision()).toBe(2);

    // 2. Simulate lost reply (network drop) on the in-flight advance, followed by the queued 500 replay -> never advances.
    await act(async () => {
      rejectHeldAdvance(new Error('Simulated lost reply'));
    });
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(3),
    );
    const failedReplayBody = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[2]!.body;
    expect(failedReplayBody).toEqual(firstBody);
    expect(currentMinimumRevision()).toBe(2);

    // 3. Simulate another lost reply ('network') on focus replay -> replays exact same eventId/payload and still never advances.
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, 'network');
    await act(async () => {
      doc.win.dispatchEvent(new FocusEvent('focus'));
    });
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(4),
    );
    const lostFocusReplayBody = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[3]!.body;
    expect(lostFocusReplayBody).toEqual(firstBody);
    expect(currentMinimumRevision()).toBe(2);

    // 4. Next focus replay receives 200 JSON { status: 'applied', acceptedRevision: 3 } -> advances ONLY now!
    await act(async () => {
      doc.win.dispatchEvent(new FocusEvent('focus'));
    });
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(5),
    );
    const succeededReplayBody = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[4]!.body;
    expect(succeededReplayBody).toEqual(firstBody);
    await waitFor(() => expect(currentMinimumRevision()).toBe(3));

    // 5. Subsequent bound edit chains cleanly from the acknowledged eventId and acceptedRevision=3.
    editQuestion('Second bound edit after acknowledgement');
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(6),
    );
    const secondBody = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[5]!.body as Record<string, unknown>;
    expect(secondBody).toMatchObject({
      flowId,
      listingId,
      destination,
      attemptId,
      epoch: 1,
      previousEventId: firstBody.eventId,
      previousRevision: 3,
      nextRevision: 4,
    });
    expect(secondBody.eventId).not.toBe(firstBody.eventId);
    await waitFor(() => expect(currentMinimumRevision()).toBe(4));

    view.unmount();
    server.disposeAll();
  });

  it('delivers accepted anonymous edits and navigation through BE ack gates, replays lost replies and fails closed on denial', async () => {
    // Part A: Initial anonymous edit denied on /checkpoint/edit fails closed and abandons checkpoint delivery.
    const deniedServer = createServerHarness();
    deniedServer.injectFailure(LISTING_CHECKPOINT_EDIT_PATH, 403);
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const deniedDoc = deniedServer.makeDocumentContinuity();
    const deniedView = render(renderMarketplaceSurface(deniedDoc.continuity, 'denied-initial'));
    const deniedTextarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(deniedTextarea.readOnly).toBe(false));

    editQuestion('Unacknowledged initial edit');
    await waitFor(() =>
      expect(deniedServer.calls.some(c => c.path === LISTING_CHECKPOINT_ABANDON_PATH)).toBe(true),
    );
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeNull();
    // The customer's typed text stays visible, and the notice says it is not saved and how to keep it.
    await waitFor(() => expect(screen.getByText(copy.qaUnavailableWithText)).toBeTruthy());
    expect(currentQuestion()).toBe('Unacknowledged initial edit');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(true);
    deniedView.unmount();
    deniedServer.disposeAll();

    // Part B: Subsequent anonymous edit replays idempotently after a lost reply, and denied /checkpoint/navigation blocks departure.
    sessionStorage.clear();
    localStorage.clear();
    const server = createServerHarness();
    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity, 'anon-replay'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Initial accepted anonymous draft');
    await screen.findByRole('button', { name: 'Ask allAI' });
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
    const firstEditBody = server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)[0]!.body as Record<string, unknown>;

    // Inject lost reply on the second edit (1 -> 2).
    server.injectFailure(LISTING_CHECKPOINT_EDIT_PATH, 'network');
    editQuestion('Updated anonymous draft with lost reply');
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(2),
    );
    const lostEditBody = server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)[1]!.body as Record<string, unknown>;
    expect(lostEditBody).toMatchObject({
      flowId,
      listingId,
      destination,
      epoch: 1,
      previousEventId: firstEditBody.eventId,
      previousRevision: 1,
      nextRevision: 2,
    });
    expect(server.getAcceptedEditRevision()).toBe(1);

    // Same-tab focus replays the exact immutable eventId idempotently until acknowledged.
    await act(async () => {
      doc.win.dispatchEvent(new FocusEvent('focus'));
    });
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(3),
    );
    const replayedEditBody = server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)[2]!.body;
    expect(replayedEditBody).toEqual(lostEditBody);
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));

    // Inject 403 on /checkpoint/navigation -> departure fails closed without navigating to /login.
    server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, 403);
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() =>
      expect(server.calls.some(c => c.path === LISTING_CHECKPOINT_NAVIGATION_PATH)).toBe(true),
    );
    expect(router.push).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });

  it('calls POST /listing-continuity/return/stream post-handoff, handles held 403 fail-closed and never touches retired anonymous endpoints', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Question carried across password handoff');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(doc.continuity, 'bound-stream-surface'));
    await waitFor(() => expect(currentQuestion()).toBe('Question carried across password handoff'));
    expect(server.isAnonymousSourceRetired()).toBe(true);

    const callIndexAfterHandoff = server.calls.length;

    // Trigger Ask allAI while authenticated in the bound session.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    });
    await waitFor(() =>
      expect(server.calls.slice(callIndexAfterHandoff).some(c => c.path === LISTING_RETURN_STREAM_PATH)).toBe(true),
    );

    const postHandoffCalls = server.calls.slice(callIndexAfterHandoff);
    const streamCall = postHandoffCalls.find(c => c.path === LISTING_RETURN_STREAM_PATH)!;
    expect(streamCall.body).toEqual({
      flowId,
      listingId,
      destination,
      attemptId,
      question: 'Question carried across password handoff',
      locale: 'en',
    });
    const streamHeaders = new Headers(streamCall.headers);
    expect(streamHeaders.get(LISTING_FLOW_GRANT_HEADER)).toBe(credential);
    expect(streamHeaders.get('idempotency-key')).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    expect(streamHeaders.get('authorization')).toBe(`Bearer ${useAuthStore.getState().token}`);
    expect(streamHeaders.get('x-csrf-token')).toBeTruthy();

    // Zero calls to any retired anonymous endpoint after handoff.
    for (const retiredAnonPath of [
      '/listing-continuity/stream',
      '/listing-continuity/checkpoint',
      '/listing-continuity/revalidate',
      '/listing-continuity/restore',
      LISTING_CHECKPOINT_EDIT_PATH,
    ]) {
      expect(postHandoffCalls.some(c => c.path === retiredAnonPath)).toBe(false);
    }

    // Held 403 fails closed into interrupted state in the UI while preserving the bound session.
    await waitFor(() =>
      expect(screen.getByText('allAI did not finish answering this question.')).toBeTruthy(),
    );

    // Explicit revoke dispatches POST /listing-continuity/revoke and marks the flow revoked on BE.
    await act(async () => {
      doc.continuity.revoke();
    });
    await waitFor(() => expect(server.isFlowRevoked()).toBe(true));

    view.unmount();
    server.disposeAll();
  });

  describe('signed-in listing answers over /return/stream (S2208)', () => {
    async function signedInSurface(question: string) {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
      const doc = server.makeDocumentContinuity();
      const view = render(renderMarketplaceSurface(doc.continuity));
      const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      await waitFor(() => expect(textarea.readOnly).toBe(false));
      editQuestion(question);
      await screen.findByRole('button', { name: 'Ask allAI' });
      fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
      await act(async () => { setAuth(buyerA, true); });
      view.rerender(renderMarketplaceSurface(doc.continuity, 'bound-answers'));
      await waitFor(() => expect(currentQuestion()).toBe(question));
      const streamCalls = () => server.calls.filter(c => c.path === LISTING_RETURN_STREAM_PATH);
      const keyOf = (index: number) => new Headers(streamCalls()[index]!.headers).get('idempotency-key');
      /** Asks the question in the box, or puts the latest refused question back in the box first. */
      const ask = async (reuseLatest = false) => {
        const before = streamCalls().length;
        if (reuseLatest) {
          fireEvent.click(screen.getAllByRole('button', { name: copy.useThisQuestion }).at(-1)!);
          await waitFor(() => expect(currentQuestion()).toBe(question));
        }
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' })); });
        await waitFor(() => expect(streamCalls()).toHaveLength(before + 1));
      };
      const latestTurnText = () => screen.getAllByRole('listitem').at(-1)!.textContent;
      return { server, doc, view, streamCalls, keyOf, ask, latestTurnText };
    }

    it('streams a verified answer for the signed-in customer and stores it through /return/advance', async () => {
      const question = 'Which columns does the signed-in answer cover?';
      const s = await signedInSurface(question);
      s.server.queueBoundStream({ sse: s.server.answerFrames() });
      await s.ask();
      const streamIndex = s.server.calls.findIndex(c => c.path === LISTING_RETURN_STREAM_PATH);
      // The pending turn is synced before the question is sent.
      const pendingTurnAdvance = s.server.calls.slice(0, streamIndex).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH).at(-1);
      const revisionAtStream = (pendingTurnAdvance?.body as { nextRevision: number }).nextRevision;

      const call = s.streamCalls()[0]!;
      expect(call.body).toEqual({ flowId, listingId, destination, attemptId, question, locale: 'en' });
      expect(Object.keys(call.headers as Record<string, string>).sort()).toEqual(
        ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-CSRF-Token', LISTING_FLOW_GRANT_HEADER].sort());
      expect(s.keyOf(0)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);

      await waitFor(() => expect(screen.getByText('Verified schema answer.')).toBeTruthy());
      // The answered turn is the next accepted edit, delivered on the bound owner-event path.
      await waitFor(() => expect(s.server.getAcceptedEditRevision()).toBe(revisionAtStream + 1));
      const advances = s.server.calls.slice(streamIndex + 1).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH);
      expect(advances.at(-1)?.body).toMatchObject({ attemptId, nextRevision: revisionAtStream + 1 });
      expect(s.server.calls.slice(streamIndex + 1).some(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toBe(false);

      s.view.unmount();
      s.server.disposeAll();
    });

    it('reuses the key only to retry the same question while the server holds it, and mints a fresh key after', async () => {
      const question = 'Is the region column populated for every row?';
      const s = await signedInSurface(question);
      const conflict = (status: string) => ({ status: 409, payload: { error: 'turn_conflict', status } });

      // pending: still running under this key. The customer sees that, and an exact retry reuses the key.
      s.server.queueBoundStream(conflict('pending'));
      await s.ask();
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnStillAnswering));
      expect(s.streamCalls()).toHaveLength(1);

      // busy: another question is running. Retryable, still the same key.
      s.server.queueBoundStream(conflict('busy'));
      await s.ask(true);
      expect(s.keyOf(1)).toBe(s.keyOf(0));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnBusy));

      // completed: no replayable copy. Interrupted, and nothing is retried on its own.
      s.server.queueBoundStream(conflict('completed'));
      await s.ask(true);
      expect(s.keyOf(2)).toBe(s.keyOf(0));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));
      await act(async () => {});
      expect(s.streamCalls()).toHaveLength(3);

      // The customer asks again: a fresh key. interrupted behaves the same way.
      s.server.queueBoundStream(conflict('interrupted'));
      await s.ask(true);
      expect(s.keyOf(3)).not.toBe(s.keyOf(0));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));

      // mismatch fails closed, and the next question again needs a fresh key.
      s.server.queueBoundStream(conflict('mismatch'));
      await s.ask(true);
      expect(s.keyOf(4)).not.toBe(s.keyOf(3));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));

      // An answer stream that ends without answer or safe_failure is interrupted; asking again uses a fresh key.
      s.server.queueBoundStream({ sse: 'event: progress\ndata: {"type":"progress","stage":"working"}\n\n' });
      await s.ask(true);
      const eofKey = s.keyOf(5);
      expect(eofKey).not.toBe(s.keyOf(4));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));
      s.server.queueBoundStream({ status: 429, payload: { error: 'rate_limited' } });
      await s.ask(true);
      expect(s.keyOf(6)).not.toBe(eofKey);
      await waitFor(() => expect(s.latestTurnText()).toContain(
        anonymousAllAIResources('en').safeOutcomes.rate_limited));

      // The server closed the rate-limited key as interrupted, so asking again uses a fresh key, not a 409.
      // With nothing queued the server answers 403 unavailable, which may also come after the claim.
      await s.ask(true);
      expect(s.keyOf(7)).not.toBe(s.keyOf(6));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));
      expect(s.server.calls.some(c => c.path === '/listing-continuity/stream')).toBe(false);

      // After that 403 the next try again uses a fresh key.
      s.server.queueBoundStream({ status: 500, payload: { error: 'internal' } });
      await s.ask(true);
      expect(s.keyOf(8)).not.toBe(s.keyOf(7));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));

      // A 500 says nothing about the key, so the exact retry still keeps it.
      await s.ask(true);
      expect(s.keyOf(9)).toBe(s.keyOf(8));
      await waitFor(() => expect(s.latestTurnText()).toContain(copy.turnInterrupted));

      // A different question never inherits a retained key.
      editQuestion('A different question about the license');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' })); });
      await waitFor(() => expect(s.streamCalls()).toHaveLength(11));
      expect(s.keyOf(10)).not.toBe(s.keyOf(9));

      s.view.unmount();
      s.server.disposeAll();
    });
  });

  it('sends X-Listing-Return-* and X-Listing-Flow-Grant headers through real api/auth across login, 2FA and register while leaving normal auth unchanged', async () => {
    const authRequests: Array<{ url: string; headers: Record<string, string>; data: unknown }> = [];
    let failNext2FA = true;

    const recordHeaders = (config: InternalAxiosRequestConfig): Record<string, string> => {
      const json = typeof config.headers?.toJSON === 'function'
        ? (config.headers.toJSON() as Record<string, unknown>)
        : (config.headers as Record<string, unknown> ?? {});
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(json)) {
        if (typeof v === 'string') out[k.toLowerCase()] = v;
      }
      return out;
    };

    const mockAdapter: AxiosAdapter = async config => {
      const url = config.url ?? '';
      const headers = recordHeaders(config);
      const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
      authRequests.push({ url, headers, data });

      if (url === '/auth/login') {
        return {
          data: {
            requires_2fa: true,
            pre_auth_token: 'pre-auth-token-2fa',
            expires_in: 300,
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (url === '/auth/2fa/verify') {
        if (failNext2FA) {
          failNext2FA = false;
          const err = Object.assign(new Error('Invalid code'), {
            isAxiosError: true,
            config,
            response: {
              data: { detail: 'Invalid verification code' },
              status: 400,
              statusText: 'Bad Request',
              headers: {},
              config,
            },
          });
          throw err;
        }
        return {
          data: {
            access_token: makeJwt(buyerA),
            token_type: 'bearer',
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (url === '/auth/me') {
        return {
          data: {
            id: buyerA,
            email: 'buyer-a@example.test',
            email_verified_at: '2026-12-21T10:00:00Z',
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (url === '/auth/register') {
        return {
          data: {
            id: buyerA,
            email: 'newbuyer@example.test',
            email_verified_at: null,
          },
          status: 201,
          statusText: 'Created',
          headers: {},
          config,
        };
      }
      throw new Error(`Unexpected Axios request: ${url}`);
    };
    api.defaults.adapter = mockAdapter;

    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    const hasAnyListingHeader = (headers: Record<string, string>) =>
      Object.keys(headers).some(k => k.startsWith('x-listing-'));

    // 1. Normal login + 2FA + register with NO active return attempt send zero X-Listing-* headers.
    route('/login');
    let normalView = render(
      <StrictMode>
        <LoginForm />
      </StrictMode>,
    );
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'normal@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    });
    const normalCodeInput = await screen.findByLabelText('Verification code');
    failNext2FA = false;
    fireEvent.change(normalCodeInput, { target: { value: '123456' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
    });
    normalView.unmount();
    setAuth(null);

    route('/register');
    normalView = render(
      <StrictMode>
        <TermsVersionProvider initialVersion="1.2">
          <RegisterForm />
        </TermsVersionProvider>
      </StrictMode>,
    );
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'normal-reg@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });
    normalView.unmount();

    expect(authRequests.map(r => r.url)).toEqual([
      '/auth/login',
      '/auth/2fa/verify',
      '/auth/me',
      '/auth/register',
    ]);
    for (const req of authRequests) {
      expect(hasAnyListingHeader(req.headers)).toBe(false);
    }

    // 2. Prepared listing return -> password login + 2FA (with 400 retry) -> correlated headers sent on both login and 2FA.
    authRequests.length = 0;
    failNext2FA = true;
    sessionStorage.clear();
    localStorage.clear();
    setAuth(null);
    route(destination);

    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password-2fa' });
    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity, 'e2e-2fa'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Correlated 2FA return question');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    route(loginHref);
    view.rerender(renderMarketplaceSurface(doc.continuity, 'e2e-2fa-login'));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'buyer-a@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    });

    // First 2FA attempt fails with 400; correlation stays staged for retry.
    const twoFactorInput = await screen.findByLabelText('Verification code');
    fireEvent.change(twoFactorInput, { target: { value: '000000' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
    });
    expect(await screen.findByText('Invalid verification code')).toBeTruthy();

    // Second 2FA attempt succeeds and completes handoff on /listings/alpha.
    fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '654321' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
    });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(destination));

    const expectedCorrelation = {
      [LISTING_FLOW_GRANT_HEADER.toLowerCase()]: credential,
      [LISTING_RETURN_FLOW_HEADER.toLowerCase()]: flowId,
      [LISTING_RETURN_LISTING_HEADER.toLowerCase()]: listingId,
      [LISTING_RETURN_DESTINATION_HEADER.toLowerCase()]: destination,
      [LISTING_RETURN_ATTEMPT_HEADER.toLowerCase()]: attemptId,
    };
    expect(authRequests.map(r => r.url)).toEqual([
      '/auth/login',
      '/auth/2fa/verify',
      '/auth/2fa/verify',
      '/auth/me',
    ]);
    expect(authRequests[0]!.headers).toMatchObject(expectedCorrelation);
    expect(authRequests[1]!.headers).toMatchObject(expectedCorrelation);
    expect(authRequests[2]!.headers).toMatchObject(expectedCorrelation);
    expect(hasAnyListingHeader(authRequests[3]!.headers)).toBe(false);

    route(destination);
    view.rerender(renderMarketplaceSurface(doc.continuity, 'e2e-2fa-returned'));
    await waitFor(() => expect(currentQuestion()).toBe('Correlated 2FA return question'));
    view.unmount();
    server.disposeAll();

    // 3. Prepared listing return -> registration sends correlated X-Listing-Return-* headers on /auth/register.
    authRequests.length = 0;
    router.push.mockClear();
    sessionStorage.clear();
    localStorage.clear();
    setAuth(null);
    route(destination);

    const regServer = createServerHarness();
    const regDoc = regServer.makeDocumentContinuity();
    const regView = render(renderMarketplaceSurface(regDoc.continuity, 'e2e-reg'));
    const regTextarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(regTextarea.readOnly).toBe(false));

    editQuestion('Correlated registration question');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignUp }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(registerHref));

    route(registerHref);
    regView.rerender(renderMarketplaceSurface(regDoc.continuity, 'e2e-reg-form'));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'newbuyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });

    expect(authRequests.map(r => r.url)).toEqual(['/auth/register']);
    expect(authRequests[0]!.headers).toMatchObject(expectedCorrelation);

    regView.unmount();
    regServer.disposeAll();
  });

  it('correlates login -> Sign up link -> registration -> independent verified sign-in and 2FA within the original attempt while refusing wrong accounts', async () => {
    const authRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    let registeredCorrelatedAccount: string | null = null;

    const recordHeaders = (config: InternalAxiosRequestConfig): Record<string, string> => {
      const json = typeof config.headers?.toJSON === 'function'
        ? (config.headers.toJSON() as Record<string, unknown>)
        : (config.headers as Record<string, unknown> ?? {});
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(json)) {
        if (typeof v === 'string') out[k.toLowerCase()] = v;
      }
      return out;
    };

    const expectedCorrelation = {
      [LISTING_FLOW_GRANT_HEADER.toLowerCase()]: credential,
      [LISTING_RETURN_FLOW_HEADER.toLowerCase()]: flowId,
      [LISTING_RETURN_LISTING_HEADER.toLowerCase()]: listingId,
      [LISTING_RETURN_DESTINATION_HEADER.toLowerCase()]: destination,
      [LISTING_RETURN_ATTEMPT_HEADER.toLowerCase()]: attemptId,
    };

    api.defaults.adapter = async config => {
      const url = config.url ?? '';
      const headers = recordHeaders(config);
      authRequests.push({ url, headers });
      if (url === '/auth/register') {
        if (headers[LISTING_RETURN_ATTEMPT_HEADER.toLowerCase()] === attemptId) {
          registeredCorrelatedAccount = buyerA;
        }
        return {
          data: { id: buyerA, email: 'switched-buyer@example.test', email_verified_at: null },
          status: 201,
          statusText: 'Created',
          headers: {},
          config,
        };
      }
      if (url === '/auth/login') {
        return {
          data: { requires_2fa: true, pre_auth_token: 'pre-auth-from-signup', expires_in: 300 },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (url === '/auth/2fa/verify') {
        return {
          data: { access_token: makeJwt(buyerA), token_type: 'bearer' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (url === '/auth/me') {
        return {
          data: { id: buyerA, email: 'switched-buyer@example.test', email_verified_at: '2026-12-21T10:00:00Z' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      throw new Error(`Unexpected Axios request: ${url}`);
    };

    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    // Part A: Start via listing Sign in -> follow actual Sign up link -> register -> verify & sign in independently.
    const serverA = createServerHarness();
    const docA = serverA.makeDocumentContinuity();
    let viewA = render(renderMarketplaceSurface(docA.continuity, 'login-to-signup-a'));
    const textareaA = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textareaA.readOnly).toBe(false));

    editQuestion('Login-to-signup correlated question?');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    route(loginHref);
    viewA.rerender(renderMarketplaceSurface(docA.continuity, 'on-login-a'));
    const signupLink = await screen.findByRole('link', { name: 'Sign up' });
    fireEvent.click(signupLink);
    expect(router.link).toHaveBeenLastCalledWith(registerHref);

    route(registerHref);
    viewA.rerender(renderMarketplaceSurface(docA.continuity, 'on-register-a'));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'switched-buyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });

    expect(authRequests.map(r => r.url)).toEqual(['/auth/register']);
    expect(authRequests[0]!.headers).toMatchObject(expectedCorrelation);
    expect(registeredCorrelatedAccount).toBe(buyerA);
    expect(screen.getByText(/We sent a verification link/)).toBeTruthy();

    // Server correlates the attempt exclusively to registeredCorrelatedAccount (buyerA).
    serverA.setHandoff({
      accountId: registeredCorrelatedAccount!,
      method: 'verified-email-sign-in',
      registrationReplacement: true,
    });

    // Wrong verified account (buyerB) signing in independently is refused with zero disclosure or navigation.
    const wrongAccountDoc = serverA.makeDocumentContinuity();
    viewA.unmount();
    docA.continuity.dispose();
    advanceAuthSessionOwner(false);
    setAuth(buyerB, true);
    viewA = render(renderMarketplaceSurface(wrongAccountDoc.continuity, 'wrong-account-reg'));
    await waitFor(() =>
      expect(serverA.calls.some(c => c.path === LISTING_RETURN_HANDOFF_PATH)).toBe(true),
    );
    expect(router.replace).not.toHaveBeenCalled();
    expect(serverA.calls.some(c => c.path === LISTING_RETURN_RESTORE_PATH)).toBe(false);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    viewA.unmount();
    wrongAccountDoc.continuity.dispose();

    // Expected verified account (buyerA) signing in independently recovers the original attempt disarmed.
    advanceAuthSessionOwner(false);
    setAuth(buyerA, true);
    const expectedAccountDoc = serverA.makeDocumentContinuity();
    viewA = render(renderMarketplaceSurface(expectedAccountDoc.continuity, 'expected-account-reg'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination));
    route(destination);
    await act(async () => {
      viewA.rerender(renderMarketplaceSurface(expectedAccountDoc.continuity, 'landed-expected-a'));
    });
    await waitFor(() => expect(currentQuestion()).toBe('Login-to-signup correlated question?'));
    expect(screen.getByText(copy.sellerDraft)).toBeTruthy();
    expect(writes.createInquiry).not.toHaveBeenCalled();
    viewA.unmount();
    serverA.disposeAll();

    // Part B: Login -> Sign up link -> register -> sign in link -> login -> 2FA carries same attempt headers throughout.
    authRequests.length = 0;
    router.push.mockClear();
    router.replace.mockClear();
    router.link.mockClear();
    sessionStorage.clear();
    localStorage.clear();
    setAuth(null);
    route(destination);

    const serverB = createServerHarness();
    serverB.setHandoff({ accountId: buyerA, method: 'password-2fa' });
    const docB = serverB.makeDocumentContinuity();
    const viewB = render(renderMarketplaceSurface(docB.continuity, 'login-to-signup-2fa'));
    const textareaB = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textareaB.readOnly).toBe(false));

    editQuestion('Login -> register -> login -> 2FA question');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    route(loginHref);
    viewB.rerender(renderMarketplaceSurface(docB.continuity, 'on-login-b1'));
    fireEvent.click(await screen.findByRole('link', { name: 'Sign up' }));
    expect(router.link).toHaveBeenLastCalledWith(registerHref);

    route(registerHref);
    viewB.rerender(renderMarketplaceSurface(docB.continuity, 'on-register-b'));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'switched-buyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });

    // Follow RegisterForm's post-registration "sign in" link back to /login and complete password + 2FA.
    fireEvent.click(screen.getByRole('link', { name: 'sign in' }));
    expect(router.link).toHaveBeenLastCalledWith(loginHref);
    route(loginHref);
    viewB.rerender(renderMarketplaceSurface(docB.continuity, 'on-login-b2'));

    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'switched-buyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    });

    fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '654321' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
    });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(destination));

    expect(authRequests.map(r => r.url)).toEqual([
      '/auth/register',
      '/auth/login',
      '/auth/2fa/verify',
      '/auth/me',
    ]);
    expect(authRequests[0]!.headers).toMatchObject(expectedCorrelation);
    expect(authRequests[1]!.headers).toMatchObject(expectedCorrelation);
    expect(authRequests[2]!.headers).toMatchObject(expectedCorrelation);
    expect(Object.keys(authRequests[3]!.headers).some(k => k.startsWith('x-listing-'))).toBe(false);

    route(destination);
    viewB.rerender(renderMarketplaceSurface(docB.continuity, 'landed-2fa-b'));
    await waitFor(() => expect(currentQuestion()).toBe('Login -> register -> login -> 2FA question'));
    expect(writes.createInquiry).not.toHaveBeenCalled();

    viewB.unmount();
    serverB.disposeAll();
  });

  it.each([
    'immediately-after-sealing-before-dispatch',
    'during-dispatch-before-commit',
    'after-commit-before-acknowledgement',
    'rapid-multi-edit-while-ack-in-flight',
  ] as const)(
    'recovers accepted bound edits across immediate replacement (%s) with prior-event fencing, disarmed readback and subsequent edits',
    async boundary => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

      const doc1 = server.makeDocumentContinuity();
      let view = render(renderMarketplaceSurface(doc1.continuity, `orig-${boundary}`));
      const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      await waitFor(() => expect(textarea.readOnly).toBe(false));

      // Seed ordered completed Q&A turn plus unsent draft before handoff.
      editQuestion('Which regions are covered in v3?');
      await screen.findByRole('button', { name: 'Ask allAI' });
      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
      await screen.findByText('Verified schema answer.');

      editQuestion('Pre-handoff draft');
      fireEvent.click(screen.getAllByRole('button', { name: copy.askSeller }).at(-1)!);
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

      await act(async () => { setAuth(buyerA, true); });
      view.rerender(renderMarketplaceSurface(doc1.continuity, `authed-${boundary}`));
      await waitFor(() => expect(currentQuestion()).toBe('Pre-handoff draft'));

      // Wait for account-binding advance (3 -> 4) to commit so baseline bound state is settled.
      await waitFor(() =>
        expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1),
      );
      const baselineServerRev = server.getAcceptedEditRevision();
      expect(baselineServerRev).toBeGreaterThanOrEqual(2);
      expect(server.getWriterEpoch()).toBe(1);

      let releaseInFlight: (() => void) | undefined;
      if (boundary === 'during-dispatch-before-commit' || boundary === 'rapid-multi-edit-while-ack-in-flight') {
        server.injectFailure(LISTING_RETURN_ADVANCE_PATH, () => new Promise<Response>(resolve => {
          releaseInFlight = () => resolve(new Response(null, { status: 503 }));
        }));
      } else if (boundary === 'after-commit-before-acknowledgement') {
        server.injectFailure(LISTING_RETURN_ADVANCE_PATH, async execute => {
          // Commit the bound advance on the server, then hold/drop the HTTP acknowledgement.
          const committedResponse = await execute();
          await new Promise<void>(resolve => { releaseInFlight = resolve; });
          return committedResponse;
        });
      }

      const expectedRestoredDraft = boundary === 'rapid-multi-edit-while-ack-in-flight'
        ? `Second rapid bound edit (${boundary})`
        : `Accepted bound edit (${boundary})`;

      editQuestion(`Accepted bound edit (${boundary})`);

      const writerAfterFirstSeal = JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as {
        acceptedRevision: number;
        pendingEdit?: { eventId: string; activationId: string; epoch: number; previousRevision: number; nextRevision: number };
        pendingBoundRevision?: number;
      };
      expect(writerAfterFirstSeal.pendingEdit?.eventId).toBeTruthy();
      const stagedEventId = writerAfterFirstSeal.pendingEdit!.eventId;
      const priorActivationId = writerAfterFirstSeal.pendingEdit!.activationId;

      if (boundary === 'immediately-after-sealing-before-dispatch') {
        // Synchronous replacement before microtasks flush: doc1 has dispatched ZERO advance calls for this edit.
        expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1);
        expect(server.getAcceptedEditRevision()).toBe(baselineServerRev);
      } else if (boundary === 'during-dispatch-before-commit') {
        await waitFor(() =>
          expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(2),
        );
        expect(server.getAcceptedEditRevision()).toBe(baselineServerRev);
      } else if (boundary === 'after-commit-before-acknowledgement') {
        await waitFor(() =>
          expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(2),
        );
        // Server committed revision baselineServerRev + 1, while local writer journal still awaits acknowledgement.
        expect(server.getAcceptedEditRevision()).toBe(baselineServerRev + 1);
        const unackedJournal = JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as {
          acceptedRevision: number;
          pendingEdit?: { eventId: string };
        };
        expect(unackedJournal.acceptedRevision).toBe(baselineServerRev);
        expect(unackedJournal.pendingEdit?.eventId).toBe(stagedEventId);
      } else if (boundary === 'rapid-multi-edit-while-ack-in-flight') {
        await waitFor(() =>
          expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(2),
        );
        expect(server.getAcceptedEditRevision()).toBe(baselineServerRev);
        // Seal a second accepted bound edit while the first advance is still in flight.
        editQuestion(expectedRestoredDraft);
        const writerAfterSecondSeal = JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as {
          pendingEdit?: { eventId: string; nextRevision: number };
          pendingBoundRevision?: number;
        };
        expect(writerAfterSecondSeal.pendingEdit?.eventId).toBe(stagedEventId);
        expect(writerAfterSecondSeal.pendingBoundRevision).toBe(baselineServerRev + 2);
      }

      const advanceCallCountBeforeReplacement = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH).length;

      // Replace the document immediately.
      view.unmount();
      doc1.continuity.dispose();
      releaseInFlight?.();
      advanceAuthSessionOwner(false);

      const doc2 = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(doc2.continuity, `replaced-${boundary}`));

      await waitFor(() => expect(currentQuestion()).toBe(expectedRestoredDraft));
      const list = screen.getByRole('list', { name: 'Private listing Q&A' });
      expect(list.textContent).toContain('Which regions are covered in v3?');
      expect(list.textContent).toContain('Verified schema answer.');
      expect(writes.createInquiry).not.toHaveBeenCalled();

      const replacementAdvanceCalls = server.calls
        .filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)
        .slice(advanceCallCountBeforeReplacement)
        .map(c => c.body as { eventId: string; epoch: number; nextRevision: number; recover?: boolean });

      const expectedRestoredRevision = boundary === 'rapid-multi-edit-while-ack-in-flight'
        ? baselineServerRev + 2
        : baselineServerRev + 1;
      const committedBeforeReplacement = boundary === 'after-commit-before-acknowledgement';

      // The replacement only reads: recover=true probes of the inherited event and ZERO write replay, in every case.
      // A committed event is confirmed 'applied'; an unapplied one stays journaled, unsent, for an explicit mutation.
      expect(replacementAdvanceCalls.length).toBeGreaterThanOrEqual(1);
      expect(replacementAdvanceCalls.every(c => c.recover === true && c.eventId === stagedEventId)).toBe(true);
      expect(replacementAdvanceCalls[0]).toMatchObject({
        eventId: stagedEventId,
        epoch: 1,
        nextRevision: baselineServerRev + 1,
        recover: true,
      });
      expect(server.getWriterEpoch()).toBe(1);
      expect(server.getAcceptedEditRevision()).toBe(committedBeforeReplacement ? baselineServerRev + 1 : baselineServerRev);
      // The customer's own local text is shown, ready to edit, and its unsent status is kept in the journal.
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false);
      const replacementJournal = JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as {
        acceptedRevision: number; pendingEdit?: { eventId: string }; pendingBoundRevision?: number;
      };
      if (committedBeforeReplacement) {
        expect(replacementJournal.acceptedRevision).toBe(baselineServerRev + 1);
        expect(replacementJournal.pendingEdit).toBeUndefined();
      } else {
        expect(replacementJournal.pendingEdit?.eventId).toBe(stagedEventId);
        expect(replacementJournal.pendingBoundRevision).toBe(expectedRestoredRevision);
      }

      // The subsequent explicitly initiated edit replays the inherited event once (if unapplied), acquires epoch 2 by
      // naming the real accepted edit, and delivers this edit; it chains cleanly.
      const beforeExplicit = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH).length;
      editQuestion(`Subsequent explicit edit (${boundary})`);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(expectedRestoredRevision + 1));
      expect(currentQuestion()).toBe(`Subsequent explicit edit (${boundary})`);
      expect(writes.createInquiry).not.toHaveBeenCalled();
      expect(server.getWriterEpoch()).toBe(2);
      const explicitWrites = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH).slice(beforeExplicit)
        .map(c => c.body as { eventId: string; epoch: number; nextRevision: number; recover?: boolean })
        .filter(c => !c.recover);
      expect(explicitWrites.map(c => [c.epoch, c.nextRevision])).toEqual([
        ...(committedBeforeReplacement ? [] : [[1, baselineServerRev + 1]]),
        [2, expectedRestoredRevision + 1],
      ]);
      if (!committedBeforeReplacement) expect(explicitWrites[0].eventId).toBe(stagedEventId);

      // The rotated epoch fences any late prior-epoch event from doc1.
      const staleStragglerRes = await server.fetcher(apiOrigin + LISTING_RETURN_ADVANCE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowId,
          listingId,
          destination,
          attemptId,
          eventId: '01234567-abcd-4abc-8abc-999999999999',
          activationId: priorActivationId,
          epoch: 1,
          previousEventId: stagedEventId,
          previousRevision: baselineServerRev + 1,
          nextRevision: baselineServerRev + 2,
        }),
      });
      expect(await staleStragglerRes.json()).toMatchObject({ status: 'stale' });

      view.unmount();
      server.disposeAll();
    },
  );

  it('recovers undelivered bound and account-binding advances across offline reloads without ever permanently withholding the checkpoint', async () => {
    // Part A: Undelivered bound edit fails closed across repeated offline reloads, then replays the exact eventId and advances minimumRevision only after ack.
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc1 = server.makeDocumentContinuity();
    let view = render(renderMarketplaceSurface(doc1.continuity, 'fe1-doc1'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Ordered turn before reload');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    await screen.findByText('Verified schema answer.');

    editQuestion('Draft before auth');
    fireEvent.click(screen.getAllByRole('button', { name: copy.askSeller }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(doc1.continuity, 'fe1-authed'));
    await waitFor(() => expect(currentQuestion()).toBe('Draft before auth'));
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1),
    );
    const serverFloorBeforeEdit = server.getMinimumRevision();

    // Lose the bound advance request in doc1 before it reaches the server.
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, 'network');
    editQuestion('Bound edit surviving offline reloads');
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(2),
    );
    const originalLostAdvance = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)[1]!.body as {
      eventId: string;
      nextRevision: number;
    };
    expect(server.getMinimumRevision()).toBe(serverFloorBeforeEdit);

    view.unmount();
    doc1.continuity.dispose();

    // Two successive reloads while /return/advance remains unreachable fail closed temporarily without dropping the pending eventId.
    for (let round = 1; round <= 2; round++) {
      advanceAuthSessionOwner(false);
      server.injectFailure(LISTING_RETURN_ADVANCE_PATH, 'network');
      const offlineDoc = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(offlineDoc.continuity, `fe1-offline-${round}`));
      await waitFor(() =>
        expect(
          server.calls.some(
            c => c.path === LISTING_RETURN_ADVANCE_PATH
              && (c.body as { eventId?: string })?.eventId === originalLostAdvance.eventId
              && (c.body as { recover?: boolean })?.recover === true,
          ),
        ).toBe(true),
      );
      expect(currentQuestion()).toBe('');
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
      expect(server.getMinimumRevision()).toBe(serverFloorBeforeEdit);

      const preservedWriter = JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as {
        pendingEdit?: { eventId: string };
      };
      expect(preservedWriter.pendingEdit?.eventId).toBe(originalLostAdvance.eventId);

      view.unmount();
      offlineDoc.continuity.dispose();
    }

    // Third reload when network recovers: hold the non-recover replay ack to prove minimumRevision advances ONLY after server ack.
    advanceAuthSessionOwner(false);
    let releaseReplayAck!: () => void;
    let replayObservedInFlight = false;
    // Let read-only recover=true probes run normally, and gate the first actual write replay.
    const gateFirstWrite: Parameters<typeof server.injectFailure>[1] = async (execute, reqBody) => {
      if ((reqBody as { recover?: boolean })?.recover === true) {
        server.injectFailure(LISTING_RETURN_ADVANCE_PATH, gateFirstWrite);
        return await execute();
      }
      replayObservedInFlight = true;
      await new Promise<void>(resolve => { releaseReplayAck = resolve; });
      return await execute();
    };
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, gateFirstWrite);

    const onlineDoc = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(onlineDoc.continuity, 'fe1-online'));
    // The online reload only reads: the customer's own text is back, ready to edit, still unsent.
    await waitFor(() => expect(currentQuestion()).toBe('Bound edit surviving offline reloads'));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(replayObservedInFlight).toBe(false);
    expect(server.getMinimumRevision()).toBe(serverFloorBeforeEdit);
    expect((JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as { pendingEdit?: { eventId: string } })
      .pendingEdit?.eventId).toBe(originalLostAdvance.eventId);

    // An explicit edit replays the exact eventId once; minimumRevision advances only after the server's ack.
    editQuestion('Bound edit surviving offline reloads, edited after reload');
    await waitFor(() => expect(replayObservedInFlight).toBe(true));
    expect(server.getMinimumRevision()).toBe(serverFloorBeforeEdit);
    const advancesBeforeRelease = server.calls.filter(
      c => c.path === LISTING_RETURN_ADVANCE_PATH
        && (c.body as { eventId?: string })?.eventId === originalLostAdvance.eventId
        && !(c.body as { recover?: boolean })?.recover,
    );
    // One initial lost attempt in doc1 + ONE write replay of the exact same eventId in onlineDoc.
    expect(advancesBeforeRelease).toHaveLength(2);

    await act(async () => { releaseReplayAck(); });
    await waitFor(() => expect(server.getMinimumRevision()).toBe(originalLostAdvance.nextRevision + 1));
    expect(currentQuestion()).toBe('Bound edit surviving offline reloads, edited after reload');
    const recoveredList = screen.getByRole('list', { name: 'Private listing Q&A' });
    expect(recoveredList.textContent).toContain('Ordered turn before reload');
    expect(recoveredList.textContent).toContain('Verified schema answer.');
    expect(writes.createInquiry).not.toHaveBeenCalled();

    const onlineCompletion = await onlineDoc.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(onlineCompletion.status).toBe('completed');
    if (onlineCompletion.status !== 'completed') throw new Error('Expected completed recovery');
    const onlineGrant = onlineCompletion.admission.options.authorization(onlineCompletion.intent.scope, credential);
    expect(onlineGrant).toMatchObject({
      status: 'active',
      minimumRevision: originalLostAdvance.nextRevision + 1,
    });

    view.unmount();
    server.disposeAll();

    // Part B: Account-binding advance (1 -> 2) lost right after handoff also recovers cleanly across reload.
    router.push.mockClear();
    sessionStorage.clear();
    localStorage.clear();
    setAuth(null);
    route(destination);

    const bindServer = createServerHarness();
    bindServer.setHandoff({ accountId: buyerA, method: 'password' });
    const bindDoc1 = bindServer.makeDocumentContinuity();
    let bindView = render(renderMarketplaceSurface(bindDoc1.continuity, 'bind-loss-1'));
    const bindTextarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(bindTextarea.readOnly).toBe(false));

    editQuestion('Question whose account-bind advance (1 -> 2) is lost');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));

    // Lose the 1 -> 2 bind-listing advance right after handoff.
    bindServer.injectFailure(LISTING_RETURN_ADVANCE_PATH, 'network');
    await act(async () => { setAuth(buyerA, true); });
    bindView.rerender(renderMarketplaceSurface(bindDoc1.continuity, 'bind-loss-authed'));
    await waitFor(() => expect(currentQuestion()).toBe('Question whose account-bind advance (1 -> 2) is lost'));
    await waitFor(() =>
      expect(bindServer.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1),
    );
    // Server approved revision is still 1 (<= journal.operation.revision), while local bound snapshot is 2.
    expect(bindServer.getAcceptedEditRevision()).toBe(1);
    const lostBindBody = bindServer.calls.find(c => c.path === LISTING_RETURN_ADVANCE_PATH)!.body as {
      eventId: string;
    };
    const lostBindEventId = lostBindBody.eventId;

    bindView.unmount();
    bindDoc1.continuity.dispose();
    advanceAuthSessionOwner(false);

    // Also exercise an in-flight straggler landing right after recover=true observes 'pending' and before replay runs.
    bindServer.injectFailure(LISTING_RETURN_ADVANCE_PATH, async (execute, reqBody) => {
      const probeRes = await execute();
      if ((reqBody as { recover?: boolean })?.recover === true) {
        await bindServer.fetcher(apiOrigin + LISTING_RETURN_ADVANCE_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(lostBindBody),
        });
      }
      return probeRes;
    });

    const bindDoc2 = bindServer.makeDocumentContinuity();
    bindView = render(renderMarketplaceSurface(bindDoc2.continuity, 'bind-loss-reloaded'));
    await waitFor(() => expect(currentQuestion()).toBe('Question whose account-bind advance (1 -> 2) is lost'));
    // The straggler landed on its own; the reload itself wrote nothing (lost original + straggler only).
    expect(bindServer.getAcceptedEditRevision()).toBe(2);
    const bindWrites = () => bindServer.calls.filter(
      c => c.path === LISTING_RETURN_ADVANCE_PATH
        && !(c.body as { recover?: boolean })?.recover,
    );
    expect(bindWrites()).toHaveLength(2);
    expect(bindWrites().every(c => (c.body as { eventId: string }).eventId === lostBindEventId)).toBe(true);
    expect(bindServer.getWriterEpoch()).toBe(1);
    // Subsequent explicit edit settles the straggler by readback (no replay), acquires and chains cleanly.
    editQuestion('Bound edit after straggler-safe reload');
    await waitFor(() => expect(bindServer.getAcceptedEditRevision()).toBe(3));
    expect(bindWrites().filter(c => (c.body as { eventId: string }).eventId === lostBindEventId)).toHaveLength(2);
    expect(writes.createInquiry).not.toHaveBeenCalled();

    bindView.unmount();
    bindServer.disposeAll();
  });

  it('keeps passive clone focus non-disruptive to the original writer epoch across anonymous and bound states', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const orig = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(orig.continuity, 'orig-tab'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));

    editQuestion('Original tab draft v1');
    await screen.findByRole('button', { name: 'Ask allAI' });
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
    expect(server.getWriterEpoch()).toBe(1);

    // Simulate a passive native tab clone sharing sessionStorage that restores and receives focus without editing.
    const passiveAnonClone = server.makeDocumentContinuity();
    passiveAnonClone.continuity.admissionProvider.observeRoute(destination);
    const unbindClone = passiveAnonClone.continuity.admissionProvider.bindResource!({ listingId, destination });
    await waitFor(() =>
      expect(passiveAnonClone.continuity.admissionProvider.snapshot().admission).toBeDefined(),
    );
    const restoreCountBeforeFocus = server.calls.filter(c => c.path === '/listing-continuity/restore').length;
    expect(restoreCountBeforeFocus).toBeGreaterThanOrEqual(1);
    await act(async () => {
      passiveAnonClone.win.dispatchEvent(new FocusEvent('focus'));
    });
    await waitFor(() =>
      expect(server.calls.filter(c => c.path === '/listing-continuity/restore').length).toBeGreaterThan(restoreCountBeforeFocus),
    );
    await waitFor(() =>
      expect(passiveAnonClone.continuity.admissionProvider.snapshot().admission).toBeDefined(),
    );
    // Passive clone read + focus MUST NOT rotate writerEpoch or displace original tab's writer.
    expect(server.getWriterEpoch()).toBe(1);
    unbindClone();
    passiveAnonClone.continuity.dispose();

    // Original tab continues editing under epoch 1 without going stale.
    editQuestion('Original tab draft v2');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
    expect(server.getWriterEpoch()).toBe(1);

    // Complete handoff in the original tab and verify a passive bound clone reconcile + focus also leaves writerEpoch untouched.
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(orig.continuity, 'orig-tab-bound'));
    await waitFor(() => expect(currentQuestion()).toBe('Original tab draft v2'));
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(3));
    expect(server.getWriterEpoch()).toBe(1);

    const passiveBoundClone = server.makeDocumentContinuity();
    const cloneCompletion = await passiveBoundClone.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(cloneCompletion.status).toBe('completed');
    await act(async () => {
      passiveBoundClone.win.dispatchEvent(new FocusEvent('focus'));
    });
    expect(server.getWriterEpoch()).toBe(1);
    passiveBoundClone.continuity.dispose();

    // Original bound tab continues editing under epoch 1 without going stale.
    editQuestion('Original tab bound draft v3');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(4));
    expect(server.getWriterEpoch()).toBe(1);

    view.unmount();
    server.disposeAll();
  });

  it('settles a committed-but-unacknowledged event in an independent-storage clone without displacing the original writer (anonymous and bound)', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    type JournalShape = { epoch: number; acceptedRevision: number; pendingEdit?: { eventId: string; nextRevision: number } };
    const readJournal = (storage: Storage) => JSON.parse(storage.getItem(LISTING_WRITER_JOURNAL)!) as JournalShape;
    const pathCallsSince = (from: number, path: string) => server.calls.slice(from).filter(c => c.path === path);

    let orig = server.makeDocumentContinuity();
    let view = render(renderMarketplaceSurface(orig.continuity, 'clone-orig'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    editQuestion('Anonymous draft v1');
    await screen.findByRole('button', { name: 'Ask allAI' });
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
    await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
    expect(server.getWriterEpoch()).toBe(1);

    // --- Anonymous: the server commits revision 2, but the original's acknowledgement is held.
    let releaseAnonAck!: () => void;
    server.injectFailure(LISTING_CHECKPOINT_EDIT_PATH, async execute => {
      const committed = await execute();
      await new Promise<void>(resolve => { releaseAnonAck = resolve; });
      return committed;
    });
    editQuestion('Anonymous draft v2 committed, ack held');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
    const anonPending = readJournal(sessionStorage).pendingEdit!;
    expect(anonPending.nextRevision).toBe(2);

    // Native clone receives an INDEPENDENT copy of sessionStorage, including the pending writer journal.
    const anonCloneStorage = copyStorage(sessionStorage);
    const anonCloneStart = server.calls.length;
    const anonClone = server.makeDocumentContinuity(anonCloneStorage);
    anonClone.continuity.admissionProvider.observeRoute(destination);
    const unbindAnonClone = anonClone.continuity.admissionProvider.bindResource!({ listingId, destination });
    await waitFor(() => expect(anonClone.continuity.admissionProvider.snapshot().admission).toBeDefined());
    const restoresBeforeFocus = pathCallsSince(anonCloneStart, '/listing-continuity/restore').length;
    await act(async () => { anonClone.win.dispatchEvent(new FocusEvent('focus')); });
    await waitFor(() =>
      expect(pathCallsSince(anonCloneStart, '/listing-continuity/restore').length).toBeGreaterThan(restoresBeforeFocus),
    );
    await waitFor(() => expect(anonClone.continuity.admissionProvider.snapshot().admission).toBeDefined());
    await act(async () => { anonClone.doc.dispatchEvent(new Event('visibilitychange')); });
    // Anonymous passive readback is restore-only: the clone neither settles nor activates, so it leaves its
    // inherited journal untouched and issues no edit, navigation or document activation of its own.
    expect(pathCallsSince(anonCloneStart, LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(0);
    expect(pathCallsSince(anonCloneStart, LISTING_CHECKPOINT_NAVIGATION_PATH)).toHaveLength(0);
    expect(pathCallsSince(anonCloneStart, LISTING_CHECKPOINT_DOCUMENT_PATH)).toHaveLength(0);
    expect(readJournal(anonCloneStorage).pendingEdit?.eventId).toBe(anonPending.eventId);
    expect(server.getWriterEpoch()).toBe(1);
    unbindAnonClone();
    anonClone.continuity.dispose();

    // Release the original acknowledgement: the original keeps its epoch and remains writable.
    await act(async () => { releaseAnonAck(); });
    await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
    editQuestion('Anonymous draft v3 after clone');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(3));
    expect(server.getWriterEpoch()).toBe(1);
    expect(readJournal(sessionStorage)).toMatchObject({ epoch: 1, acceptedRevision: 3 });

    // Original reload is complete.
    view.unmount();
    orig.continuity.dispose();
    orig = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(orig.continuity, 'clone-orig-anon-reload'));
    await waitFor(() => expect(currentQuestion()).toBe('Anonymous draft v3 after clone'));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false);
    editQuestion('Anonymous draft v4 after reload');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(4));

    // --- Bound: hand off in the original document, then hold a committed bound advance acknowledgement.
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(orig.continuity, 'clone-orig-bound'));
    await waitFor(() => expect(currentQuestion()).toBe('Anonymous draft v4 after reload'));
    await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1));
    await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
    const boundBaseline = server.getAcceptedEditRevision();
    const boundEpoch = server.getWriterEpoch();

    let releaseBoundAck!: () => void;
    server.injectFailure(LISTING_RETURN_ADVANCE_PATH, async execute => {
      const committed = await execute();
      await new Promise<void>(resolve => { releaseBoundAck = resolve; });
      return committed;
    });
    editQuestion('Bound draft committed, ack held');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(boundBaseline + 1));
    const boundPending = readJournal(sessionStorage).pendingEdit!;
    expect(boundPending.nextRevision).toBe(boundBaseline + 1);

    const boundCloneStorage = copyStorage(sessionStorage);
    const boundCloneStart = server.calls.length;
    const boundClone = server.makeDocumentContinuity(boundCloneStorage);
    const cloneCompletion = await boundClone.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(cloneCompletion).toMatchObject({ status: 'completed', readbackRevision: boundBaseline + 1 });
    await act(async () => { boundClone.win.dispatchEvent(new FocusEvent('focus')); });
    await act(async () => { await Promise.resolve(); });
    expect(readJournal(boundCloneStorage)).toMatchObject({ epoch: boundEpoch, acceptedRevision: boundBaseline + 1 });
    expect(readJournal(boundCloneStorage).pendingEdit).toBeUndefined();
    expect(pathCallsSince(boundCloneStart, LISTING_RETURN_ADVANCE_PATH).map(c => c.body)).toEqual([
      expect.objectContaining({ eventId: boundPending.eventId, recover: true }),
    ]);
    expect(pathCallsSince(boundCloneStart, LISTING_CHECKPOINT_DOCUMENT_PATH)).toHaveLength(0);
    expect(server.getWriterEpoch()).toBe(boundEpoch);
    boundClone.continuity.dispose();

    await act(async () => { releaseBoundAck(); });
    await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
    editQuestion('Bound draft after clone');
    await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(boundBaseline + 2));
    expect(server.getWriterEpoch()).toBe(boundEpoch);

    // Original bound reload is complete: draft, Q&A and a completed reconcile at the latest server revision.
    view.unmount();
    orig.continuity.dispose();
    advanceAuthSessionOwner(false);
    const reloadStart = server.calls.length;
    orig = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(orig.continuity, 'clone-orig-bound-reload'));
    await waitFor(() => expect(currentQuestion()).toBe('Bound draft after clone'));
    const reloadCompletion = await orig.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(reloadCompletion).toMatchObject({ status: 'completed', readbackRevision: boundBaseline + 2 });
    expect(pathCallsSince(reloadStart, LISTING_CHECKPOINT_DOCUMENT_PATH)).toHaveLength(0);
    expect(server.getWriterEpoch()).toBe(boundEpoch);

    // Zero automatic seller writes throughout.
    expect(writes.createInquiry).not.toHaveBeenCalled();
    expect(writes.replyToConversation).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });

  it('refuses a bound edit whose writer-journal evidence cannot be made durable and keeps the previous checkpoint recoverable', async () => {
    const server = createServerHarness();
    server.setHandoff({ accountId: buyerA, method: 'password' });
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');

    const doc1 = server.makeDocumentContinuity();
    let view = render(renderMarketplaceSurface(doc1.continuity, 'journal-fail-doc1'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    editQuestion('Durable bound draft');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
    await act(async () => { setAuth(buyerA, true); });
    view.rerender(renderMarketplaceSurface(doc1.continuity, 'journal-fail-authed'));
    await waitFor(() => expect(currentQuestion()).toBe('Durable bound draft'));
    await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1));
    await waitFor(() => expect(
      (JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as { pendingEdit?: unknown }).pendingEdit,
    ).toBeUndefined());
    const serverRevision = server.getAcceptedEditRevision();
    const slot = `ai-market:continuity:${flowId}`;
    const previousEnvelope = sessionStorage.getItem(slot);
    const previousJournal = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
    expect(previousEnvelope).toBeTruthy();

    // The sealed envelope write succeeds; the expanded writer-journal write is rejected (quota).
    const realSetItem = Storage.prototype.setItem;
    let rejectedJournalWrites = 0;
    let acceptedEnvelopeWrites = 0;
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
      if (name === LISTING_WRITER_JOURNAL) {
        rejectedJournalWrites += 1;
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      if (name === slot && value !== previousEnvelope) acceptedEnvelopeWrites += 1;
      return realSetItem.call(this, name, value);
    });
    const callsBeforeEdit = server.calls.length;
    editQuestion('Edit without durable recovery evidence');
    expect(acceptedEnvelopeWrites).toBeGreaterThanOrEqual(1);
    expect(rejectedJournalWrites).toBeGreaterThanOrEqual(1);
    // Explicitly failed acceptance: the previous recoverable envelope and journal are intact.
    expect(sessionStorage.getItem(slot)).toBe(previousEnvelope);
    expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(previousJournal);

    // No network delivery, then immediate document replacement.
    view.unmount();
    doc1.continuity.dispose();
    setItemSpy.mockRestore();
    expect(server.calls.slice(callsBeforeEdit).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(0);
    advanceAuthSessionOwner(false);

    const doc2 = server.makeDocumentContinuity();
    view = render(renderMarketplaceSurface(doc2.continuity, 'journal-fail-doc2'));
    await waitFor(() => expect(currentQuestion()).toBe('Durable bound draft'));
    const completion = await doc2.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(completion).toMatchObject({ status: 'completed', readbackRevision: serverRevision });
    expect(server.getAcceptedEditRevision()).toBe(serverRevision);
    expect(writes.createInquiry).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });

  describe('writer epoch acquisition proof and fenced-writer recovery (independent copied storage)', () => {
    type Journal = {
      epoch: number;
      activationId: string | null;
      acceptedRevision: number;
      acceptedEventId: string | null;
      pendingEdit?: { eventId: string; nextRevision: number; sealId?: string };
      pendingBoundRevision?: number;
      unsentSeal?: { revision: number; sealId: string };
      conflict?: { acceptedRevision: number; acceptedEventId: string | null };
    };
    const readJournal = (storage: Storage) => JSON.parse(storage.getItem(LISTING_WRITER_JOURNAL)!) as Journal;
    const slot = `ai-market:continuity:${flowId}`;

    function editThrough(admission: ListingAdmission, accountId: string | null, question: string): number {
      const opened = openListingCheckpoint(admission, accountId, () => true);
      if (!opened) throw new Error('checkpoint unavailable');
      try {
        const saved = opened.checkpoint.accept({ type: 'edit-question', question });
        if (saved.status !== 'accepted') throw new Error(`edit refused: ${saved.status}`);
        return saved.snapshot.revision;
      } finally {
        opened.checkpoint.release();
      }
    }

    function readThrough(admission: ListingAdmission, accountId: string | null) {
      const opened = openListingCheckpoint(admission, accountId, () => true);
      if (!opened) return;
      opened.checkpoint.release();
      return { question: opened.snapshot.draft.question, revision: opened.snapshot.revision };
    }

    async function anonymousOriginal(server: ReturnType<typeof createServerHarness>, key: string) {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
      const orig = server.makeDocumentContinuity();
      const view = render(renderMarketplaceSurface(orig.continuity, key));
      const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      await waitFor(() => expect(textarea.readOnly).toBe(false));
      editQuestion('Shared base text');
      await screen.findByRole('button', { name: 'Ask allAI' });
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(1));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      return { orig, view };
    }

    async function anonymousClone(server: ReturnType<typeof createServerHarness>, storage: Storage) {
      const clone = server.makeDocumentContinuity(storage);
      clone.continuity.admissionProvider.observeRoute(destination);
      const unbind = clone.continuity.admissionProvider.bindResource!({ listingId, destination });
      await waitFor(() => expect(clone.continuity.admissionProvider.snapshot().admission).toBeDefined());
      return { clone, unbind, admission: () => clone.continuity.admissionProvider.snapshot().admission! };
    }

    async function boundOriginal(server: ReturnType<typeof createServerHarness>, key: string) {
      const { orig, view } = await anonymousOriginal(server, key);
      fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
      await act(async () => { setAuth(buyerA, true); });
      view.rerender(renderMarketplaceSurface(orig.continuity, `${key}-bound`));
      await waitFor(() => expect(currentQuestion()).toBe('Shared base text'));
      await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(1));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      return { orig, view };
    }

    const nonRecoverDocumentsSince = (server: ReturnType<typeof createServerHarness>, from: number) =>
      server.calls.slice(from).filter(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH
        && (c.body as { recover?: boolean }).recover !== true);

    it("rejects a stale anonymous clone's acquisition without effect; the original keeps editing and reloads", async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      let { orig, view } = await anonymousOriginal(server, 'astra-anon');
      const baseEventId = server.getAcceptedEditEventId();

      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);
      expect(server.getWriterEpoch()).toBe(1);

      // The original advances after cloning.
      editQuestion('Original advanced after the clone');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      const custodyBefore = server.getCustody();
      const originalEdit = server.getAcceptedEditEventId();

      // The stale clone makes an explicit edit at the same revision number with different text.
      const cloneStart = server.calls.length;
      expect(editThrough(admission(), null, 'Stale clone edit')).toBe(2);
      await waitFor(() => expect(readJournal(cloneStorage).conflict).toEqual({
        acceptedRevision: 2,
        acceptedEventId: originalEdit,
      }));
      // It acquired only by naming its OWN last accepted edit, which the server rejected with no effect.
      expect(nonRecoverDocumentsSince(server, cloneStart).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch: 1, acceptedRevision: 1, acceptedEventId: baseEventId }),
      ]);
      expect(server.calls.slice(cloneStart).filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(0);
      expect(server.calls.slice(cloneStart).filter(c => c.path === LISTING_CHECKPOINT_NAVIGATION_PATH)).toHaveLength(0);
      expect(server.getCustody()).toEqual(custodyBefore);
      // Explicit, visible and recoverable: the clone keeps its own text and reports the conflict.
      expect(admission().writerConflict?.current()).toBe(true);
      expect(readThrough(admission(), null)).toEqual({ question: 'Stale clone edit', revision: 2 });
      // A further explicit clone edit performs no network write.
      const afterConflict = server.calls.length;
      editThrough(admission(), null, 'Stale clone edit, again');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(server.calls.slice(afterConflict).filter(c => c.path.startsWith('/listing-continuity/checkpoint'))).toHaveLength(0);
      unbind();
      clone.continuity.dispose();

      // The original keeps editing under its epoch and reloads completely.
      editQuestion('Original keeps editing');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(3));
      expect(server.getWriterEpoch()).toBe(1);
      view.unmount();
      orig.continuity.dispose();
      orig = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(orig.continuity, 'astra-anon-reload'));
      await waitFor(() => expect(currentQuestion()).toBe('Original keeps editing'));
      expect(screen.queryByText(copy.writerConflict)).toBeNull();
      editQuestion('Original after reload');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(4));
      expect(writes.createInquiry).not.toHaveBeenCalled();
      view.unmount();
      server.disposeAll();
    });

    it("rejects a stale bound clone's acquisition without effect; the original keeps editing and reloads completed", async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      let { orig, view } = await boundOriginal(server, 'astra-bound');
      const boundBase = server.getAcceptedEditRevision();
      const baseEventId = server.getAcceptedEditEventId();
      const epoch = server.getWriterEpoch();

      const cloneStorage = copyStorage(sessionStorage);
      const clone = server.makeDocumentContinuity(cloneStorage);
      const cloneCompletion = await clone.continuity.returnAdapter.reconcile(
        { document, pathname: destination },
        new AbortController().signal,
      );
      expect(cloneCompletion).toMatchObject({ status: 'completed', readbackRevision: boundBase });
      if (cloneCompletion.status !== 'completed') throw new Error('Expected completed clone readback');
      expect(server.getWriterEpoch()).toBe(epoch);

      editQuestion('Original bound edit after the clone');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(boundBase + 1));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      const custodyBefore = server.getCustody();
      const originalEdit = server.getAcceptedEditEventId();

      const cloneStart = server.calls.length;
      expect(editThrough(cloneCompletion.admission, buyerA, 'Stale bound clone edit')).toBe(boundBase + 1);
      await waitFor(() => expect(readJournal(cloneStorage).conflict).toEqual({
        acceptedRevision: boundBase + 1,
        acceptedEventId: originalEdit,
      }));
      expect(nonRecoverDocumentsSince(server, cloneStart).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch, acceptedRevision: boundBase, acceptedEventId: baseEventId }),
      ]);
      expect(server.calls.slice(cloneStart).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH)).toHaveLength(0);
      expect(server.getCustody()).toEqual(custodyBefore);
      expect(cloneCompletion.admission.writerConflict?.current()).toBe(true);
      expect(readThrough(cloneCompletion.admission, buyerA)).toEqual({
        question: 'Stale bound clone edit',
        revision: boundBase + 1,
      });
      clone.continuity.dispose();

      editQuestion('Original bound keeps editing');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(boundBase + 2));
      expect(server.getWriterEpoch()).toBe(epoch);

      view.unmount();
      orig.continuity.dispose();
      advanceAuthSessionOwner(false);
      orig = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(orig.continuity, 'astra-bound-reload'));
      await waitFor(() => expect(currentQuestion()).toBe('Original bound keeps editing'));
      const reload = await orig.continuity.returnAdapter.reconcile(
        { document, pathname: destination },
        new AbortController().signal,
      );
      expect(reload).toMatchObject({ status: 'completed', readbackRevision: boundBase + 2 });
      expect(server.getWriterEpoch()).toBe(epoch);
      expect(writes.createInquiry).not.toHaveBeenCalled();
      view.unmount();
      server.disposeAll();
    });

    it.each(['original-first', 'clone-first'] as const)(
      "recovers the original after a clone copies an in-flight edit plus a later sealed edit (%s)",
      async order => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        let { orig, view } = await boundOriginal(server, `fable-${order}`);
        const base = server.getAcceptedEditRevision();
        const epoch = server.getWriterEpoch();

        // E1 (base+1) commits but its acknowledgement is held; base+2 is sealed locally behind it.
        let releaseE1!: () => void;
        server.injectFailure(LISTING_RETURN_ADVANCE_PATH, async execute => {
          const committed = await execute();
          await new Promise<void>(resolve => { releaseE1 = resolve; });
          return committed;
        });
        editQuestion('Fable E1 in flight');
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
        editQuestion('Fable N+2 sealed behind E1');
        await waitFor(() => expect(readJournal(sessionStorage).pendingBoundRevision).toBe(base + 2));
        const copied = readJournal(sessionStorage);
        expect(copied.pendingEdit?.nextRevision).toBe(base + 1);
        expect(copied.unsentSeal?.revision).toBe(base + 2);
        const cloneStorage = copyStorage(sessionStorage);

        const reconcileClone = async () => {
          const clone = server.makeDocumentContinuity(cloneStorage);
          const completion = await clone.continuity.returnAdapter.reconcile(
            { document, pathname: destination },
            new AbortController().signal,
          );
          clone.continuity.dispose();
          return completion;
        };

        let cloneCompletion: Awaited<ReturnType<typeof reconcileClone>>;
        if (order === 'original-first') {
          await act(async () => { releaseE1(); });
          await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 2));
          await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
          const cloneStart = server.calls.length;
          cloneCompletion = await reconcileClone();
          // The clone reads back the original's N+2 as its own copied seal: no acquisition, no epoch change.
          expect(cloneCompletion).toMatchObject({ status: 'completed', readbackRevision: base + 2 });
          expect(nonRecoverDocumentsSince(server, cloneStart)).toHaveLength(0);
          expect(server.getWriterEpoch()).toBe(epoch);
        } else {
          // The clone reconciles first. It only reads: it shows its copied N+2 unsent and takes no epoch.
          const cloneStart = server.calls.length;
          cloneCompletion = await reconcileClone();
          expect(cloneCompletion).toMatchObject({ status: 'completed', readbackRevision: base + 2 });
          expect(nonRecoverDocumentsSince(server, cloneStart)).toHaveLength(0);
          expect(server.calls.slice(cloneStart).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
            && (c.body as { recover?: boolean }).recover !== true)).toHaveLength(0);
          expect(server.getWriterEpoch()).toBe(epoch);
          expect(server.getAcceptedEditRevision()).toBe(base + 1);
          await act(async () => { releaseE1(); });
          // The undisturbed original delivers its own N+2 under its own epoch.
          await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 2));
          await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
          expect(readJournal(sessionStorage).conflict).toBeUndefined();
          expect(server.getWriterEpoch()).toBe(epoch);
        }
        expect(server.getAcceptedEditRevision()).toBe(base + 2);

        // The original's next edit reaches the server.
        editQuestion('Fable original next edit');
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 3));
        expect(readJournal(sessionStorage).conflict).toBeUndefined();
        expect(screen.queryByText(copy.writerConflict)).toBeNull();

        // The original's reload returns completed at the latest revision.
        view.unmount();
        orig.continuity.dispose();
        advanceAuthSessionOwner(false);
        orig = server.makeDocumentContinuity();
        view = render(renderMarketplaceSurface(orig.continuity, `fable-${order}-reload`));
        await waitFor(() => expect(currentQuestion()).toBe('Fable original next edit'));
        const reload = await orig.continuity.returnAdapter.reconcile(
          { document, pathname: destination },
          new AbortController().signal,
        );
        expect(reload).toMatchObject({ status: 'completed', readbackRevision: base + 3 });
        expect(writes.createInquiry).not.toHaveBeenCalled();
        expect(writes.replyToConversation).not.toHaveBeenCalled();
        view.unmount();
        server.disposeAll();
      },
    );

    /**
     * E1 commits at N+1 with its reply held, N+2 is sealed behind it, a clone copies storage, then the original seals
     * N+3 while E1 is still outstanding.
     */
    async function heldE1WithCopiedN2(server: ReturnType<typeof createServerHarness>, key: string) {
      const { orig, view } = await boundOriginal(server, key);
      const base = server.getAcceptedEditRevision();
      const epoch = server.getWriterEpoch();
      let releaseE1!: () => void;
      server.injectFailure(LISTING_RETURN_ADVANCE_PATH, async execute => {
        const committed = await execute();
        await new Promise<void>(resolve => { releaseE1 = resolve; });
        return committed;
      });
      editQuestion('E1 in flight');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
      const e1 = server.getAcceptedEditEventId();
      editQuestion('N+2 sealed behind E1');
      await waitFor(() => expect(readJournal(sessionStorage).unsentSeal?.revision).toBe(base + 2));
      const cloneStorage = copyStorage(sessionStorage);
      editQuestion('N+3 sealed by the original');
      await waitFor(() => expect(readJournal(sessionStorage).unsentSeal?.revision).toBe(base + 3));
      // Every earlier unsettled seal stays recognisable (E1's and N+2's), not only the latest.
      expect(readJournal(sessionStorage).pendingEdit?.nextRevision).toBe(base + 1);
      expect((readJournal(sessionStorage) as { priorSeals?: Array<{ revision: number }> }).priorSeals?.map(seal => seal.revision))
        .toEqual([base + 1, base + 2]);
      return { orig, view, base, epoch, e1, cloneStorage, releaseE1: () => releaseE1() };
    }

    const cloneWritesSince = (server: ReturnType<typeof createServerHarness>, from: number) =>
      server.calls.slice(from).filter(c => (c.path === LISTING_RETURN_ADVANCE_PATH || c.path === LISTING_CHECKPOINT_EDIT_PATH
        || c.path === LISTING_CHECKPOINT_NAVIGATION_PATH || c.path === LISTING_CHECKPOINT_DOCUMENT_PATH)
        && (c.body as { recover?: boolean }).recover !== true);

    it.each(['reported', 'absent'] as const)(
      'keeps a passive clone read-only while the original delivers N+3 after its held E1 reply, with no false conflict (accepted event %s)',
      async field => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      server.setReportAcceptedEvent(field === 'reported');
      let { orig, view, base, epoch, e1, cloneStorage, releaseE1 } = await heldE1WithCopiedN2(server, `passive-n3-${field}`);
      const custodyBefore = server.getCustody();

      // The passive clone reconciles, is focused, and reloads completely, all while E1's reply is held.
      const cloneStart = server.calls.length;
      let clone = server.makeDocumentContinuity(cloneStorage);
      const first = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      // Its own copied text is shown at N+2, unsent: the server still holds E1 at N+1.
      expect(first).toMatchObject({ status: 'completed', readbackRevision: base + 2 });
      if (first.status !== 'completed') throw new Error('Expected the clone to show its own text');
      expect(readThrough(first.admission, buyerA)).toEqual({ question: 'N+2 sealed behind E1', revision: base + 2 });
      await act(async () => { clone.win.dispatchEvent(new FocusEvent('focus')); });
      await settle();
      clone.continuity.dispose();
      clone = server.makeDocumentContinuity(cloneStorage);
      const reloaded = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      expect(reloaded).toMatchObject({ status: 'completed', readbackRevision: base + 2 });
      await act(async () => { clone.win.dispatchEvent(new FocusEvent('focus')); });
      await settle();
      // Zero epoch changes, zero advances and zero acquisitions from the clone.
      expect(cloneWritesSince(server, cloneStart)).toHaveLength(0);
      expect(server.getCustody()).toEqual(custodyBefore);
      expect(server.getAcceptedEditEventId()).toBe(e1);
      expect(readJournal(cloneStorage)).toMatchObject({ acceptedRevision: base + 1, unsentSeal: { revision: base + 2 } });
      expect(readJournal(cloneStorage).conflict).toBeUndefined();
      clone.continuity.dispose();

      // E1's reply arrives: the original delivers N+3 under its own epoch.
      await act(async () => { releaseE1(); });
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 3));
      expect(server.getWriterEpoch()).toBe(epoch);
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      expect(readJournal(sessionStorage).conflict).toBeUndefined();
      expect(screen.queryByText(copy.writerConflict)).toBeNull();

      // Further edits work, and a complete reload works.
      editQuestion('Original after the passive clone');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 4));
      expect(server.getWriterEpoch()).toBe(epoch);
      ({ orig, view } = await reloadBound(server, `passive-n3-${field}-reload`, { orig, view }));
      await waitFor(() => expect(currentQuestion()).toBe('Original after the passive clone'));
      const reload = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      expect(reload).toMatchObject({ status: 'completed', readbackRevision: base + 4 });
      expect(screen.queryByText(copy.writerConflict)).toBeNull();
      expect(writes.createInquiry).not.toHaveBeenCalled();
      view.unmount();
      server.disposeAll();
      },
    );

    it('lets exactly one side continue when the customer edits in the clone: the other shows the conflict with its own text', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view, base, epoch, cloneStorage, releaseE1 } = await heldE1WithCopiedN2(server, 'explicit-clone');
      const clone = server.makeDocumentContinuity(cloneStorage);
      const completion = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      if (completion.status !== 'completed') throw new Error('Expected the clone to show its own text');
      expect(server.getWriterEpoch()).toBe(epoch);

      // An explicit edit in the clone: only now may it acquire, by naming the real accepted edit (E1 at N+1).
      const cloneStart = server.calls.length;
      expect(editThrough(completion.admission, buyerA, 'Clone explicit text')).toBe(base + 3);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 3));
      expect(nonRecoverDocumentsSince(server, cloneStart).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch, acceptedRevision: base + 1 }),
      ]);
      const cloneEdit = server.getAcceptedEditEventId();

      // The original's N+3 is fenced by the clone's different N+3: it stops in conflict and keeps its text.
      await act(async () => { releaseE1(); });
      await waitFor(() => expect(readJournal(sessionStorage).conflict).toEqual({ acceptedRevision: base + 3, acceptedEventId: cloneEdit }));
      expect(await screen.findByText(copy.writerConflictSignedIn)).toBeTruthy();
      expect(currentQuestion()).toBe('N+3 sealed by the original');
      expect(server.getAcceptedEditEventId()).toBe(cloneEdit);
      expect(readThrough(completion.admission, buyerA)).toEqual({ question: 'Clone explicit text', revision: base + 3 });

      // The clone continues; the original writes nothing more.
      const originalStart = server.calls.length;
      editQuestion('Original text after the conflict');
      expect(editThrough(completion.admission, buyerA, 'Clone continues')).toBe(base + 4);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 4));
      await settle();
      expect(readThrough(completion.admission, buyerA)?.question).toBe('Clone continues');
      expect(currentQuestion()).toBe('Original text after the conflict');
      expect(readJournal(cloneStorage).conflict).toBeUndefined();
      expect(server.calls.slice(originalStart).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
        && (c.body as { epoch: number }).epoch === epoch)).toHaveLength(0);
      clone.continuity.dispose();
      view.unmount();
      server.disposeAll();
    });

    it('recognises its own earlier seal when a copy sends it, then delivers its later seal without a conflict', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view, base, epoch, cloneStorage, releaseE1 } = await heldE1WithCopiedN2(server, 'copied-n2-sent');
      const clone = server.makeDocumentContinuity(cloneStorage);
      const completion = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      if (completion.status !== 'completed') throw new Error('Expected the clone to show its own text');
      // The customer sends from the clone without editing: it delivers the copied N+2 (the original's own seal).
      await completion.admission.streamQuestion('Copied question', 'en', new AbortController().signal).catch(() => undefined);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 2));
      expect(server.getWriterEpoch()).toBe(epoch + 1);
      clone.continuity.dispose();

      // The original names that N+2 as its own earlier seal, re-acquires from it and delivers N+3.
      await act(async () => { releaseE1(); });
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 3));
      expect(readJournal(sessionStorage).conflict).toBeUndefined();
      expect(screen.queryByText(copy.writerConflictSignedIn)).toBeNull();
      expect(currentQuestion()).toBe('N+3 sealed by the original');
      editQuestion('Original keeps going');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 4));
      view.unmount();
      server.disposeAll();
    });

    it.each(['reported', 'absent'] as const)(
      'treats a copy with different content at the server revision as a conflict when the accepted event is %s',
      async mode => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        server.setReportAcceptedEvent(mode === 'reported');
        const { view } = await boundOriginal(server, `same-rev-${mode}`);
        const base = server.getAcceptedEditRevision();
        const cloneStorage = copyStorage(sessionStorage);
        let clone = server.makeDocumentContinuity(cloneStorage);
        const first = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
        if (first.status !== 'completed') throw new Error('Expected the clone readback');
        // The clone seals different text at N+1 and is replaced before its first delivery attempt.
        expect(editThrough(first.admission, buyerA, 'Clone text at N+1')).toBe(base + 1);
        clone.continuity.dispose();
        expect(readJournal(cloneStorage).conflict).toBeUndefined();
        // The original's own N+1 is accepted.
        editQuestion('Original text at N+1');
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
        const originalEdit = server.getAcceptedEditEventId();
        const custody = server.getCustody();

        const start = server.calls.length;
        clone = server.makeDocumentContinuity(cloneStorage);
        const reloaded = await clone.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
        if (mode === 'reported') {
          // Same revision, different identity: a conflict with its own text, never a completed readback.
          expect(reloaded.status).not.toBe('completed');
          expect(readJournal(cloneStorage).conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: originalEdit });
          expect(clone.continuity.returnAdapter.conflictText?.current()).toMatchObject({
            listingId, destination, question: 'Clone text at N+1',
          });
        } else {
          // Without the field the server's identity is unknown here: today's behaviour is kept.
          expect(reloaded).toMatchObject({ status: 'completed', readbackRevision: base + 1 });
          expect(readJournal(cloneStorage).conflict).toBeUndefined();
        }
        expect(writesSince(server, start)).toHaveLength(0);
        expect(server.getCustody()).toEqual(custody);
        clone.continuity.dispose();

        // The original's own reload with the field present is still completed (its identity matches).
        expect(currentQuestion()).toBe('Original text at N+1');
        view.unmount();
        server.disposeAll();
      },
    );

    it('completes the original reload when the reported accepted event is its own', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      server.setReportAcceptedEvent(true);
      let { orig, view } = await boundOriginal(server, 'own-event-reported');
      editQuestion('Own accepted text');
      const base = server.getAcceptedEditRevision();
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      ({ orig, view } = await reloadBound(server, 'own-event-reported-reload', { orig, view }));
      await waitFor(() => expect(currentQuestion()).toBe('Own accepted text'));
      const reload = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      expect(reload).toMatchObject({ status: 'completed', readbackRevision: base + 1 });
      expect(readJournal(sessionStorage).conflict).toBeUndefined();
      view.unmount();
      server.disposeAll();
    });

    it('remembers a bounded, ordered set of unsettled seal identities and drops the oldest at the bound', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await boundOriginal(server, 'seal-bound');
      const base = server.getAcceptedEditRevision();
      let releaseE1!: () => void;
      server.injectFailure(LISTING_RETURN_ADVANCE_PATH, async execute => {
        const committed = await execute();
        await new Promise<void>(resolve => { releaseE1 = resolve; });
        return committed;
      });
      editQuestion('E1');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
      for (let i = 2; i <= 40; i++) editQuestion(`Seal ${i}`);
      const journal = readJournal(sessionStorage) as Journal & { priorSeals?: Array<{ revision: number; sealId: string }>; sealFloor?: number };
      expect(journal.unsentSeal?.revision).toBe(base + 40);
      // 32 identities in total: the latest plus 31 earlier ones, ascending; identity only, no text.
      expect(journal.priorSeals).toHaveLength(31);
      expect(journal.priorSeals!.map(seal => seal.revision)).toEqual(Array.from({ length: 31 }, (_, i) => base + 9 + i));
      expect(journal.sealFloor).toBe(base + 8);
      expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!.length).toBeLessThan(8192);
      expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).not.toContain('Seal ');
      await act(async () => { releaseE1(); });
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 40));
      await waitFor(() => expect(readJournal(sessionStorage).pendingEdit).toBeUndefined());
      const settled = readJournal(sessionStorage) as Journal & { priorSeals?: unknown; sealFloor?: unknown };
      expect(settled.priorSeals).toBeUndefined();
      expect(settled.sealFloor).toBeUndefined();
      view.unmount();
      server.disposeAll();
    });

    it("re-acquires by naming the accepted edit its sealed edit descends from and re-sends it under a new eventId", async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'rebase');
      const baseEventId = server.getAcceptedEditEventId();
      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);

      // The clone takes the epoch for an explicit edit whose delivery never reaches the server.
      server.injectFailure(LISTING_CHECKPOINT_EDIT_PATH, 'network');
      editThrough(admission(), null, 'Clone edit lost in transit');
      await waitFor(() => expect(server.getWriterEpoch()).toBe(2));
      await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(2));
      expect(server.getAcceptedEditRevision()).toBe(1);

      // The original's next edit is fenced. The server still names the edit it descends from, so it acquires by
      // naming that edit and re-sends the same seal under a NEW eventId.
      const start = server.calls.length;
      editQuestion('Original sealed edit');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
      const edits = server.calls.slice(start).filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)
        .map(c => c.body as { eventId: string; epoch: number; previousEventId: string | null; nextRevision: number });
      expect(edits).toHaveLength(2);
      expect(edits[0]).toMatchObject({ epoch: 1, previousEventId: baseEventId, nextRevision: 2 });
      expect(edits[1]).toMatchObject({ epoch: 3, previousEventId: baseEventId, nextRevision: 2 });
      expect(edits[1].eventId).not.toBe(edits[0].eventId);
      expect(server.getAcceptedEditEventId()).toBe(edits[1].eventId);
      expect(server.calls.slice(start).filter(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch: 0, recover: true }),
        expect.objectContaining({ epoch: 2, acceptedRevision: 1, acceptedEventId: baseEventId }),
      ]);
      expect(server.getWriterEpoch()).toBe(3);
      expect(readJournal(sessionStorage).conflict).toBeUndefined();

      // The clone's later attempt is fenced by a foreign edit and stops in conflict, keeping its text.
      editThrough(admission(), null, 'Clone edit after the original re-acquired');
      await waitFor(() => expect(readJournal(cloneStorage).conflict).toEqual({
        acceptedRevision: 2,
        acceptedEventId: edits[1].eventId,
      }));
      expect(server.getWriterEpoch()).toBe(3);
      expect(server.getAcceptedEditEventId()).toBe(edits[1].eventId);
      expect(readThrough(admission(), null)?.question).toBe('Clone edit after the original re-acquired');

      editQuestion('Original continues');
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(3));
      unbind();
      clone.continuity.dispose();
      view.unmount();
      server.disposeAll();
    });

    it('keeps both texts when two copies seal different content at the same revision, with a visible conflict', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      let { orig, view } = await anonymousOriginal(server, 'same-rev');
      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);

      // The clone edits first and legitimately acquires by naming the shared accepted edit.
      expect(editThrough(admission(), null, 'Clone text B')).toBe(2);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
      await waitFor(() => expect(readJournal(cloneStorage).pendingEdit).toBeUndefined());
      const cloneEdit = server.getAcceptedEditEventId();
      const custodyAfterClone = server.getCustody();
      expect(custodyAfterClone.epoch).toBe(2);

      // The original then seals different text at the same revision number; its edit is fenced.
      const origStart = server.calls.length;
      editQuestion('Original text A');
      await waitFor(() => expect(readJournal(sessionStorage).conflict).toEqual({
        acceptedRevision: 2,
        acceptedEventId: cloneEdit,
      }));
      expect(await screen.findByText(copy.writerConflict)).toBeTruthy();
      expect(currentQuestion()).toBe('Original text A');
      // Recovery read the projection through recover:true only; no takeover of the clone's edit.
      expect(nonRecoverDocumentsSince(server, origStart)).toHaveLength(0);
      expect(server.calls.slice(origStart).filter(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH).map(c => c.body))
        .toEqual([expect.objectContaining({ epoch: 0, recover: true })]);
      expect(server.getCustody()).toEqual(custodyAfterClone);

      // Neither text is lost: the clone's text is current on the server and in the clone; the original keeps its own.
      expect(readThrough(admission(), null)).toEqual({ question: 'Clone text B', revision: 2 });
      editQuestion('Original text A, still local');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(server.getCustody()).toEqual(custodyAfterClone);
      unbind();
      clone.continuity.dispose();

      // The conflict and the original's own text survive its reload.
      view.unmount();
      orig.continuity.dispose();
      orig = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(orig.continuity, 'same-rev-reload'));
      await waitFor(() => expect(currentQuestion()).toBe('Original text A, still local'));
      expect(await screen.findByText(copy.writerConflict)).toBeTruthy();
      expect(server.getCustody()).toEqual(custodyAfterClone);
      expect(sessionStorage.getItem(slot)).not.toBe(cloneStorage.getItem(slot));
      expect(writes.createInquiry).not.toHaveBeenCalled();
      view.unmount();
      server.disposeAll();
    });

    function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
      const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText ? { writeText } : undefined });
      return () => {
        if (original) Object.defineProperty(navigator, 'clipboard', original);
        else delete (navigator as { clipboard?: unknown }).clipboard;
      };
    }

    const writesSince = (server: ReturnType<typeof createServerHarness>, from: number) =>
      server.calls.slice(from).filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH
        || c.path === LISTING_RETURN_ADVANCE_PATH || c.path === LISTING_CHECKPOINT_NAVIGATION_PATH
        || (c.path === LISTING_CHECKPOINT_DOCUMENT_PATH && (c.body as { recover?: boolean }).recover !== true));

    /** Two independent copies of a bound tab; the clone's edit is accepted, then the original seals its own text. */
    async function boundConflict(server: ReturnType<typeof createServerHarness>, key: string, mode: 'equal' | 'ahead') {
      const { orig, view } = await boundOriginal(server, key);
      const base = server.getAcceptedEditRevision();
      const cloneStorage = copyStorage(sessionStorage);
      const clone = server.makeDocumentContinuity(cloneStorage);
      const cloneCompletion = await clone.continuity.returnAdapter.reconcile(
        { document, pathname: destination },
        new AbortController().signal,
      );
      if (cloneCompletion.status !== 'completed') throw new Error('Expected completed clone readback');
      expect(editThrough(cloneCompletion.admission, buyerA, 'Clone bound text')).toBe(base + 1);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 1));
      await waitFor(() => expect(readJournal(cloneStorage).pendingEdit).toBeUndefined());
      editQuestion('Original bound text');
      await waitFor(() => expect(readJournal(sessionStorage).conflict).toBeDefined());
      if (mode === 'ahead') editQuestion('Original bound text, written later');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      const own = mode === 'ahead' ? 'Original bound text, written later' : 'Original bound text';
      expect(readJournal(sessionStorage).unsentSeal?.revision).toBe(mode === 'ahead' ? base + 2 : base + 1);
      return { orig, view, base, clone, cloneStorage, cloneAdmission: cloneCompletion.admission, own };
    }

    async function reloadBound(server: ReturnType<typeof createServerHarness>, key: string,
      previous: { orig: { continuity: MarketplaceListingContinuity }; view: ReturnType<typeof render> }) {
      previous.view.unmount();
      previous.orig.continuity.dispose();
      advanceAuthSessionOwner(false);
      const orig = server.makeDocumentContinuity();
      const view = render(renderMarketplaceSurface(orig.continuity, key));
      return { orig, view };
    }

    it('copies only the text this tab shows, confirms it, selects it when the clipboard is refused and offers nothing when empty', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'copy-own');
      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);
      expect(editThrough(admission(), null, 'Clone text B')).toBe(2);
      await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
      await waitFor(() => expect(readJournal(cloneStorage).pendingEdit).toBeUndefined());
      editQuestion('My own text A');
      await waitFor(() => expect(readJournal(sessionStorage).conflict).toBeDefined());
      expect((await screen.findByText(copy.writerConflict)).getAttribute('role')).toBe('alert');
      const start = server.calls.length;

      // A native, enabled, focusable button whose accessible name says the result.
      const button = screen.getByRole<HTMLButtonElement>('button', { name: copy.copyOwnQuestion });
      expect(button.tagName).toBe('BUTTON');
      expect(button.type).toBe('button');
      expect(button.disabled).toBe(false);
      expect(button.tabIndex).toBe(0);
      button.focus();
      expect(document.activeElement).toBe(button);

      // Success: exactly the visible text, with a visible confirmation announced politely.
      const writeText = vi.fn(async (_text: string) => undefined);
      let restoreClipboard = stubClipboard(writeText);
      await act(async () => { fireEvent.click(button); });
      expect(writeText).toHaveBeenCalledExactlyOnceWith('My own text A');
      expect((await screen.findByText(copy.ownQuestionCopied)).getAttribute('role')).toBe('status');
      restoreClipboard();

      // The confirmation belongs to the copied text only.
      editQuestion('My own text A, edited');
      expect(screen.queryByText(copy.ownQuestionCopied)).toBeNull();

      // Refused clipboard: the visible text is selected in the question field for the reader to copy.
      const refused = vi.fn(async (_text: string) => { throw new DOMException('Denied', 'NotAllowedError'); });
      restoreClipboard = stubClipboard(refused);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
      expect(refused).toHaveBeenCalledExactlyOnceWith('My own text A, edited');
      expect((await screen.findByText(copy.ownQuestionSelected)).getAttribute('role')).toBe('status');
      const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      expect(document.activeElement).toBe(field);
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('My own text A, edited');
      restoreClipboard();

      // No clipboard at all takes the same path.
      editQuestion('My own text A, once more');
      restoreClipboard = stubClipboard(undefined);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
      expect(await screen.findByText(copy.ownQuestionSelected)).toBeTruthy();
      expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('My own text A, once more');
      restoreClipboard();

      // Nothing to copy: no button, the conflict stays visible.
      editQuestion('');
      expect(screen.getByText(copy.writerConflict)).toBeTruthy();
      expect(screen.queryByRole('button', { name: copy.copyOwnQuestion })).toBeNull();

      // Copying never wrote anywhere and never touched the other tab.
      expect(server.calls.slice(start).filter(c => c.path.startsWith('/listing-continuity/checkpoint'))).toHaveLength(0);
      expect(readThrough(admission(), null)).toEqual({ question: 'Clone text B', revision: 2 });
      unbind();
      clone.continuity.dispose();
      view.unmount();
      server.disposeAll();
    });

    it.each([
      ['equal', 'reported'], ['ahead', 'reported'], ['equal', 'absent'], ['ahead', 'absent'],
    ] as const)(
      "shows this tab's own sealed text after a reload of a divergent bound tab, not saved for sign-in (%s, accepted event %s)",
      async (mode, field) => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        server.setReportAcceptedEvent(field === 'reported');
        const conflict = await boundConflict(server, `bound-reload-${mode}-${field}`, mode);
        const { base, clone, cloneStorage, cloneAdmission, own } = conflict;
        const custody = server.getCustody();
        const minimumRevision = server.getMinimumRevision();
        const journal = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
        const sealedSlot = sessionStorage.getItem(slot);
        const cloneSlot = cloneStorage.getItem(slot);
        const cloneJournal = cloneStorage.getItem(LISTING_WRITER_JOURNAL);
        clone.continuity.dispose();

        const start = server.calls.length;
        const { view } = await reloadBound(server, `bound-reload-${mode}-${field}-reload`, conflict);
        await waitFor(() => expect(currentQuestion()).toBe(own));
        const textbox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
        if (mode === 'equal' && field === 'absent') {
          // An older server does not say whose edit it holds at this revision: the existing verified admission shows
          // the seal with the conflict this tab already recorded.
          expect(await screen.findByText(copy.writerConflictSignedIn)).toBeTruthy();
          expect(screen.queryByText(copy.writerConflictReloadedSignedIn)).toBeNull();
        } else {
          // Ahead of the server, or at its revision when the server says the edit there is another tab's: never an
          // ordinary admission. Shown read-only, marked as not saved, with no action that writes.
          expect((await screen.findByText(copy.writerConflictReloadedSignedIn)).getAttribute('role')).toBe('alert');
          expect(screen.queryByText(copy.writerConflictSignedIn)).toBeNull();
          expect(textbox.readOnly).toBe(true);
          expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
          expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
          for (const line of [copy.qaUnavailable, copy.qaUnavailableWithText, copy.qaEnded, copy.qaEndedWithDraft]) expect(screen.queryByText(line)).toBeNull();
        }
        const writeText = vi.fn(async (_text: string) => undefined);
        const restoreClipboard = stubClipboard(writeText);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
        expect(writeText).toHaveBeenCalledExactlyOnceWith(own);
        expect(await screen.findByText(copy.ownQuestionCopied)).toBeTruthy();
        restoreClipboard();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

        // Nothing was written, no floor moved, and the other tab's edit and text are untouched.
        expect(writesSince(server, start)).toHaveLength(0);
        expect(server.getCustody()).toEqual(custody);
        expect(server.getAcceptedEditRevision()).toBe(base + 1);
        expect(server.getMinimumRevision()).toBe(minimumRevision);
        expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(journal);
        expect(sessionStorage.getItem(slot)).toBe(sealedSlot);
        expect(cloneStorage.getItem(slot)).toBe(cloneSlot);
        expect(cloneStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(cloneJournal);
        expect(readThrough(cloneAdmission, buyerA)).toBeUndefined();
        const cloneAgain = server.makeDocumentContinuity(cloneStorage);
        const cloneReload = await cloneAgain.continuity.returnAdapter.reconcile(
          { document, pathname: destination },
          new AbortController().signal,
        );
        if (cloneReload.status !== 'completed') throw new Error('Expected the other tab to reload completed');
        expect(readThrough(cloneReload.admission, buyerA)).toEqual({ question: 'Clone bound text', revision: base + 1 });
        cloneAgain.continuity.dispose();
        expect(writes.createInquiry).not.toHaveBeenCalled();
        view.unmount();
        server.disposeAll();
      },
    );

    it('shows nothing after a bound reload when a revision floor is above the conflicted seal', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const conflict = await boundConflict(server, 'bound-floor', 'ahead');
      conflict.clone.continuity.dispose();
      server.setMinimumRevision(conflict.base + 3);
      const journal = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
      const start = server.calls.length;
      const { orig, view } = await reloadBound(server, 'bound-floor-reload', conflict);
      const result = await orig.continuity.returnAdapter.reconcile(
        { document, pathname: destination },
        new AbortController().signal,
      );
      expect(result.status).not.toBe('completed');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(currentQuestion()).toBe('');
      expect(screen.queryByText(copy.writerConflictReloaded)).toBeNull();
      expect(screen.queryByText(conflict.own)).toBeNull();
      expect(screen.queryByRole('button', { name: copy.copyOwnQuestion })).toBeNull();
      expect(orig.continuity.returnAdapter.conflictText?.current()).toBeUndefined();
      expect(writesSince(server, start)).toHaveLength(0);
      expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(journal);
      view.unmount();
      server.disposeAll();
    });

    it.each(['equal', 'ahead'] as const)(
      "shows this tab's own text after a reload of a divergent anonymous tab (%s)",
      async mode => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        const original = await anonymousOriginal(server, `anon-reload-${mode}`);
        const cloneStorage = copyStorage(sessionStorage);
        const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);
        expect(editThrough(admission(), null, 'Clone anonymous text')).toBe(2);
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(2));
        await waitFor(() => expect(readJournal(cloneStorage).pendingEdit).toBeUndefined());
        editQuestion('Original anonymous text');
        await waitFor(() => expect(readJournal(sessionStorage).conflict).toBeDefined());
        if (mode === 'ahead') editQuestion('Original anonymous text, written later');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
        const own = mode === 'ahead' ? 'Original anonymous text, written later' : 'Original anonymous text';
        // The journal keeps the conflicted seal; a later anonymous edit is sealed in this tab's slot only.
        expect(readJournal(sessionStorage).unsentSeal?.revision).toBe(2);
        expect(server.getAcceptedEditRevision()).toBe(2);
        const custody = server.getCustody();
        const journal = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
        const cloneSlot = cloneStorage.getItem(slot);
        unbind();
        clone.continuity.dispose();

        original.view.unmount();
        original.orig.continuity.dispose();
        const start = server.calls.length;
        const orig = server.makeDocumentContinuity();
        const view = render(renderMarketplaceSurface(orig.continuity, `anon-reload-${mode}-reload`));
        await waitFor(() => expect(currentQuestion()).toBe(own));
        expect(await screen.findByText(copy.writerConflict)).toBeTruthy();
        const writeText = vi.fn(async (_text: string) => undefined);
        const restoreClipboard = stubClipboard(writeText);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
        expect(writeText).toHaveBeenCalledExactlyOnceWith(own);
        restoreClipboard();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
        expect(writesSince(server, start)).toHaveLength(0);
        expect(server.getCustody()).toEqual(custody);
        expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(journal);
        expect(cloneStorage.getItem(slot)).toBe(cloneSlot);
        view.unmount();
        server.disposeAll();
      },
    );

    it('withdraws the conflict text and its copy action when the session expires in the tab', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const conflict = await boundConflict(server, 'bound-expiry', 'ahead');
      conflict.clone.continuity.dispose();
      const start = server.calls.length;

      // In the tab: the conflicted text is shown with its copy action until the session expires.
      expect(screen.getByText(copy.writerConflictSignedIn)).toBeTruthy();
      expect(screen.getByRole('button', { name: copy.copyOwnQuestion })).toBeTruthy();
      server.advanceTime(60_000);
      await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
      await waitFor(() => expect(currentQuestion()).toBe(''));
      expect(screen.queryByText(copy.writerConflictSignedIn)).toBeNull();
      expect(screen.queryByRole('button', { name: copy.copyOwnQuestion })).toBeNull();
      expect(writesSince(server, start)).toHaveLength(0);
      conflict.view.unmount();
      server.disposeAll();
    });

    it('withdraws the held conflict text and its copy action when the session expires after a bound reload', async () => {
      const fresh = createServerHarness();
      fresh.setHandoff({ accountId: buyerA, method: 'password' });
      const second = await boundConflict(fresh, 'bound-expiry-2', 'ahead');
      second.clone.continuity.dispose();
      const freshStart = fresh.calls.length;
      const { orig, view } = await reloadBound(fresh, 'bound-expiry-2-reload', second);
      await waitFor(() => expect(currentQuestion()).toBe(second.own));
      expect(screen.getByText(copy.writerConflictReloadedSignedIn)).toBeTruthy();
      fresh.advanceTime(60_000);
      await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
      await waitFor(() => expect(currentQuestion()).toBe(''));
      expect(screen.queryByText(copy.writerConflictReloadedSignedIn)).toBeNull();
      expect(screen.queryByRole('button', { name: copy.copyOwnQuestion })).toBeNull();
      expect(orig.continuity.returnAdapter.conflictText?.current()).toBeUndefined();
      expect(writesSince(fresh, freshStart)).toHaveLength(0);
      view.unmount();
      fresh.disposeAll();
    });

    type HeldLoss =
      | 'raised server floor' | 'denied restore' | 'network failure on restore' | 'revoked visit' | 'changed journal'
      | 'changed fence' | 'same-revision replacement seal' | 'changed envelope' | 'account change' | 'hidden document'
      | 'restored from the back/forward cache' | 'clock cutoff' | 'sample expiry' | 'lost during the clipboard write';
    const shortSample = { ...DEFAULT_LISTING_CLOCK_BOUNDS, maxSampleAgeMs: 20_000 };

    /** A divergent bound tab reloaded with its own text held read-only, visible with its copy action. */
    async function heldConflictVisible(server: ReturnType<typeof createServerHarness>, key: string, bounds = DEFAULT_LISTING_CLOCK_BOUNDS) {
      const conflict = await boundConflict(server, key, 'ahead');
      conflict.clone.continuity.dispose();
      conflict.view.unmount();
      conflict.orig.continuity.dispose();
      advanceAuthSessionOwner(false);
      const orig = server.makeDocumentContinuity(sessionStorage, bounds);
      const view = render(renderMarketplaceSurface(orig.continuity, `${key}-reload`));
      await waitFor(() => expect(currentQuestion()).toBe(conflict.own));
      expect(screen.getByText(copy.writerConflictReloadedSignedIn)).toBeTruthy();
      return { ...conflict, orig, view, button: screen.getByRole<HTMLButtonElement>('button', { name: copy.copyOwnQuestion }) };
    }

    const heldGone = async (continuity: MarketplaceListingContinuity, own: string) => {
      await waitFor(() => expect(screen.queryByText(copy.writerConflictReloadedSignedIn)).toBeNull());
      expect(screen.queryByRole('button', { name: copy.copyOwnQuestion })).toBeNull();
      expect(screen.queryByText(copy.ownQuestionCopied)).toBeNull();
      expect(screen.queryByText(copy.ownQuestionSelected)).toBeNull();
      expect(currentQuestion()).not.toBe(own);
      expect(continuity.returnAdapter.conflictText?.current()).toBeUndefined();
    };

    it.each<HeldLoss>([
      'raised server floor', 'denied restore', 'network failure on restore', 'revoked visit', 'changed journal',
      'changed fence', 'same-revision replacement seal', 'changed envelope', 'account change', 'hidden document',
      'restored from the back/forward cache', 'clock cutoff', 'sample expiry', 'lost during the clipboard write',
    ])('withdraws held conflict text and its copy action at once on %s, and a copy click copies nothing', async loss => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { orig, view, own, base, button } = await heldConflictVisible(server, `held-${loss.replace(/\W+/g, '-')}`,
        loss === 'sample expiry' ? shortSample : DEFAULT_LISTING_CLOCK_BOUNDS);
      const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      const start = server.calls.length;
      const writeText = vi.fn(async (_text: string) => {
        if (loss === 'lost during the clipboard write') {
          sessionStorage.setItem(LISTING_RETURN_JOURNAL, `${sessionStorage.getItem(LISTING_RETURN_JOURNAL)} `);
          throw new DOMException('Denied', 'NotAllowedError');
        }
      });
      const restoreClipboard = stubClipboard(writeText);
      const focusReconcile = async () => {
        await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
        await settle();
      };
      const writerJournal = () => JSON.parse(sessionStorage.getItem(LISTING_WRITER_JOURNAL)!) as Journal;
      let restoreVisibility: (() => void) | undefined;
      let afterLoss: (() => Promise<void>) | undefined;

      switch (loss) {
        case 'raised server floor':
          server.setMinimumRevision(base + 3);
          await focusReconcile();
          break;
        case 'denied restore':
          server.injectFailure(LISTING_RETURN_RESTORE_PATH, 403);
          await focusReconcile();
          break;
        case 'network failure on restore':
          server.injectFailure(LISTING_RETURN_RESTORE_PATH, 'network');
          await focusReconcile();
          break;
        case 'revoked visit':
          recordListingFlowRevoked(sessionStorage, { flowId, visitId });
          break;
        case 'changed journal':
          sessionStorage.setItem(LISTING_RETURN_JOURNAL, `${sessionStorage.getItem(LISTING_RETURN_JOURNAL)} `);
          break;
        case 'changed fence':
          sessionStorage.setItem(LISTING_TAB_FENCE, `${sessionStorage.getItem(LISTING_TAB_FENCE)} `);
          break;
        case 'same-revision replacement seal': {
          const journal = writerJournal();
          sessionStorage.setItem(LISTING_WRITER_JOURNAL, JSON.stringify({
            ...journal, unsentSeal: { revision: journal.unsentSeal!.revision, sealId: '01234567-abcd-4abc-8abc-fffffffffff1' },
          }));
          break;
        }
        case 'changed envelope':
          sessionStorage.setItem(slot, `${sessionStorage.getItem(slot)} `);
          break;
        case 'account change':
          await act(async () => { setAuth(buyerB, true); });
          break;
        case 'hidden document': {
          const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
          restoreVisibility = () => { delete (document as { visibilityState?: unknown }).visibilityState; void original; };
          await act(async () => {
            orig.doc.dispatchEvent(new Event('visibilitychange'));
            document.dispatchEvent(new Event('visibilitychange'));
          });
          break;
        }
        case 'restored from the back/forward cache': {
          // Hold the fresh reauthorization the restored document starts, to observe the state before it answers.
          let releaseRestore!: () => void;
          server.injectFailure(LISTING_RETURN_RESTORE_PATH, async execute => {
            await new Promise<void>(resolve => { releaseRestore = resolve; });
            return await execute();
          });
          await act(async () => {
            const persistedShow = new Event('pageshow') as PageTransitionEvent;
            Object.defineProperty(persistedShow, 'persisted', { value: true });
            orig.win.dispatchEvent(persistedShow);
          });
          afterLoss = async () => {
            const restoresBefore = server.calls.filter(c => c.path === LISTING_RETURN_RESTORE_PATH).length;
            await act(async () => { releaseRestore(); });
            await settle();
            // Only a fresh, successful server reauthorization holds the text again.
            await waitFor(() => expect(currentQuestion()).toBe(own));
            expect(server.calls.filter(c => c.path === LISTING_RETURN_RESTORE_PATH).length).toBeGreaterThanOrEqual(restoresBefore);
          };
          break;
        }
        case 'clock cutoff':
          server.advanceTime(60_000);
          break;
        case 'sample expiry':
          // Inside the grant window, past the qualified sample's age bound.
          server.advanceTime(20_000);
          break;
        case 'lost during the clipboard write':
          break;
      }

      // A click on the copy action (if it is still there) copies nothing, selects nothing and withdraws the text.
      if (button.isConnected) await act(async () => { fireEvent.click(button); });
      if (loss !== 'lost during the clipboard write') expect(writeText).not.toHaveBeenCalled();
      expect(document.activeElement === field && field.selectionEnd > field.selectionStart).toBe(false);
      await heldGone(orig.continuity, own);
      expect(writesSince(server, start)).toHaveLength(0);
      restoreClipboard();
      restoreVisibility?.();
      await afterLoss?.();

      if (loss === 'network failure on restore') {
        // The failure was temporary: the next successful reconcile shows the text and copy action again.
        await focusReconcile();
        await waitFor(() => expect(currentQuestion()).toBe(own));
        expect(screen.getByText(copy.writerConflictReloadedSignedIn)).toBeTruthy();
        const again = vi.fn(async (_text: string) => undefined);
        const restoreAgain = stubClipboard(again);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
        expect(again).toHaveBeenCalledExactlyOnceWith(own);
        restoreAgain();
      }
      view.unmount();
      server.disposeAll();
    });

    it('arms held conflict text expiry at the qualified clock upper cutoff, not at a raw wall delay', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const delays: number[] = [];
      const realSetTimeout = globalThis.setTimeout;
      const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, delay?: number, ...rest: unknown[]) => {
        const stack = new Error().stack ?? '';
        if (/HeldConflict|holdConflictText/.test(stack) && typeof delay === 'number') delays.push(delay);
        return realSetTimeout(handler, delay, ...rest);
      }) as typeof setTimeout);
      const { view } = await heldConflictVisible(server, 'held-upper-cutoff', shortSample);
      spy.mockRestore();
      // The grant has ~59 s left; the qualified sample only ~20 s. The held text must not outlive the sample.
      expect(delays.length).toBeGreaterThanOrEqual(1);
      expect(Math.max(...delays)).toBeLessThanOrEqual(shortSample.maxSampleAgeMs);
      view.unmount();
      server.disposeAll();
    });

    const returnJournal = () => JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!) as {
      phase: 'pending' | 'prepared' | 'canceled';
      operation: { requestId: string; previousAttemptId: string | null; revision: number };
      receipt?: { attemptId: string };
    };
    const callsSince = (server: ReturnType<typeof createServerHarness>, from: number, path: string) =>
      server.calls.slice(from).filter(c => c.path === path);
    const startSignIn = () => {
      fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
    };
    const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); }); };

    /** Another copy of the tab takes the epoch for an edit that never reaches the server: the accepted edit is unchanged. */
    async function epochTakenWithoutEdit(server: ReturnType<typeof createServerHarness>) {
      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);
      server.injectFailure(LISTING_CHECKPOINT_EDIT_PATH, 'network');
      editThrough(admission(), null, 'Clone edit lost in transit');
      await waitFor(() => expect(server.getWriterEpoch()).toBe(2));
      await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(2));
      unbind();
      clone.continuity.dispose();
      expect(server.getAcceptedEditRevision()).toBe(1);
    }

    it('replaces the reservation the server canceled when a stale sign-in navigation re-acquires, then launches once', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-stale');
      const baseEventId = server.getAcceptedEditEventId();
      await epochTakenWithoutEdit(server);

      const start = server.calls.length;
      startSignIn();
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
      const navigations = callsSince(server, start, LISTING_CHECKPOINT_NAVIGATION_PATH)
        .map(c => c.body as { epoch: number; acceptedEventId: string; requestId: string; previousAttemptId: string | null });
      expect(navigations).toEqual([
        expect.objectContaining({ epoch: 1, acceptedEventId: baseEventId, previousAttemptId: null }),
        expect.objectContaining({ epoch: 3, acceptedEventId: baseEventId, previousAttemptId: attemptId }),
      ]);
      expect(navigations[1].requestId).not.toBe(navigations[0].requestId);
      expect(callsSince(server, start, LISTING_CHECKPOINT_DOCUMENT_PATH).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch: 0, recover: true }),
        expect.objectContaining({ epoch: 2, acceptedRevision: 1, acceptedEventId: baseEventId }),
      ]);
      // The re-acquisition canceled the first reservation; a replacement naming it was prepared and navigated.
      expect(server.reservationLog).toEqual([
        { action: 'prepare', requestId: navigations[0].requestId, previousAttemptId: null, result: attemptId },
        { action: 'prepare', requestId: navigations[1].requestId, previousAttemptId: attemptId, result: expect.any(String) },
      ]);
      const replacementId = server.reservationLog[1].result as string;
      expect(replacementId).not.toBe(attemptId);
      expect(server.getReservation()).toEqual({ id: replacementId, revision: 1, canceled: false });
      expect(server.getNavigation()).toEqual({ attemptId: replacementId, revision: 1 });
      expect(returnJournal()).toMatchObject({ phase: 'prepared', receipt: { attemptId: replacementId },
        operation: { previousAttemptId: attemptId, revision: 1 } });
      expect(callsSince(server, start, LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(0);
      expect(server.getWriterEpoch()).toBe(3);
      expect(server.getAcceptedEditRevision()).toBe(1);
      expect(server.getAcceptedEditEventId()).toBe(baseEventId);
      expect(readJournal(sessionStorage).conflict).toBeUndefined();
      expect(screen.queryByText(copy.writerConflict)).toBeNull();

      // Sign-in completes with exactly one handoff for the replacement attempt.
      await act(async () => { setAuth(buyerA, true); });
      view.rerender(renderMarketplaceSurface(peekMarketplaceListingContinuity(document) ?? undefined, 'nav-stale-bound'));
      await settle();
      expect(router.push).toHaveBeenCalledTimes(1);
      view.unmount();
      server.disposeAll();
    });

    it('takes the writer before preparing a sign-in after a plain reload, and navigates the reservation it made', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      let { orig, view } = await anonymousOriginal(server, 'reload-sign-in');
      const acceptedEventId = server.getAcceptedEditEventId();
      view.unmount();
      orig.continuity.dispose();
      orig = server.makeDocumentContinuity();
      view = render(renderMarketplaceSurface(orig.continuity, 'reload-sign-in-reloaded'));
      await waitFor(() => expect(currentQuestion()).toBe('Shared base text'));
      // The reload alone takes nothing: the grant floor already covers the accepted revision.
      await settle();
      expect(server.getWriterEpoch()).toBe(1);

      const start = server.calls.length;
      startSignIn();
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
      const paths = server.calls.slice(start).map(c => c.path);
      const acquisition = server.calls.slice(start).findIndex(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH
        && (c.body as { recover?: boolean }).recover !== true);
      expect(acquisition).toBeGreaterThanOrEqual(0);
      expect(acquisition).toBeLessThan(paths.indexOf('/listing-continuity/return/prepare'));
      expect(server.calls[start + acquisition].body).toMatchObject({ epoch: 1, acceptedRevision: 1, acceptedEventId });
      expect(paths.filter(p => p === '/listing-continuity/return/prepare')).toHaveLength(1);
      expect(callsSince(server, start, LISTING_CHECKPOINT_NAVIGATION_PATH).map(c => c.body)).toEqual([
        expect.objectContaining({ epoch: 2, acceptedEventId }),
      ]);
      expect(server.getReservation()).toEqual({ id: attemptId, revision: 1, canceled: false });
      expect(server.getNavigation()).toEqual({ attemptId, revision: 1 });
      expect(server.getAcceptedEditEventId()).toBe(acceptedEventId);
      expect(callsSince(server, start, LISTING_CHECKPOINT_EDIT_PATH)).toHaveLength(0);

      // Signing in completes the departure with exactly one handoff.
      route(loginHref);
      view.rerender(renderMarketplaceSurface(orig.continuity, 'reload-sign-in-login'));
      await act(async () => { setAuth(buyerA, true); });
      route(destination);
      view.rerender(renderMarketplaceSurface(orig.continuity, 'reload-sign-in-bound'));
      await waitFor(() => expect(currentQuestion()).toBe('Shared base text'));
      expect(callsSince(server, start, LISTING_RETURN_HANDOFF_PATH).map(c => (c.body as { attemptId: string }).attemptId))
        .toEqual([attemptId]);
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(writes.createInquiry).not.toHaveBeenCalled();
      view.unmount();
      server.disposeAll();
    });

    it('replaces the reservation again when ownership is lost a second time during the replacement', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-second-loss');
      const acceptedEventId = server.getAcceptedEditEventId();
      await epochTakenWithoutEdit(server);
      // The first prepare passes; right after the replacement is prepared another tab takes the writer again.
      server.injectFailure('/listing-continuity/return/prepare', execute => execute());
      server.injectFailure('/listing-continuity/return/prepare', async execute => {
        const reply = await execute();
        server.foreignAcquire();
        return reply;
      });

      startSignIn();
      await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(loginHref));
      expect(server.reservationLog.map(entry => entry.action)).toEqual(['prepare', 'prepare', 'prepare']);
      const [first, second, third] = server.reservationLog;
      expect(second.previousAttemptId).toBe(first.result);
      expect(third.previousAttemptId).toBe(second.result);
      expect(new Set([first.result, second.result, third.result]).size).toBe(3);
      expect(server.getReservation()).toEqual({ id: third.result, revision: 1, canceled: false });
      expect(server.getNavigation()).toEqual({ attemptId: third.result, revision: 1 });
      expect(returnJournal()).toMatchObject({ phase: 'prepared', receipt: { attemptId: third.result } });
      expect(server.getAcceptedEditEventId()).toBe(acceptedEventId);
      await settle();
      expect(router.push).toHaveBeenCalledTimes(1);
      view.unmount();
      server.disposeAll();
    });

    it('stops after a bounded number of replacements and cancels the departure so the customer can try again', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-exhausted');
      // Every reservation is lost to another tab's acquisition right after it is prepared.
      for (let i = 0; i < 6; i++) {
        server.injectFailure('/listing-continuity/return/prepare', async execute => {
          const reply = await execute();
          server.foreignAcquire();
          return reply;
        });
      }
      const start = server.calls.length;
      startSignIn();
      await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
      await settle();
      expect(router.push).not.toHaveBeenCalled();
      // Initial reservation plus MAX_NAVIGATION_REPLACEMENTS replacements, then one cancellation of the newest.
      const prepares = server.reservationLog.filter(entry => entry.action === 'prepare');
      expect(prepares).toHaveLength(3);
      const cancels = server.reservationLog.filter(entry => entry.action === 'cancel');
      expect(cancels).toEqual([expect.objectContaining({ requestId: prepares[2].requestId, result: prepares[2].result })]);
      expect(server.getReservation()).toMatchObject({ id: prepares[2].result, canceled: true });
      expect(server.getNavigation()).toEqual({ attemptId: null, revision: 0 });
      expect(callsSince(server, start, LISTING_CHECKPOINT_NAVIGATION_PATH).length).toBeLessThanOrEqual(3);
      expect(server.calls.slice(start).length).toBeLessThan(40);
      // The customer is back in the editor with the sign-in choice and can try again.
      await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false));
      expect(screen.queryByText(copy.sellerAuthPending)).toBeNull();
      expect(screen.getByRole('button', { name: copy.sellerSignIn })).toBeTruthy();
      expect(currentQuestion()).toBe('Shared base text');
      view.unmount();
      server.disposeAll();
    });

    it('says sign-in did not start after the replacements run out, and clears that on the next edit', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-exhausted-notice');
      for (let i = 0; i < 6; i++) {
        server.injectFailure('/listing-continuity/return/prepare', async execute => {
          const reply = await execute();
          server.foreignAcquire();
          return reply;
        });
      }
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      startSignIn();
      await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
      await settle();
      expect(router.push).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false));
      // True here: nothing launched, the question is still shown, and the sign-in choice is offered again.
      const notice = await screen.findByText(copy.signInNotStarted);
      expect(notice.getAttribute('role')).toBe('status');
      const group = screen.getByRole('group', { name: copy.sellerDraft });
      expect(group.contains(notice)).toBe(true);
      expect(within(group).getByText('Shared base text')).toBeTruthy();
      expect(within(group).getByRole('button', { name: copy.sellerSignIn })).toBeTruthy();
      expect(currentQuestion()).toBe('Shared base text');
      editQuestion('Shared base text, edited after the notice');
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      // Clearing is remembered for this cancellation: a remount does not bring the notice back.
      view.rerender(renderMarketplaceSurface(peekMarketplaceListingContinuity(document) ?? undefined, 'nav-exhausted-notice-again'));
      await settle();
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      view.unmount();
      server.disposeAll();
    });

    it('says sign-in did not start when the server refuses the navigation, and clears that on the next attempt', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-refused-notice');
      server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, 403);
      startSignIn();
      await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
      await settle();
      expect(router.push).not.toHaveBeenCalled();
      expect(await screen.findByText(copy.signInNotStarted)).toBeTruthy();
      expect(currentQuestion()).toBe('Shared base text');
      fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn }));
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      await settle();
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      view.unmount();
      server.disposeAll();
    });

    it('does not say sign-in did not start after the customer canceled the departure themselves', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-own-cancel-notice');
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let held = false;
      server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, async execute => {
        held = true;
        await gate;
        return await execute();
      });
      startSignIn();
      await waitFor(() => expect(held).toBe(true));
      fireEvent.click(screen.getByRole('button', { name: copy.cancel }));
      await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
      await act(async () => { release(); });
      await settle();
      await settle();
      await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false));
      expect(screen.getByRole('button', { name: copy.sellerSignIn })).toBeTruthy();
      expect(screen.queryByText(copy.signInNotStarted)).toBeNull();
      view.unmount();
      server.disposeAll();
    });

    it('refuses and cancels a sign-in departure when the server holds another tab\'s edit', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'nav-foreign-edit');
      // Another tab's edit is accepted between this tab's prepare and its navigation.
      server.injectFailure('/listing-continuity/return/prepare', async execute => {
        const reply = await execute();
        server.foreignEdit();
        return reply;
      });
      const start = server.calls.length;
      startSignIn();
      await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
      await settle();
      expect(router.push).not.toHaveBeenCalled();
      expect(server.reservationLog.filter(entry => entry.action === 'prepare')).toHaveLength(1);
      expect(server.getNavigation()).toEqual({ attemptId: null, revision: 0 });
      // No acquisition over another tab's edit: the projection was read with recover:true only.
      expect(nonRecoverDocumentsSince(server, start)).toHaveLength(0);
      expect(server.getAcceptedEditRevision()).toBe(2);
      expect(readJournal(sessionStorage).conflict).toEqual({ acceptedRevision: 2, acceptedEventId: server.getAcceptedEditEventId() });
      // The other tab's edit raised the server floor above this tab's checkpoint, so nothing is restored here and
      // the notice says so without claiming any text is available.
      await waitFor(() => expect(screen.queryByText(copy.sellerAuthPending)).toBeNull());
      expect(await screen.findByText(copy.qaUnavailable)).toBeTruthy();
      expect(currentQuestion()).toBe('');
      expect(server.reservationLog.filter(entry => entry.action === 'cancel')).toHaveLength(1);
      view.unmount();
      server.disposeAll();
    });

    type Step = 'acquire' | 'prepare' | 'navigation' | 'reacquire' | 'replacement-prepare' | 'replacement-navigation';
    it.each<Step>(['acquire', 'prepare', 'navigation', 'reacquire', 'replacement-prepare', 'replacement-navigation'])(
      'lets the customer cancel while the sign-in departure is at its %s step: nothing launches',
      async step => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        let { orig, view } = await anonymousOriginal(server, `nav-cancel-${step}`);
        if (step === 'acquire') {
          // A plain reload holds no writer, so the departure starts by acquiring one.
          view.unmount();
          orig.continuity.dispose();
          orig = server.makeDocumentContinuity();
          view = render(renderMarketplaceSurface(orig.continuity, `nav-cancel-${step}-reloaded`));
          await waitFor(() => expect(currentQuestion()).toBe('Shared base text'));
          await settle();
        } else if (step !== 'prepare' && step !== 'navigation') {
          await epochTakenWithoutEdit(server);
        }
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let held = false;
        const hold: Parameters<typeof server.injectFailure>[1] = async execute => {
          held = true;
          await gate;
          return await execute();
        };
        const pass: Parameters<typeof server.injectFailure>[1] = execute => execute();
        if (step === 'acquire') server.injectFailure(LISTING_CHECKPOINT_DOCUMENT_PATH, hold);
        if (step === 'prepare') server.injectFailure('/listing-continuity/return/prepare', hold);
        if (step === 'navigation') server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, hold);
        if (step === 'reacquire') {
          server.injectFailure(LISTING_CHECKPOINT_DOCUMENT_PATH, pass);
          server.injectFailure(LISTING_CHECKPOINT_DOCUMENT_PATH, hold);
        }
        if (step === 'replacement-prepare') {
          server.injectFailure('/listing-continuity/return/prepare', pass);
          server.injectFailure('/listing-continuity/return/prepare', hold);
        }
        if (step === 'replacement-navigation') {
          server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, pass);
          server.injectFailure(LISTING_CHECKPOINT_NAVIGATION_PATH, hold);
        }

        startSignIn();
        await waitFor(() => expect(held).toBe(true));
        expect(screen.getByText(copy.sellerAuthPending)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: copy.cancel }));
        await waitFor(() => expect(returnJournal().phase).toBe('canceled'));
        await act(async () => { release(); });
        await settle();
        await settle();

        expect(router.push).not.toHaveBeenCalled();
        expect(returnJournal().phase).toBe('canceled');
        // Whatever reached the server is canceled and no navigation stands for any reservation.
        expect(server.getReservation()?.canceled ?? true).toBe(true);
        expect(server.getNavigation()).toEqual({ attemptId: null, revision: 0 });
        // The cancellation named the newest request, so no superseded reservation can be revived.
        const cancels = server.reservationLog.filter(entry => entry.action === 'cancel');
        expect(cancels).toHaveLength(1);
        expect(cancels[0].requestId).toBe(returnJournal().operation.requestId);
        await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false));
        expect(currentQuestion()).toBe('Shared base text');
        view.unmount();
        server.disposeAll();
      },
    );

    it('terminates alternating edits in two tabs with bounded requests and no automatic takeover', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const { view } = await anonymousOriginal(server, 'alternate');
      const cloneStorage = copyStorage(sessionStorage);
      const { clone, unbind, admission } = await anonymousClone(server, cloneStorage);
      const start = server.calls.length;

      for (let round = 0; round < 4; round++) {
        editThrough(admission(), null, `Clone round ${round}`);
        await waitFor(() => expect(readJournal(cloneStorage).pendingEdit).toBeUndefined());
        editQuestion(`Original round ${round}`);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      }
      // The clone took the epoch once by naming the shared accepted edit and kept writing; the original was fenced
      // once, read the projection once, stopped in conflict and never wrote again.
      expect(server.getWriterEpoch()).toBe(2);
      expect(server.getAcceptedEditRevision()).toBe(5);
      expect(readJournal(sessionStorage).conflict).toBeDefined();
      expect(readJournal(cloneStorage).conflict).toBeUndefined();
      const documents = server.calls.slice(start).filter(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH);
      expect(documents.filter(c => (c.body as { recover?: boolean }).recover !== true)).toHaveLength(1);
      expect(documents.filter(c => (c.body as { recover?: boolean }).recover === true)).toHaveLength(1);
      expect(server.calls.slice(start).length).toBeLessThan(40);
      expect(await screen.findByText(copy.writerConflict)).toBeTruthy();
      expect(currentQuestion()).toBe('Original round 3');
      expect(readThrough(admission(), null)?.question).toBe('Clone round 3');
      unbind();
      clone.continuity.dispose();
      view.unmount();
      server.disposeAll();
    });

    type SealJournal = Journal & {
      priorSeals?: Array<{ revision: number; sealId: string }>;
      pendingDocument?: { compareEpoch: number; activationId: string | null };
      sealFloor?: number;
    };
    const sealJournal = (storage: Storage = sessionStorage) => readJournal(storage) as SealJournal;
    /** Every seal identity the journal remembers, ascending: the ancestry a copy of this tab can recognise. */
    const ancestry = (journal: SealJournal) => [...(journal.priorSeals ?? []), ...(journal.unsentSeal ? [journal.unsentSeal] : [])];
    const editable = async () => {
      await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(false));
    };

    /**
     * How a held reply behaves: `applied` commits on the server and its reply is held; `stale` is held before it reaches
     * the server (so a foreign commit in between makes it stale); `lost` commits and its reply never arrives.
     */
    type HeldReply = 'applied' | 'stale' | 'lost';
    function holdNext(server: ReturnType<typeof createServerHarness>, path: string, reply: HeldReply) {
      let release: (() => void) | undefined;
      const held = new Promise<void>(resolve => { release = resolve; });
      let reached = false;
      server.injectFailure(path, async execute => {
        reached = true;
        if (reply === 'stale') {
          await held;
          return await execute();
        }
        const committed = await execute();
        await held;
        if (reply === 'lost') throw new Error('Synthetic lost reply after commit');
        return committed;
      });
      return { reached: () => reached, release: () => release!() };
    }

    /**
     * The losing tab's complete reload shows its exact latest question, read-only, with a copy action that copies
     * exactly that text, and writes nothing.
     */
    async function expectReloadShowsOwnLatest(server: ReturnType<typeof createServerHarness>, key: string,
      previous: { orig: { continuity: MarketplaceListingContinuity }; view: ReturnType<typeof render> }, latest: string) {
      const journal = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
      const start = server.calls.length;
      const reloaded = await reloadBound(server, key, previous);
      await waitFor(() => expect(currentQuestion()).toBe(latest));
      expect(await screen.findByText(copy.writerConflictReloadedSignedIn)).toBeTruthy();
      expect(reloaded.orig.continuity.returnAdapter.conflictText?.current()).toMatchObject({ listingId, destination, question: latest });
      expect(reloaded.orig.continuity.returnAdapter.conflictText?.current()?.stillCurrent()).toBe(true);
      const writeText = vi.fn(async (_text: string) => undefined);
      const restoreClipboard = stubClipboard(writeText);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(latest);
      expect(await screen.findByText(copy.ownQuestionCopied)).toBeTruthy();
      restoreClipboard();
      await settle();
      expect(writesSince(server, start)).toHaveLength(0);
      expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(journal);
      return reloaded;
    }

    /** Exactly one non-recover advance carried `revision`, under the identity recorded when that seal was made. */
    function expectDeliveredOnceWithOriginalIdentity(server: ReturnType<typeof createServerHarness>, from: number,
      seal: { revision: number; sealId: string }) {
      const sent = server.calls.slice(from).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
        && (c.body as { recover?: boolean }).recover !== true && (c.body as { nextRevision: number }).nextRevision === seal.revision)
        .map(c => c.body as { eventId: string; epoch: number });
      expect(sent).toHaveLength(1);
      expect(sent[0].eventId).toBe(sealEventId(seal.sealId, sent[0].epoch, seal.revision));
      expect(server.getAcceptedEditEventId()).toBe(sent[0].eventId);
      expect(server.getAcceptedEditRevision()).toBe(seal.revision);
    }

    /** A bound tab reloaded completely: it holds the accepted base but no live writer, so its next edit must acquire. */
    async function restoredWithoutWriter(server: ReturnType<typeof createServerHarness>, key: string) {
      const first = await boundOriginal(server, key);
      const base = server.getAcceptedEditRevision();
      const baseEventId = server.getAcceptedEditEventId();
      const reloaded = await reloadBound(server, `${key}-reload`, first);
      await waitFor(() => expect(currentQuestion()).toBe('Shared base text'));
      await editable();
      await settle();
      return { ...reloaded, base, baseEventId, epoch: server.getWriterEpoch() };
    }

    it.each<[HeldReply, boolean]>([
      ['applied', false], ['applied', true], ['stale', true], ['lost', false], ['lost', true],
    ])('keeps the latest seal, target and ancestry when a delayed %s acquisition reply lands after two more edits (other tab commits: %s)',
      async (reply, foreign) => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        let { orig, view, base, baseEventId, epoch } = await restoredWithoutWriter(server, `acq-${reply}-${foreign}`);
        const start = server.calls.length;

        // The first edit after the reload stages a replacement acquisition; its reply is held.
        const hold = holdNext(server, LISTING_CHECKPOINT_DOCUMENT_PATH, reply);
        editQuestion('Edit at N+1');
        await waitFor(() => expect(hold.reached()).toBe(true));
        expect(sealJournal().pendingDocument).toBeDefined();
        // Two further edits while the reply is outstanding: recorded synchronously by the checkpoint hook.
        editQuestion('Edit at N+2');
        editQuestion('Latest edit at N+3');
        const sealedJournal = sealJournal();
        expect(sealedJournal.unsentSeal?.revision).toBe(base + 3);
        expect(sealedJournal.pendingBoundRevision).toBe(base + 3);
        const latestSeal = sealedJournal.unsentSeal!;
        const sealedAncestry = ancestry(sealedJournal);
        expect(sealedAncestry.map(seal => seal.revision)).toEqual([base + 1, base + 2, base + 3]);

        let winner: ReturnType<typeof server.getCustody> | undefined;
        if (foreign) {
          // Another tab commits different text at N+1 while the reply is outstanding.
          server.foreignBoundEdit();
          winner = server.getCustody();
        }
        await act(async () => { hold.release(); });
        await settle();
        await settle();

        if (foreign) {
          // Conflict with the foreign winner, which is unchanged; the latest seal, its target and the whole ancestry
          // survive with their original identities.
          const journal = sealJournal();
          expect(journal.conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: winner!.acceptedEventId });
          expect(journal.acceptedRevision).toBe(base);
          expect(journal.acceptedEventId).toBe(baseEventId);
          expect(journal.unsentSeal).toEqual(latestSeal);
          expect(journal.pendingBoundRevision).toBe(base + 3);
          expect(ancestry(journal)).toEqual(sealedAncestry);
          expect(server.getCustody()).toEqual(winner);
          expect(server.calls.slice(start).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
            && (c.body as { recover?: boolean }).recover !== true && server.getAcceptedEditEventId() === (c.body as { eventId: string }).eventId))
            .toHaveLength(0);
          ({ orig, view } = await expectReloadShowsOwnLatest(server, `acq-${reply}-${foreign}-final`, { orig, view }, 'Latest edit at N+3'));
          expect(server.getCustody()).toEqual(winner);
        } else {
          // No other tab: the latest edit is delivered once, under the identity recorded when it was sealed.
          await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 3));
          expectDeliveredOnceWithOriginalIdentity(server, start, latestSeal);
          expect(server.calls.slice(start).filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
            && (c.body as { recover?: boolean }).recover !== true)).toHaveLength(1);
          const journal = sealJournal();
          expect(journal.conflict).toBeUndefined();
          expect(journal.acceptedRevision).toBe(base + 3);
          expect(journal.unsentSeal).toBeUndefined();
          expect(screen.queryByText(copy.writerConflictSignedIn)).toBeNull();
          expect(server.getWriterEpoch()).toBeGreaterThan(epoch);
          ({ orig, view } = await reloadBound(server, `acq-${reply}-final`, { orig, view }));
          await waitFor(() => expect(currentQuestion()).toBe('Latest edit at N+3'));
          const reload = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
          expect(reload).toMatchObject({ status: 'completed', readbackRevision: base + 3 });
        }
        expect(writes.createInquiry).not.toHaveBeenCalled();
        view.unmount();
        server.disposeAll();
      });

    it('fails closed when a conflict is recorded while an acquisition reply is held: the late reply replaces nothing', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      let { orig, view, base, baseEventId } = await restoredWithoutWriter(server, 'acq-identity');
      const hold = holdNext(server, LISTING_CHECKPOINT_DOCUMENT_PATH, 'applied');
      editQuestion('Edit at N+1');
      await waitFor(() => expect(hold.reached()).toBe(true));
      editQuestion('Latest edit at N+2');
      const latestSeal = sealJournal().unsentSeal!;
      // Another tab commits at N+1; this tab reconciles while its own acquisition reply is still outstanding and
      // records the conflict (outside the writer queue).
      server.foreignBoundEdit();
      const winner = server.getCustody();
      const reconciled = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      expect(reconciled.status).not.toBe('completed');
      const conflicted = sealJournal();
      expect(conflicted.conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: winner.acceptedEventId });
      const conflictedRaw = sessionStorage.getItem(LISTING_WRITER_JOURNAL);
      const start = server.calls.length;
      // The applied reply lands: the journal no longer records that acquisition, so it is not applied over the conflict.
      await act(async () => { hold.release(); });
      await settle();
      await settle();
      expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBe(conflictedRaw);
      expect(sealJournal()).toMatchObject({ acceptedRevision: base, acceptedEventId: baseEventId, unsentSeal: latestSeal });
      expect(writesSince(server, start)).toHaveLength(0);
      expect(server.getCustody()).toEqual(winner);
      ({ orig, view } = await expectReloadShowsOwnLatest(server, 'acq-identity-final', { orig, view }, 'Latest edit at N+2'));
      expect(server.getCustody()).toEqual(winner);
      view.unmount();
      server.disposeAll();
    });

    type Inherited = 'pending-document' | 'pending-edit';
    /**
     * Reloads a tab whose journal still holds an event that never reached the server (a staged acquisition or a
     * bound edit), then makes the next edit. That edit settles the inherited event first; its reply is held.
     */
    async function inheritedEvent(server: ReturnType<typeof createServerHarness>, key: string, inherited: Inherited) {
      let session: { orig: { continuity: MarketplaceListingContinuity }; view: ReturnType<typeof render> };
      let base: number;
      if (inherited === 'pending-document') {
        const restored = await restoredWithoutWriter(server, key);
        base = restored.base;
        server.injectFailure(LISTING_CHECKPOINT_DOCUMENT_PATH, 'network');
        editQuestion('Edit at N+1');
        await waitFor(() => expect(sealJournal().pendingDocument).toBeDefined());
        session = restored;
      } else {
        session = await boundOriginal(server, key);
        base = server.getAcceptedEditRevision();
        server.injectFailure(LISTING_RETURN_ADVANCE_PATH, 'network');
        editQuestion('Edit at N+1');
        await waitFor(() => expect(server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
          && (c.body as { nextRevision: number }).nextRevision === base + 1)).toHaveLength(1));
        expect(sealJournal().pendingEdit?.nextRevision).toBe(base + 1);
      }
      await settle();
      expect(server.getAcceptedEditRevision()).toBe(base);
      const inheritedJournal = sealJournal();
      // Reload: the passive reconcile leaves the inherited event journaled and shows the tab's own text, unsent.
      const epoch = server.getWriterEpoch();
      const reloaded = await reloadBound(server, `${key}-reload`, session);
      await waitFor(() => expect(currentQuestion()).toBe('Edit at N+1'));
      await editable();
      await settle();
      expect(server.getWriterEpoch()).toBe(epoch);
      expect(inherited === 'pending-document' ? sealJournal().pendingDocument : sealJournal().pendingEdit)
        .toEqual(inherited === 'pending-document' ? inheritedJournal.pendingDocument : inheritedJournal.pendingEdit);
      return { ...reloaded, base };
    }

    it.each<[Inherited, boolean]>([
      ['pending-document', false], ['pending-document', true], ['pending-edit', false], ['pending-edit', true],
    ])('keeps the latest seal through inherited %s settlement after a reload while two more edits are made (other tab commits: %s)',
      async (inherited, foreign) => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        let { orig, view, base } = await inheritedEvent(server, `inherited-${inherited}-${foreign}`, inherited);
        const start = server.calls.length;

        // The next edit first settles the inherited event; that settlement reply is held (before it reaches the server).
        const hold = holdNext(server, inherited === 'pending-document' ? LISTING_CHECKPOINT_DOCUMENT_PATH : LISTING_RETURN_ADVANCE_PATH,
          'stale');
        editQuestion('Edit at N+2');
        await waitFor(() => expect(hold.reached()).toBe(true));
        editQuestion('Edit at N+3');
        editQuestion('Latest edit at N+4');
        const sealedJournal = sealJournal();
        const latestSeal = sealedJournal.unsentSeal!;
        expect(latestSeal.revision).toBe(base + 4);
        expect(sealedJournal.pendingBoundRevision).toBe(base + 4);
        const sealedAncestry = ancestry(sealedJournal);
        expect(sealedAncestry.map(seal => seal.revision)).toEqual([base + 1, base + 2, base + 3, base + 4]);

        let winner: ReturnType<typeof server.getCustody> | undefined;
        if (foreign) {
          server.foreignBoundEdit();
          winner = server.getCustody();
        }
        await act(async () => { hold.release(); });
        await settle();
        await settle();

        if (foreign) {
          const journal = sealJournal();
          expect(server.getCustody()).toEqual(winner);
          expect(journal.unsentSeal).toEqual(latestSeal);
          expect(journal.pendingBoundRevision).toBe(base + 4);
          expect(ancestry(journal)).toEqual(sealedAncestry);
          expect(journal.acceptedRevision).toBe(base);
          ({ orig, view } = await expectReloadShowsOwnLatest(server, `inherited-${inherited}-final`, { orig, view }, 'Latest edit at N+4'));
          const conflicted = sealJournal();
          expect(conflicted.conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: winner!.acceptedEventId });
          expect(conflicted.unsentSeal).toEqual(latestSeal);
          expect(ancestry(conflicted)).toEqual(sealedAncestry);
          expect(server.getCustody()).toEqual(winner);
        } else {
          await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 4));
          expectDeliveredOnceWithOriginalIdentity(server, start, latestSeal);
          const journal = sealJournal();
          expect(journal.conflict).toBeUndefined();
          expect(journal.acceptedRevision).toBe(base + 4);
          expect(journal.pendingDocument).toBeUndefined();
          expect(journal.pendingEdit).toBeUndefined();
          if (inherited === 'pending-edit') {
            // The inherited event itself was replayed unchanged (same event ID) before the latest seal was delivered.
            const inheritedEvents = server.calls.filter(c => c.path === LISTING_RETURN_ADVANCE_PATH
              && (c.body as { nextRevision: number }).nextRevision === base + 1).map(c => (c.body as { eventId: string }).eventId);
            expect(new Set(inheritedEvents).size).toBe(1);
          }
          ({ orig, view } = await reloadBound(server, `inherited-${inherited}-final`, { orig, view }));
          await waitFor(() => expect(currentQuestion()).toBe('Latest edit at N+4'));
          expect(screen.queryByText(copy.writerConflictReloadedSignedIn)).toBeNull();
        }
        expect(writes.createInquiry).not.toHaveBeenCalled();
        view.unmount();
        server.disposeAll();
      });

    /**
     * This tab (rendered) holds its own sealed text ahead of the server that it never delivered, and was admitted
     * passively once; another tab of the same flow (a copy of the storage before that text) is ready to write.
     */
    async function aheadOfServer(server: ReturnType<typeof createServerHarness>, key: string, ownEdits: string[]) {
      const first = await boundOriginal(server, key);
      const base = server.getAcceptedEditRevision();
      const baseEventId = server.getAcceptedEditEventId();
      const otherStorage = copyStorage(sessionStorage);
      const sealStorage = copyStorage(sessionStorage);
      const sealer = server.makeDocumentContinuity(sealStorage);
      const sealing = await sealer.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      if (sealing.status !== 'completed') throw new Error('Expected the sealing copy to be admitted');
      for (const text of ownEdits) editThrough(sealing.admission, buyerA, text);
      // Replaced before its first delivery attempt: nothing reached the server.
      sealer.continuity.dispose();
      first.view.unmount();
      first.orig.continuity.dispose();
      sessionStorage.clear();
      for (let i = 0; i < sealStorage.length; i++) sessionStorage.setItem(sealStorage.key(i)!, sealStorage.getItem(sealStorage.key(i)!)!);
      advanceAuthSessionOwner(false);
      const orig = server.makeDocumentContinuity();
      const view = render(renderMarketplaceSurface(orig.continuity, `${key}-ahead`));
      const own = ownEdits[ownEdits.length - 1];
      await waitFor(() => expect(currentQuestion()).toBe(own));
      await editable();
      await settle();
      const admitted = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      // Passive recovery admits the tab's own text ahead of the server, unsent: the server is still at the base.
      expect(admitted).toMatchObject({ status: 'completed', readbackRevision: base + ownEdits.length });
      if (admitted.status !== 'completed') throw new Error('Expected passive admission');
      expect(server.getAcceptedEditRevision()).toBe(base);
      expect(sealJournal()).toMatchObject({ acceptedRevision: base, acceptedEventId: baseEventId });
      const other = server.makeDocumentContinuity(otherStorage);
      const otherCompletion = await other.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      if (otherCompletion.status !== 'completed') throw new Error('Expected the other tab to be admitted');
      const otherCommits = async (text: string) => {
        const target = server.getAcceptedEditRevision() + 1;
        expect(editThrough(otherCompletion.admission, buyerA, text)).toBe(target);
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(target));
        await waitFor(() => expect(readJournal(otherStorage).pendingEdit).toBeUndefined());
        return server.getAcceptedEditEventId()!;
      };
      return { orig, view, base, baseEventId, own, admission: admitted.admission, other, otherCommits };
    }

    /** The conflict is shown with the tab's own text and a working copy action, and nothing was written or adopted. */
    async function expectOwnConflictHeld(server: ReturnType<typeof createServerHarness>, from: number, own: string,
      continuity: MarketplaceListingContinuity, notice: string) {
      await waitFor(() => expect(currentQuestion()).toBe(own));
      expect((await screen.findByText(notice)).getAttribute('role')).toBe('alert');
      expect(continuity.returnAdapter.conflictText?.current()?.question).toBe(own);
      const writeText = vi.fn(async (_text: string) => undefined);
      const restoreClipboard = stubClipboard(writeText);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.copyOwnQuestion })); });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(own);
      restoreClipboard();
      expect(writesSince(server, from)).toHaveLength(0);
    }

    type Reconciled = 'direct' | 'focus' | 'reload' | 'second foreign commit';
    it.each<Reconciled>(['direct', 'focus', 'reload', 'second foreign commit'])(
      'shows a conflict, never an acknowledgement, when this tab reconciles again after another tab commits at its revision (%s)',
      async how => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        const ownEdits = how === 'second foreign commit' ? ['Own text at N+1', 'Own latest text at N+2'] : ['Own text at N+1'];
        let { orig, view, base, baseEventId, own, admission, other, otherCommits } = await aheadOfServer(server, `same-instance-${how}`, ownEdits);
        // The other tab commits different text at this tab's revision.
        const foreignAtN1 = await otherCommits('Other tab text at N+1');
        let custody = server.getCustody();
        const start = server.calls.length;

        if (how === 'direct' || how === 'second foreign commit') {
          const again = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
          expect(again.status).not.toBe('completed');
        } else if (how === 'focus') {
          await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
          await settle();
        } else {
          ({ orig, view } = await reloadBound(server, `same-instance-${how}-reload`, { orig, view }));
        }
        await settle();
        expect(sealJournal().conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: foreignAtN1 });
        // Reconciled in place, the tab keeps its (now conflicted) view with the in-tab notice; through the boundary
        // (focus) or a reload, its own text is held read-only with the reloaded notice. Both offer the copy action.
        await expectOwnConflictHeld(server, start, own, orig.continuity,
          how === 'direct' || how === 'second foreign commit' ? copy.writerConflictSignedIn : copy.writerConflictReloadedSignedIn);

        if (how === 'second foreign commit') {
          // A second foreign commit, at this tab's latest revision: reconciling again keeps the conflict and the text.
          await otherCommits('Other tab text at N+2');
          custody = server.getCustody();
          const later = server.calls.length;
          await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
          await settle();
          expect(sealJournal().conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: foreignAtN1 });
          await expectOwnConflictHeld(server, later, own, orig.continuity, copy.writerConflictReloadedSignedIn);
        }

        // No mutation, no epoch change, and no acknowledgement adopted: the journal still names only this tab's own
        // accepted base edit, and the bound sync never treats the local revision as server-held (no stream request).
        expect(server.getCustody()).toEqual(custody);
        expect(sealJournal()).toMatchObject({ acceptedRevision: base, acceptedEventId: baseEventId });
        if (how !== 'reload') {
          const before = server.calls.length;
          await expect(admission.streamQuestion('Is this still mine?', 'en', new AbortController().signal)).rejects.toThrow();
          expect(server.calls.slice(before).filter(c => c.path === LISTING_RETURN_STREAM_PATH)).toHaveLength(0);
          expect(writesSince(server, before)).toHaveLength(0);
        }
        expect(server.getCustody()).toEqual(custody);
        expect(writes.createInquiry).not.toHaveBeenCalled();
        other.continuity.dispose();
        view.unmount();
        server.disposeAll();
      },
    );

    it('acknowledges nothing it cannot show to be its own when an older server omits the accepted event, and finds the conflict on the next delivery', async () => {
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      server.setReportAcceptedEvent(false);
      const { orig, view, base, baseEventId, own, admission, other, otherCommits } = await aheadOfServer(server, 'absent-ahead', ['Own text at N+1']);
      const foreignAtN1 = await otherCommits('Other tab text at N+1');
      const custody = server.getCustody();
      const start = server.calls.length;
      // The same instance reconciles again. The server's identity is unknown here, so the tab's own text stays shown...
      const again = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
      expect(again).toMatchObject({ status: 'completed', readbackRevision: base + 1 });
      expect(currentQuestion()).toBe(own);
      expect(writesSince(server, start)).toHaveLength(0);
      expect(sealJournal()).toMatchObject({ acceptedRevision: base, acceptedEventId: baseEventId });
      expect(sealJournal().conflict).toBeUndefined();
      // ...but its revision is not acknowledged: a send must deliver first. That explicit delivery names this tab's own
      // accepted edit, the server refuses it without effect, and the conflict is shown with the tab's text.
      const before = server.calls.length;
      await expect(admission.streamQuestion('Is this still mine?', 'en', new AbortController().signal)).rejects.toThrow();
      expect(server.calls.slice(before).filter(c => c.path === LISTING_RETURN_STREAM_PATH)).toHaveLength(0);
      expect(sealJournal().conflict).toEqual({ acceptedRevision: base + 1, acceptedEventId: foreignAtN1 });
      expect(server.getCustody()).toEqual(custody);
      expect(await screen.findByText(copy.writerConflictSignedIn)).toBeTruthy();
      expect(currentQuestion()).toBe(own);
      other.continuity.dispose();
      view.unmount();
      server.disposeAll();
    });

    it.each(['reported', 'absent'] as const)(
      'shows no false conflict and keeps acknowledging only its own edits in ordinary single-tab use (accepted event %s)',
      async field => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        server.setReportAcceptedEvent(field === 'reported');
        let { orig, view } = await boundOriginal(server, `single-${field}`);
        const base = server.getAcceptedEditRevision();
        const epoch = server.getWriterEpoch();
        for (let round = 1; round <= 3; round++) {
          editQuestion(`Single-tab edit ${round}`);
          await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + round));
          await waitFor(() => expect(sealJournal().pendingEdit).toBeUndefined());
          for (let i = 0; i < 2; i++) {
            const completion = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
            expect(completion.status).toBe('completed');
          }
          await act(async () => { window.dispatchEvent(new FocusEvent('focus')); });
          await settle();
          expect(sealJournal().conflict).toBeUndefined();
          expect(sealJournal().acceptedEventId).toBe(server.getAcceptedEditEventId());
        }
        expect(server.getWriterEpoch()).toBe(epoch);
        ({ orig, view } = await reloadBound(server, `single-${field}-reload`, { orig, view }));
        await waitFor(() => expect(currentQuestion()).toBe('Single-tab edit 3'));
        for (let i = 0; i < 2; i++) {
          const completion = await orig.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
          expect(completion).toMatchObject({ status: 'completed', readbackRevision: base + 3 });
        }
        editQuestion('Single-tab edit after reload');
        await waitFor(() => expect(server.getAcceptedEditRevision()).toBe(base + 4));
        expect(sealJournal().conflict).toBeUndefined();
        expect(screen.queryByText(copy.writerConflictSignedIn)).toBeNull();
        view.unmount();
        server.disposeAll();
      },
    );

    /**
     * Seeded randomized interleavings over the Lua-matching harness: edits, held / applied / stale / lost replies on the
     * acquisition and advance paths, releases, reloads, focus, same-instance reconciles, and (in multi-tab runs) a
     * second real tab on copied storage plus foreign bound commits. Invariants are checked after every step.
     * LISTING_RANDOM_RUNS raises the number of seeds per mode for a longer local run.
     */
    function mulberry32(seed: number) {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    type RandomTab = {
      storage: Storage;
      doc?: ReturnType<ReturnType<typeof createServerHarness>['makeDocumentContinuity']>;
      admission?: ListingAdmission;
      lastText?: string;
      lastRevision?: number;
      seals: Set<string>;
    };
    type RandomStats = { steps: number; edits: number; holds: number; reloads: number; passive: number; conflicts: number;
      delivered: number; floorHidden: number; shownHeld: number; shownAdmitted: number; accepted: number; passiveReplays: number };

    async function randomRun(seed: number, multi: boolean): Promise<{ violations: string[]; stats: RandomStats }> {
      const rnd = mulberry32(seed);
      const pick = <T,>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)];
      const server = createServerHarness();
      server.setHandoff({ accountId: buyerA, method: 'password' });
      const first = await boundOriginal(server, `random-${multi ? 'multi' : 'single'}-${seed}`);
      first.view.unmount();
      first.orig.continuity.dispose();
      const owned = new Set<string>([server.getAcceptedEditEventId()!]);
      /** Each tab's storage records every seal identity its journal ever holds, at the moment it is written. */
      const recordingTab = (): RandomTab => {
        const storage = copyStorage(sessionStorage);
        const tab: RandomTab = { storage, seals: new Set() };
        const setItem = storage.setItem.bind(storage);
        storage.setItem = (name: string, value: string) => {
          setItem(name, value);
          if (name !== LISTING_WRITER_JOURNAL) return;
          const journal = JSON.parse(value) as SealJournal;
          for (const seal of ancestry(journal)) tab.seals.add(seal.sealId);
          if (journal.pendingEdit?.sealId) tab.seals.add(journal.pendingEdit.sealId);
        };
        return tab;
      };
      const tabs: RandomTab[] = [recordingTab()];
      if (multi) tabs.push(recordingTab());
      const holds: Array<() => void> = [];
      const violations: string[] = [];
      const stats: RandomStats = { steps: 0, edits: 0, holds: 0, reloads: 0, passive: 0, conflicts: 0, delivered: 0,
        floorHidden: 0, shownHeld: 0, shownAdmitted: 0, accepted: 0, passiveReplays: 0 };
      const accepted = new Map<number, string>();
      let lastServerRevision = server.getAcceptedEditRevision();
      const quick = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); }); };
      const raced = async <T,>(work: Promise<T>) => await Promise.race([work, new Promise<undefined>(resolve => setTimeout(resolve, 120))]);
      const journalOf = (tab: RandomTab) => {
        const raw = tab.storage.getItem(LISTING_WRITER_JOURNAL);
        return raw ? JSON.parse(raw) as SealJournal : undefined;
      };
      const ownedBy = (tab: RandomTab, eventId: string | null, revision: number) => {
        if (eventId === null || owned.has(eventId)) return true;
        for (const sealId of tab.seals) {
          for (let epoch = 1; epoch <= server.getWriterEpoch(); epoch++) if (sealEventId(sealId, epoch, revision) === eventId) return true;
        }
        return false;
      };
      const record = (tab: RandomTab) => {
        const journal = journalOf(tab);
        if (!journal) return;
        for (const seal of ancestry(journal)) tab.seals.add(seal.sealId);
        if (journal.pendingEdit?.sealId) tab.seals.add(journal.pendingEdit.sealId);
      };
      const check = (label: string) => {
        // 1. The server never loses an accepted edit: its accepted revision never falls and is never replaced in place.
        const revision = server.getAcceptedEditRevision();
        const eventId = server.getAcceptedEditEventId()!;
        if (revision < lastServerRevision) violations.push(`${label}: server accepted revision fell ${lastServerRevision} -> ${revision}`);
        if (accepted.has(revision) && accepted.get(revision) !== eventId) violations.push(`${label}: accepted edit at ${revision} replaced`);
        accepted.set(revision, eventId);
        lastServerRevision = Math.max(lastServerRevision, revision);
        tabs.forEach((tab, index) => {
          record(tab);
          const journal = journalOf(tab);
          if (!journal) {
            violations.push(`${label}: tab ${index} lost its writer journal`);
            return;
          }
          // 2. No acknowledgement for a foreign edit: the journal's accepted edit is always one of this tab's own.
          if (!ownedBy(tab, journal.acceptedEventId, journal.acceptedRevision)) {
            violations.push(`${label}: tab ${index} acknowledged foreign ${journal.acceptedEventId} at ${journal.acceptedRevision}`);
          }
          // 3. The latest local text is accepted, or its seal identity and bound target are still recorded.
          if (tab.lastRevision !== undefined && journal.acceptedRevision < tab.lastRevision
            && (journal.unsentSeal?.revision !== tab.lastRevision || (journal.pendingBoundRevision ?? 0) < tab.lastRevision)) {
            violations.push(`${label}: tab ${index} latest seal ${tab.lastRevision} not recoverable (${JSON.stringify(journal)})`);
          }
          // 5. No false conflict when no other writer exists.
          if (!multi && journal.conflict) violations.push(`${label}: single-tab conflict ${JSON.stringify(journal.conflict)}`);
        });
      };
      const open = async (tab: RandomTab) => {
        if (!tab.doc) tab.doc = server.makeDocumentContinuity(tab.storage);
        const completion = await raced(tab.doc.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal));
        tab.admission = completion?.status === 'completed' ? completion.admission : undefined;
      };
      const reload = async (tab: RandomTab) => {
        tab.doc?.continuity.dispose();
        tab.doc = undefined;
        tab.admission = undefined;
        await open(tab);
      };
      const passive = async (label: string, work: () => Promise<void>) => {
        // 4. No passive epoch change: only measured when no reply is held and nothing explicit is still settling.
        const measurable = holds.length === 0;
        if (measurable) await quick();
        const epoch = server.getWriterEpoch();
        const from = server.calls.length;
        await work();
        await quick();
        if (measurable && server.getWriterEpoch() !== epoch) violations.push(`${label}: passive epoch change ${epoch} -> ${server.getWriterEpoch()}`);
        if (measurable) {
          // A passive step may replay this document's own already-dispatched event (same event ID, same epoch, under
          // its own live activation); it never acquires and never sends an event that was not sent before.
          const sentBefore = new Set(server.calls.slice(0, from).map(c => (c.body as { eventId?: string } | undefined)?.eventId)
            .filter(Boolean));
          const fresh = writesSince(server, from).filter(c => c.path === LISTING_CHECKPOINT_DOCUMENT_PATH
            || !sentBefore.has((c.body as { eventId?: string }).eventId));
          if (fresh.length > 0) violations.push(`${label}: passive write ${JSON.stringify(fresh.map(c => [c.path, c.body]))}`);
          stats.passiveReplays += writesSince(server, from).length - fresh.length;
        }
        stats.passive += 1;
      };

      for (const tab of tabs) await open(tab);
      check('setup');
      const steps = 18 + Math.floor(rnd() * 10);
      for (let step = 0; step < steps; step++) {
        stats.steps += 1;
        const tabIndex = Math.floor(rnd() * tabs.length);
        const tab = tabs[tabIndex];
        const roll = rnd();
        const label = `seed ${seed}${multi ? ' multi' : ''} step ${step}`;
        if (roll < 0.36) {
          if (!tab.admission) await open(tab);
          if (tab.admission) {
            const text = `Tab ${tabIndex} text ${step}`;
            try {
              const revision = editThrough(tab.admission, buyerA, text);
              tab.lastText = text;
              tab.lastRevision = revision;
              stats.edits += 1;
            } catch {
              tab.admission = undefined;
            }
          }
          await quick();
        } else if (roll < 0.52) {
          if (holds.length === 0) {
            const hold = holdNext(server, pick([LISTING_CHECKPOINT_DOCUMENT_PATH, LISTING_RETURN_ADVANCE_PATH]), pick(['applied', 'stale', 'lost'] as const));
            holds.push(hold.release);
            stats.holds += 1;
          }
        } else if (roll < 0.66) {
          const release = holds.shift();
          if (release) await act(async () => { release(); });
          await quick();
        } else if (roll < 0.76) {
          stats.reloads += 1;
          await passive(`${label} reload`, () => reload(tab));
        } else if (roll < 0.84) {
          await passive(`${label} focus`, async () => {
            if (tab.doc) await act(async () => { tab.doc!.win.dispatchEvent(new FocusEvent('focus')); });
          });
        } else if (roll < 0.92 || !multi) {
          await passive(`${label} reconcile`, () => open(tab));
        } else {
          server.foreignBoundEdit();
          owned.add('foreign-never-owned');
          await quick();
        }
        check(label);
      }

      // Drain: release every held reply, then a complete reload of every tab must show its latest text (or it is
      // already accepted). A server floor above an unsent seal hides it by design; that is counted, not shown.
      while (holds.length > 0) await act(async () => { holds.shift()!(); });
      await quick();
      await quick();
      check(`seed ${seed} drained`);
      for (const [index, tab] of tabs.entries()) {
        await passive(`seed ${seed} final reload ${index}`, () => reload(tab));
        check(`seed ${seed} final reload ${index}`);
        if (tab.lastText === undefined) continue;
        const journal = journalOf(tab)!;
        if (journal.conflict) stats.conflicts += 1;
        const held = tab.doc!.continuity.returnAdapter.conflictText?.current();
        const shown = tab.admission ? readThrough(tab.admission, buyerA)?.question : undefined;
        if (held?.question === tab.lastText) {
          stats.shownHeld += 1;
          if (!held.stillCurrent()) violations.push(`seed ${seed}: tab ${index} held text has no working copy authority`);
        } else if (shown === tab.lastText) {
          stats.shownAdmitted += 1;
        } else if (journal.acceptedRevision >= tab.lastRevision! && !journal.conflict) {
          stats.accepted += 1;
        } else if (server.getMinimumRevision() > tab.lastRevision!) {
          stats.floorHidden += 1;
        } else {
          violations.push(`seed ${seed}: tab ${index} latest text "${tab.lastText}" (rev ${tab.lastRevision}) not shown after reload `
            + `(held ${JSON.stringify(held?.question)}, shown ${JSON.stringify(shown)}, journal ${JSON.stringify(journal)}, `
            + `server ${server.getAcceptedEditRevision()}/${server.getMinimumRevision()})`);
        }
        if (journal.acceptedRevision >= tab.lastRevision!) stats.delivered += 1;
      }
      for (const tab of tabs) tab.doc?.continuity.dispose();
      server.disposeAll();
      return { violations, stats };
    }

    const randomRuns = Number(process.env.LISTING_RANDOM_RUNS ?? '12');
    const randomSeeds = Array.from({ length: randomRuns }, (_, i) => 0x5eed0 + i);
    it.each(randomSeeds.flatMap(seed => [[seed, false], [seed, true]] as const))(
      'keeps every recovery invariant across a seeded random interleaving (seed %i, second tab %s)',
      async (seed, multi) => {
        const { violations, stats } = await randomRun(seed, multi);
        (globalThis as unknown as { process: { stderr: { write: (s: string) => void } } }).process.stderr
          .write(`\nRANDOM ${JSON.stringify({ seed, multi, violations: violations.length, ...stats })}`);
        expect(violations).toEqual([]);
      },
      60_000,
    );

    it.each(['reported', 'absent'] as const)(
      'admits and acknowledges nothing on a bound readback without any writer record (accepted event %s)',
      async field => {
        const server = createServerHarness();
        server.setHandoff({ accountId: buyerA, method: 'password' });
        server.setReportAcceptedEvent(field === 'reported');
        const first = await boundOriginal(server, `no-record-${field}`);
        editQuestion('Text with no writer record');
        await waitFor(() => expect(sealJournal().pendingEdit).toBeUndefined());
        first.view.unmount();
        first.orig.continuity.dispose();
        sessionStorage.removeItem(LISTING_WRITER_JOURNAL);
        const custody = server.getCustody();
        const start = server.calls.length;
        const tab = server.makeDocumentContinuity();
        const result = await tab.continuity.returnAdapter.reconcile({ document, pathname: destination }, new AbortController().signal);
        // No evidence that any edit is this tab's own: Q&A is not available in this tab; nothing is held or written.
        expect(result.status).toBe('unavailable');
        expect(tab.continuity.returnAdapter.conflictText?.current()).toBeUndefined();
        expect(writesSince(server, start)).toHaveLength(0);
        expect(server.getCustody()).toEqual(custody);
        expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBeNull();
        server.disposeAll();
      },
    );
  });

  it('retires a refused correlated registration, registers once uncorrelated, and lets the later 201 cause no handoff, key release or source retirement', async () => {
    const authRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    const mockAdapter: AxiosAdapter = async config => {
      const url = config.url ?? '';
      const json = typeof config.headers?.toJSON === 'function'
        ? (config.headers.toJSON() as Record<string, unknown>)
        : (config.headers as Record<string, unknown> ?? {});
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(json)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
      authRequests.push({ url, headers });
      const correlated = Object.keys(headers).some(k => k.startsWith('x-listing-'));
      if (url === '/auth/register' && correlated) {
        // Companion BE contract: definite pre-commit refusal (reservation expired / stuck pending), no account created.
        throw Object.assign(new Error('Request failed with status code 403'), {
          isAxiosError: true,
          config,
          response: {
            data: { error: 'unavailable', code: 'continuity_precommit_refused' },
            status: 403,
            statusText: 'Forbidden',
            headers: {},
            config,
          },
        });
      }
      if (url === '/auth/register') {
        return {
          data: { id: buyerA, email: 'newbuyer@example.test', email_verified_at: null },
          status: 201,
          statusText: 'Created',
          headers: {},
          config,
        };
      }
      if (url === '/auth/login') {
        return { data: { access_token: makeJwt(buyerA), token_type: 'bearer' }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (url === '/auth/me') {
        return {
          data: { id: buyerA, email: 'newbuyer@example.test', email_verified_at: '2026-12-21T10:00:00Z' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      throw new Error(`Unexpected Axios request: ${url}`);
    };
    api.defaults.adapter = mockAdapter;
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    const server = createServerHarness();
    const doc = server.makeDocumentContinuity();
    const view = render(renderMarketplaceSurface(doc.continuity, 'refused-reg'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    await waitFor(() => expect(textarea.readOnly).toBe(false));
    editQuestion('Question kept across a refused registration');
    await screen.findByRole('button', { name: 'Ask allAI' });
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('button', { name: copy.sellerSignUp }));
    await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(registerHref));
    const slot = `ai-market:continuity:${flowId}`;
    const snapshotBefore = sessionStorage.getItem(slot);
    expect(snapshotBefore).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeTruthy();

    route(registerHref);
    view.rerender(renderMarketplaceSurface(doc.continuity, 'refused-reg-form'));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'newbuyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password-1234' } });
    fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'password-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });
    await waitFor(() => expect(authRequests.map(r => r.url)).toEqual(['/auth/register', '/auth/register']));
    expect(authRequests[0]!.headers).toMatchObject({
      [LISTING_RETURN_ATTEMPT_HEADER.toLowerCase()]: attemptId,
      [LISTING_FLOW_GRANT_HEADER.toLowerCase()]: credential,
    });
    expect(Object.keys(authRequests[1]!.headers).some(k => k.startsWith('x-listing-'))).toBe(false);
    expect(screen.queryByText('Registration failed.')).toBeNull();
    // Stale attempt retired in this tab; the rightful snapshot is untouched.
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
    expect(sessionStorage.getItem(slot)).toBe(snapshotBefore);

    // Later sign-in for the newly created account sends no continuity correlation.
    route(loginHref);
    await authApi.login({ email: 'newbuyer@example.test', password: 'password-1234' });
    expect(authRequests.at(-1)!.url).toBe('/auth/login');
    expect(Object.keys(authRequests.at(-1)!.headers).some(k => k.startsWith('x-listing-'))).toBe(false);

    // Returning signed in to the listing never hands off, releases a key or retires the source of the old attempt.
    await act(async () => { setAuth(buyerA, true); });
    route(destination);
    view.rerender(renderMarketplaceSurface(doc.continuity, 'refused-reg-returned'));
    const completion = await doc.continuity.returnAdapter.reconcile(
      { document, pathname: destination },
      new AbortController().signal,
    );
    expect(completion.status).not.toBe('completed');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    const forbidden = [
      LISTING_RETURN_HANDOFF_PATH,
      LISTING_RETURN_RECONCILE_PATH,
      LISTING_RETURN_RESTORE_PATH,
      LISTING_RETURN_ADVANCE_PATH,
      LISTING_FLOW_REVOKE_PATH,
    ];
    expect(server.calls.filter(c => forbidden.includes(c.path))).toEqual([]);
    expect(server.isAnonymousSourceRetired()).toBe(false);
    expect(server.isFlowRevoked()).toBe(false);
    expect(writes.createInquiry).not.toHaveBeenCalled();

    view.unmount();
    server.disposeAll();
  });
});
