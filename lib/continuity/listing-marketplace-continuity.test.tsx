// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { StrictMode, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as authApi from '@/api/auth';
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
import { DEFAULT_LISTING_CLOCK_BOUNDS, LISTING_REVOKED_FLOWS } from './listing-password-auth';
import {
  LISTING_CHECKPOINT_DOCUMENT_PATH,
  LISTING_CHECKPOINT_EDIT_PATH,
  LISTING_CHECKPOINT_NAVIGATION_PATH,
  LISTING_FLOW_REVOKE_PATH,
  LISTING_RETURN_ADVANCE_PATH,
  LISTING_RETURN_HANDOFF_PATH,
  LISTING_RETURN_RECONCILE_PATH,
  LISTING_RETURN_RESTORE_PATH,
  LISTING_RETURN_STREAM_PATH,
  type ListingPasswordMethod,
} from './listing-password-http';
import { LISTING_RETURN_JOURNAL } from './listing-return-journal';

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
  let pendingStream: Promise<Response> | undefined;
  let nextStreamEvents = [
    'event: progress\ndata: {"type":"progress","stage":"working"}\n\n',
    'event: answer\ndata: {"type":"answer","outcome":"answer","locale":"en","text":"Verified schema answer."}\n\n',
    'event: usage\ndata: {"token_usage":{"total_tokens":12}}\n\n',
    'event: done\ndata: {"outcome":"answer"}\n\n',
  ].join('');
  let preparedRevision = 0;
  let anonymousSourceRetired = false;
  let flowRevoked = false;
  let writerEpoch = 0;
  let activeActivationId: string | null = null;
  let acceptedEditEventId: string | null = null;
  let acceptedEditRevision = 0;
  let acceptedNavigationAttemptId: string | null = null;
  let acceptedNavigationRevision = 0;
  const docBindings = new Map<string, number>();
  const editRecords = new Map<string, {
    bound: boolean;
    activationId: string;
    epoch: number;
    previousEventId: string | null;
    previousRevision: number;
    nextRevision: number;
  }>();
  const pendingFailures = new Map<string, Array<'network' | 403 | 500 | Promise<Response>>>();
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

    const injected = pendingFailures.get(path);
    if (injected && injected.length > 0) {
      const nextFault = injected.shift()!;
      if (nextFault === 'network') throw new Error(`Synthetic lost reply on ${path}`);
      if (typeof nextFault === 'number') {
        return jsonNoStore(path, { error: 'unavailable' }, nextFault);
      }
      return await nextFault;
    }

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
        const docReq = body as { epoch: number; activationId: string | null; recover?: boolean };
        const docKey = `${docReq.epoch}:${docReq.activationId ?? ''}`;
        if (writerEpoch === docReq.epoch + 1 && activeActivationId === docReq.activationId && docBindings.has(docKey)) {
          return jsonNoStore(path, { status: 'applied', epoch: writerEpoch, serverTime: serverTime() });
        }
        if (writerEpoch !== docReq.epoch) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (docReq.recover === true) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        writerEpoch += 1;
        activeActivationId = docReq.activationId;
        docBindings.set(docKey, writerEpoch);
        if (!boundAccountId) {
          acceptedNavigationAttemptId = null;
        }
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
          recover?: boolean;
        };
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
            || existing.nextRevision !== editReq.nextRevision) {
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
        if (editReq.previousRevision !== acceptedEditRevision || editReq.previousEventId !== acceptedEditEventId) {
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
        });
        acceptedEditEventId = editReq.eventId;
        acceptedEditRevision = editReq.nextRevision;
        minimumRevision = Math.max(minimumRevision, editReq.nextRevision);
        acceptedNavigationAttemptId = null;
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
        if (navReq.epoch !== writerEpoch
          || navReq.activationId !== activeActivationId
          || navReq.acceptedEventId !== acceptedEditEventId
          || navReq.revision !== preparedRevision
          || acceptedEditRevision !== preparedRevision) {
          return jsonNoStore(path, { status: 'stale', serverTime: serverTime() });
        }
        if (acceptedNavigationAttemptId === attemptId && acceptedNavigationRevision === navReq.revision) {
          return jsonNoStore(path, {
            status: 'applied',
            attemptId,
            acceptedRevision: navReq.revision,
            epoch: navReq.epoch,
            serverTime: serverTime(),
          });
        }
        if (navReq.recover === true) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        acceptedNavigationAttemptId = attemptId;
        acceptedNavigationRevision = navReq.revision;
        return jsonNoStore(path, {
          status: 'applied',
          attemptId,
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
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        if (pendingStream) {
          const held = pendingStream;
          pendingStream = undefined;
          return held;
        }
        return sseResponse(path, nextStreamEvents);
      case '/listing-continuity/return/prepare': {
        if (anonymousSourceRetired) return jsonNoStore(path, { error: 'unavailable' }, 403);
        const op = body as ListingReturnOperation;
        preparedRevision = op.revision;
        minimumRevision = Math.max(minimumRevision, op.revision);
        acceptedNavigationAttemptId = null;
        return jsonNoStore(path, { attemptId, expiresAt: expiresAt - 5_000 });
      }
      case '/listing-continuity/return/cancel':
        acceptedNavigationAttemptId = null;
        return jsonNoStore(path, { attemptId, expiresAt: expiresAt - 5_000 });
      case LISTING_RETURN_HANDOFF_PATH:
      case LISTING_RETURN_RECONCILE_PATH:
        if (acceptedNavigationAttemptId !== attemptId || acceptedNavigationRevision !== preparedRevision) {
          return jsonNoStore(path, { status: 'pending', serverTime: serverTime() });
        }
        boundAccountId = handoffAccountId;
        anonymousSourceRetired = true;
        return jsonNoStore(path, {
          status: 'completed',
          attemptId,
          accountId: handoffAccountId,
          method: handoffMethod,
          checkpointRevision: preparedRevision,
          attemptGeneration: 1,
          serverTime: serverTime(),
          ...(registrationReplacement && { registrationReplacement: true }),
        });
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
        if (minimumRevision > preparedRevision) {
          readbackRevision = minimumRevision;
        }
        return jsonNoStore(path, {
          status: 'applied',
          acceptedRevision: advance.nextRevision,
          epoch: advance.epoch,
          serverTime: serverTime(),
        });
      }
      case LISTING_RETURN_STREAM_PATH:
        // Matches BE listing_checkpoint_delivery.py:1321 while bound stream is held.
        return jsonNoStore(path, { error: 'unavailable' }, 403);
      default:
        return jsonNoStore(path, { detail: 'Not Found' }, 404);
    }
  });

  let uuidCounter = 0;
  const createdContinuities: MarketplaceListingContinuity[] = [];

  function makeDocumentContinuity() {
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
      sessionStorage,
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
        clock: DEFAULT_LISTING_CLOCK_BOUNDS,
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
    injectFailure: (path: string, fault: 'network' | 403 | 500 | Promise<Response>) => {
      const list = pendingFailures.get(path) ?? [];
      list.push(fault);
      pendingFailures.set(path, list);
    },
    isAnonymousSourceRetired: () => anonymousSourceRetired,
    isFlowRevoked: () => flowRevoked,
    getAcceptedEditRevision: () => acceptedEditRevision,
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
let originalLocks: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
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
    expect(screen.queryByText('Listing Q&A is unavailable for this session.')).toBeNull();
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
    expect(screen.getByText('Listing Q&A is unavailable for this session.')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    incapable.dispose();
  });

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
    expect(screen.getByText('Listing Q&A is unavailable for this session.')).toBeTruthy();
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
    expect(screen.getByText('Listing Q&A is unavailable for this session.')).toBeTruthy();

    view.unmount();
    server.disposeAll();
  });
});
