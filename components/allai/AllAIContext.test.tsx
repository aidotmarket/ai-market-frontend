// @vitest-environment jsdom

import '@/tests/support-network-trap';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({
  pathname: '/listings/example-listing',
  search: new URLSearchParams(),
  authRouter: { replace: vi.fn() },
  getCapabilities: vi.fn(async () => ({ seller: { effective_status: 'active' } })),
  getPairingCapabilities: vi.fn(async () => ({ onboarding_enabled: true })),
  createInquiry: vi.fn(),
  auth: {
    hydrated: true,
    isAuthenticated: false,
    user: null as null | {
      id?: string;
      role?: string;
      first_name?: string;
      company_name?: string;
      email_verified_at?: string;
    },
    token: null as string | null,
    login: vi.fn(),
    register: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => mocks.authRouter,
  useSearchParams: () => mocks.search,
}));

const authSubscribers = new Set<(state: typeof mocks.auth, prior: typeof mocks.auth) => void>();
vi.mock('@/store/auth', () => ({
  authSessionIdentity: (state: typeof mocks.auth) => state.token ? state.user?.id ?? null : null,
  useAuthStore: Object.assign((select?: (state: typeof mocks.auth) => unknown) => select ? select(mocks.auth) : mocks.auth, {
    getState: () => mocks.auth,
    setState: (patch: Partial<typeof mocks.auth>) => {
      const prior = { ...mocks.auth };
      Object.assign(mocks.auth, patch);
      authSubscribers.forEach(listener => listener(mocks.auth, prior));
    },
    subscribe: (listener: (state: typeof mocks.auth, prior: typeof mocks.auth) => void) => {
    authSubscribers.add(listener);
    return () => { authSubscribers.delete(listener); };
  } }),
}));
vi.mock('@/api/conversations', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/conversations')>(),
  createInquiry: mocks.createInquiry,
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/Providers', () => ({ Providers: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/Layout', () => ({ Layout: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('@/components/PendingProfileChanges', () => ({ PendingProfileChanges: () => null }));
vi.mock('@/lib/vectoraizHandoff', () => ({ useHandoffBoundary: () => {} }));
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn(async () => false) }));
vi.mock('@/api/legal', () => ({ getCurrentTerms: vi.fn(async () => ({})) }));
vi.mock('@/components/OAuthButtons', () => ({ default: () => null }));
vi.mock('@/api/capabilities', () => ({
  getCapabilities: mocks.getCapabilities,
}));
vi.mock('@/api/sellerGateways', () => ({
  getPairingCapabilities: mocks.getPairingCapabilities,
}));

import { AllAIProvider, useAllAI } from './AllAIContext';
import { RouterContext } from 'next/dist/shared/lib/router-context.shared-runtime';
import type { NextRouter } from 'next/router';
import { ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import { observeListingSellerDraftRoute } from '@/lib/continuity/listing-seller-draft';
import { SupportPrivateBoundary } from '@/components/SupportPrivateBoundary';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import { api } from '@/api/client';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import AllAIPanel from './AllAIPanel';
import AllAIMessage from './AllAIMessage';
import { anonymousAllAIResources, ANONYMOUS_ALLAI_LOCALES } from '@/lib/i18n/anonymous-allai';
vi.mock('./WizardAllAIBridge', () => ({ useWizardBridge: () => null }));

const SESSION_KEY = 'allai-session-id';
const SESSION_URL = 'http://localhost:8000/api/allai/support/anonymous/session';
const MESSAGE_URL = 'http://localhost:8000/api/allai/support/anonymous/message';
const STATUS_URL = 'http://localhost:8000/api/allai/support/anonymous/status';
const GENERIC_ERROR = 'Sorry, something went wrong. Please try again.';
const LIMIT_ERROR = "You've reached the chat limit for now. Please try again later. Meanwhile you can search listings directly, or post a request and sellers will come to you.";

type ContextValue = ReturnType<typeof useAllAI>;
type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

let currentContext: ContextValue | null = null;
let fetchMock: FetchMock;

function Probe() {
  currentContext = useAllAI();
  return null;
}

function context(): ContextValue {
  if (!currentContext) throw new Error('AllAI context is not mounted');
  return currentContext;
}

function RenderedMessages() {
  const { messages, isStreaming } = useAllAI();
  return messages.map((message) => (
    <AllAIMessage key={message.id} message={message} isStreaming={isStreaming} />
  ));
}

function renderProvider(storedSessionId = 'stale-session', showMessages = false) {
  sessionStorage.setItem(SESSION_KEY, storedSessionId);
  const provider = () => (
    <AllAIProvider>
      <Probe />
      {showMessages && <RenderedMessages />}
    </AllAIProvider>
  );
  const view = render(provider());
  return { ...view, rerenderProvider: () => view.rerender(provider()) };
}

function response(status: number, data: unknown = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    body: null,
    json: vi.fn().mockResolvedValue(data),
  } as unknown as Response;
}

function sseResponse(text = 'answer') {
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ text })}\n\n`)];
  const reader = {
    read: vi.fn(async () =>
      chunks.length > 0
        ? { done: false, value: chunks.shift() }
        : { done: true, value: undefined }
    ),
    releaseLock: vi.fn(),
    cancel: vi.fn(),
  };
  return {
    status: 200,
    ok: true,
    body: { getReader: () => reader },
    json: vi.fn(),
  } as unknown as Response;
}

const HOLD_SSE_OPEN = Symbol('hold SSE open');

function sseEvents(...events: (Record<string, unknown> | string | Error | typeof HOLD_SSE_OPEN)[]) {
  const chunks = events.map((event) => event instanceof Error || event === HOLD_SSE_OPEN ? event : new TextEncoder().encode(
    typeof event === 'string' ? event : `data: ${JSON.stringify(event)}\n\n`
  ));
  const reader = {
    read: vi.fn(async () => {
      const chunk = chunks.shift();
      if (chunk === HOLD_SSE_OPEN) {
        return new Promise<ReadableStreamReadResult<Uint8Array>>(() => {});
      }
      if (chunk instanceof Error) throw chunk;
      return chunk ? { done: false, value: chunk } : { done: true, value: undefined };
    }),
    releaseLock: vi.fn(),
    cancel: vi.fn(),
  };
  return {
    status: 200,
    ok: true,
    body: { getReader: () => reader },
    json: vi.fn(),
  } as unknown as Response;
}

function streamReadFailure(error = new Error('stream read failed'), partial?: string) {
  const reader = {
    read: vi.fn().mockRejectedValue(error),
    releaseLock: vi.fn(),
    cancel: vi.fn(),
  };
  if (partial) {
    reader.read.mockResolvedValueOnce({
      done: false,
      value: new TextEncoder().encode(`data: ${JSON.stringify({ text: partial })}\n\n`),
    });
  }
  return {
    status: 200,
    ok: true,
    body: { getReader: () => reader },
    json: vi.fn(),
  } as unknown as Response;
}

function abortError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function requestUrl(call: Parameters<typeof fetch>) {
  return String(call[0]);
}

function requestInit(call: Parameters<typeof fetch>) {
  return call[1] as RequestInit;
}

function messageCalls() {
  return fetchMock.mock.calls.filter((call) => requestUrl(call) === MESSAGE_URL);
}

function creationCalls() {
  return fetchMock.mock.calls.filter(
    (call) => requestUrl(call) === SESSION_URL && requestInit(call).method === 'POST'
  );
}

function messagePayload(call: Parameters<typeof fetch>) {
  return JSON.parse(String(requestInit(call).body));
}

async function send(text = 'hello') {
  await act(async () => {
    await context().sendMessage(text);
  });
}

function expectSinglePair(assistantContent: string) {
  expect(context().messages.map(({ role, content }) => ({ role, content }))).toEqual([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: assistantContent },
  ]);
}

beforeEach(() => {
  let now = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => ++now);
  mocks.auth.user = null;
  mocks.auth.isAuthenticated = false;
  mocks.createInquiry.mockReset();
  mocks.auth.token = null;
  mocks.getCapabilities.mockReset();
  mocks.getPairingCapabilities.mockReset();
  mocks.pathname = '/listings/example-listing';
  currentContext = null;
  sessionStorage.clear();
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});

describe('signed-in message contract', () => {
  it('forwards only gateway locators for the current authenticated visit', async () => {
    mocks.pathname = '/dashboard/gateways';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (String(input) === SESSION_URL) return response(200, { session_id: 'private-test-session' });
      if (String(input) === MESSAGE_URL) return sseEvents(
        'event: gateway_on',
        'boarding\ndata: {"items":[]}\n\n',
        { type: 'answer', text: 'Checklist answer' },
        { type: 'delta', chunk: 'This data is outside the checklist answer.' },
      );
      throw new Error('Unexpected request');
    });
    const view = renderProvider();
    const gateway = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
    const attempt = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
    const capture = vi.fn(() => ({ code: 'private form value' }));
    const reveal = document.createElement('div');
    reveal.innerHTML = '<input value="ABCD-EFGH-JKMN" /><span>hidden reveal state</span>';
    view.container.append(reveal);
    act(() => {
      context().setFormSnapshotGetter(capture);
      context().registerGatewayLocators?.(gateway, attempt);
    });
    await send('Check my gateway checklist');
    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: mocks.pathname, gateway_id: gateway, attempt_id: attempt });
    expect(messagePayload(messageCalls()[0]).session_id).toBe('private-test-session');
    expect(context().messages.at(-1)?.content).toBe('Checklist answer');
    expect(String(requestInit(messageCalls()[0]).body)).not.toMatch(/ABCD-EFGH-JKMN|hidden reveal state|private form value/);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('stale-session');
    expect(capture).not.toHaveBeenCalled();
    mocks.auth.user = { id: 'seller-two', role: 'seller' };
    mocks.auth.token = 'seller-two-bearer';
    view.rerenderProvider();
    expect(context().messages).toEqual([]);
    await send();
    expect(messagePayload(messageCalls()[1]).context).toEqual({ page: '/dashboard' });
    mocks.auth.user = null;
    mocks.auth.token = null;
    view.rerenderProvider();
    await send();
    expect(messagePayload(messageCalls()[2]).context).toEqual({ page: '/dashboard' });
  });

  it.each([
    'Why are my selected gateway files blocked?',
    '¿Por qué están bloqueados mis archivos seleccionados de la puerta de enlace?',
    '为什么我选中的网关文件被阻止了？',
  ])('sends the saved listing selector for a gateway question from its editor: %s', async (question) => {
    const gateway = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
    const listing = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
    mocks.pathname = `/dashboard/listings/${listing}/edit`;
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === SESSION_URL) return response(200, { session_id: 'private' });
      if (String(input) === MESSAGE_URL) {
        const request = JSON.parse(String(init?.body));
        if (request.context.gateway_id) return sseEvents(
          'event: gateway_onboarding\ndata: {"items":[]}\n\n',
          { type: 'answer', text: 'Your selected files are blocked.' },
        );
        return sseResponse('General help');
      }
      return response(200, { messages: [] });
    });
    renderProvider();
    act(() => { context().registerGatewayLocators?.(gateway, undefined, listing); });
    await send(question);
    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: '/dashboard/gateways', gateway_id: gateway, listing_id: listing });
    expect(context().messages.at(-1)?.content).toBe('Your selected files are blocked.');
    await send('How do I change my payout account?');
    expect(messagePayload(messageCalls()[1]).context).toEqual({ page: '/dashboard/listings' });
  });

  it.each([
    {
      locale: 'en',
      checklist: 'Is the account step on my gateway checklist complete?',
      billing: ['Where do I see my gateway billing history?'],
      password: 'How do I reset my gateway password?',
    },
    {
      locale: 'es',
      checklist: '¿Está completo el paso de la cuenta en la lista de verificación de mi puerta de enlace?',
      billing: [
        '¿Dónde veo las facturas de mi puerta de enlace?',
        '¿Dónde veo la facturación de la cuenta de mi puerta de enlace?',
        '¿Dónde veo la facturacion de la cuenta de mi puerta de enlace?',
      ],
      password: '¿Cómo restablezco la contraseña de mi puerta de enlace?',
    },
    {
      locale: 'zh-Hans',
      checklist: '我的网关清单中的账户步骤完成了吗？',
      billing: ['在哪里查看我的网关账单？'],
      password: '如何重置我的网关密码？',
    },
  ] as const)('routes gateway account checklist, billing, and password questions in $locale', async ({
    locale, checklist, billing, password,
  }) => {
    const gateway = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
    mocks.pathname = '/dashboard/gateways';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === SESSION_URL) return response(200, { session_id: 'private' });
      if (String(input) === MESSAGE_URL) return sseResponse();
      return response(200, { messages: [] });
    });
    renderProvider();
    act(() => {
      context().setLocale(locale);
      context().registerGatewayLocators?.(gateway);
    });

    await send(checklist);
    for (const question of billing) {
      await send(question);
    }
    await send(password);

    expect(messageCalls().map(messagePayload)).toEqual([
      expect.objectContaining({ locale, message: checklist, session_id: 'private',
        context: { page: '/dashboard/gateways', gateway_id: gateway } }),
      ...billing.map(message => expect.objectContaining({
        locale, message, session_id: 'stale-session', context: { page: '/dashboard' },
      })),
      expect.objectContaining({ locale, message: password, session_id: 'stale-session', context: { page: '/dashboard' } }),
    ]);
  });

  it.each([
    ['exposure withdrawn', () => mocks.getPairingCapabilities.mockResolvedValueOnce({ onboarding_enabled: false })],
    ['exposure read failed', () => mocks.getPairingCapabilities.mockRejectedValueOnce(new Error('Network error'))],
  ] as const)('fails closed in the draft editor when %s', async (_label, withdraw) => {
    const listing = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
    mocks.pathname = `/dashboard/listings/${listing}/edit`;
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    fetchMock.mockImplementation(async (input) => String(input) === SESSION_URL
      ? response(200, { session_id: 'private' }) : response(200, { messages: [] }));
    renderProvider('stale-session', true);
    act(() => { context().registerGatewayLocators?.('647e1fc6-0926-4bdf-b564-b8b5a7b3b706', undefined, listing); });
    withdraw();
    await send('Why are my selected gateway files blocked?');
    expect(screen.getByText(/We could not check your gateway/)).toBeTruthy();
    expect(messageCalls()).toHaveLength(0);
  });

  it.each(['logout', 'switch'] as const)('clears the first failed private turn on %s', async (change) => {
    mocks.pathname = '/dashboard/gateways';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    mocks.getPairingCapabilities.mockRejectedValueOnce(new Error('Network error'));
    fetchMock.mockImplementation(async (input) => String(input) === SESSION_URL
      ? response(200, { session_id: 'private' }) : response(200, { messages: [] }));
    const view = renderProvider('stale-session', true);
    act(() => { context().registerGatewayLocators?.('647e1fc6-0926-4bdf-b564-b8b5a7b3b706'); });
    const question = 'Check my gateway checklist';

    await send(question);
    const error = await screen.findByText(/We could not check your gateway/);
    expect(screen.getByText(question)).toBeTruthy();
    expect(messageCalls()).toHaveLength(0);

    mocks.auth.user = change === 'switch' ? { id: 'seller-two', role: 'seller' } : null;
    mocks.auth.token = change === 'switch' ? 'seller-two-bearer' : null;
    view.rerenderProvider();

    expect(screen.queryByText(question)).toBeNull();
    expect(error.isConnected).toBe(false);
    expect(context().messages).toEqual([]);
  });

  it.each([
    ['safe failure', { type: 'safe_failure', outcome: 'retrieval_unavailable', text: 'Open payout settings for help.' },
      anonymousAllAIResources('en').safeOutcomes.retrieval_unavailable],
    ['error', { type: 'error', message: 'Payout guidance is temporarily unavailable.' }, 'Payout guidance is temporarily unavailable.'],
    ['delta', { type: 'delta', chunk: 'Manage payouts in account settings.' }, 'Manage payouts in account settings.'],
    ['empty response', { type: 'done' }, GENERIC_ERROR],
    ['ticket card', { type: 'ticket_status', cards: [{ public_ref: 'PAYOUT-42', status: 'awaiting_support',
      priority: 'normal', issue_class: 'payout', collapsed: false, updated_at: '2026-12-03T08:12:34Z',
      last_ticket_message_at: null }] }, 'awaiting support'],
  ] as const)('renders normal guidance on a gateway page for a payout question receiving a %s', async (_label, event, guidance) => {
    mocks.pathname = '/dashboard/gateways/647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    mocks.getCapabilities.mockRejectedValue(new Error('Capability service unavailable'));
    mocks.getPairingCapabilities.mockRejectedValue(new Error('Pairing service unavailable'));
    fetchMock.mockImplementation(async (input) => String(input) === MESSAGE_URL
      ? sseEvents(event) : response(200, { messages: [] }));
    renderProvider('stale-session', true);
    act(() => { context().registerGatewayLocators?.('647e1fc6-0926-4bdf-b564-b8b5a7b3b706'); });
    await send('How do I change my payout account?');
    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: '/dashboard' });
    expect(messagePayload(messageCalls()[0]).session_id).toBe('stale-session');
    expect(screen.getByText(guidance)).toBeTruthy();
    expect(mocks.getCapabilities).not.toHaveBeenCalled();
    expect(mocks.getPairingCapabilities).not.toHaveBeenCalled();
  });

  it('renders a normal failure when a gateway question gets no private event', async () => {
    mocks.pathname = '/dashboard/gateways';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === SESSION_URL) return response(200, { session_id: 'private' });
      if (String(input) === MESSAGE_URL) return sseEvents({ type: 'safe_failure', outcome: 'answer_unverified', text: 'No verified answer.' });
      return response(200, { messages: [] });
    });
    renderProvider('stale-session', true);
    act(() => { context().registerGatewayLocators?.('647e1fc6-0926-4bdf-b564-b8b5a7b3b706'); });
    await send('Check my gateway checklist');
    expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.answer_unverified)).toBeTruthy();
  });

  it.each(['logout', 'switch'] as const)('fences a delayed private response across %s', async (change) => {
    mocks.pathname = '/dashboard/gateways';
    mocks.auth.user = { id: 'seller-one', role: 'seller' };
    mocks.auth.token = 'seller-one-bearer';
    let resolve!: (value: Response) => void;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === SESSION_URL) return response(200, { session_id: 'private' });
      if (String(input) === MESSAGE_URL) return new Promise<Response>(done => { resolve = done; });
      return response(200, { messages: [] });
    });
    const view = renderProvider();
    act(() => { context().registerGatewayLocators?.('647e1fc6-0926-4bdf-b564-b8b5a7b3b706'); });
    let pending!: Promise<void>;
    await act(async () => { pending = context().sendMessage('Check my gateway checklist'); });
    const signal = requestInit(messageCalls()[0]).signal!;
    act(() => {
      mocks.auth.user = change === 'switch' ? { id: 'seller-two', role: 'seller' } : null;
      mocks.auth.token = change === 'switch' ? 'seller-two-bearer' : null;
      advanceAuthSessionOwner(false);
      view.rerenderProvider();
    });
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve(sseResponse('Previous seller private response')); await pending; });
    expect(context().messages).toEqual([]);
    expect(context().isStreaming).toBe(false);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('stale-session');
  });

  it('keeps identity in authorization and sends only backend-supported page context', async () => {
    mocks.auth.user = {
      role: 'buyer',
      first_name: 'Synthetic',
      company_name: 'Synthetic Buyer',
    };
    mocks.auth.token = 'signed-in-token';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return sseResponse();
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();

    expect(messageCalls()).toHaveLength(1);
    expect(messagePayload(messageCalls()[0])).toEqual({
      session_id: 'stale-session',
      message: 'hello',
      context: { page: '/listings/example-listing', listing_id: 'example-listing' },
      locale: 'en',
      stream: true,
    });
    expect(requestInit(messageCalls()[0]).headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer signed-in-token',
    });
    expectSinglePair('answer');
  });
});

describe('anonymous visitor surface contract', () => {
  it.each(['/', '/find-data', '/search'])(
    'activates the anonymous mode only on the approved route %s',
    async (pathname) => {
      mocks.pathname = pathname;
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === STATUS_URL) {
          return response(200, {
            available: true,
            reason: 'available',
            supported_locales: ['en', 'es', 'zh-Hans'],
            cache_seconds: 5,
          });
        }
        if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
        throw new Error(`Unexpected request: ${url}`);
      });

      renderProvider();
      expect(context().anonymousSurfaceActive).toBe(true);
      await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    }
  );

  it('keeps the anonymous mode and status poll off outside the approved routes', async () => {
    mocks.pathname = '/pricing';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    expect(context().anonymousSurfaceActive).toBe(false);
    expect(context().anonymousAvailable).toBe(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${SESSION_URL}/stale-session`));
    expect(fetchMock.mock.calls.some((call) => requestUrl(call) === STATUS_URL)).toBe(false);
  });

  it('checks readiness without creating a session and sends the selected locale', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: true,
          reason: 'available',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return sseResponse('respuesta');
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(STATUS_URL, { cache: 'no-store' }));
    await act(async () => context().open());
    expect(creationCalls()).toHaveLength(0);

    act(() => context().setLocale('es'));
    await send();
    expect(messagePayload(messageCalls()[0]).locale).toBe('es');
  });

  it('prevents sending when the anonymous backend is unavailable', async () => {
    mocks.pathname = '/search';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: false,
          reason: 'surface_disabled',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(context().anonymousAvailable).toBe(false));
    await send();

    expect(creationCalls()).toHaveLength(0);
    expect(messageCalls()).toHaveLength(0);
    expect(context().messages.at(-1)?.safeOutcome).toBe('surface_disabled');
  });

  it('fails closed while readiness is still pending', async () => {
    mocks.pathname = '/';
    const status = deferred<Response>();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === STATUS_URL) return status.promise;
      if (url === SESSION_URL && init?.method === 'POST') return response(200, { session_id: 'new' });
      if (url === MESSAGE_URL) return sseResponse();
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider('');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(STATUS_URL, { cache: 'no-store' }));
    expect(context().anonymousAvailable).toBe(false);
    await send();

    expect(creationCalls()).toHaveLength(0);
    expect(messageCalls()).toHaveLength(0);
  });

  it('rejects a duplicated locale registry instead of treating it as exact', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: true,
          reason: 'available',
          supported_locales: ['en', 'en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(STATUS_URL, { cache: 'no-store' }));
    expect(context().anonymousAvailable).toBe(false);
  });

  it('rejects a truthy non-boolean availability value', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: 'yes',
          reason: 'available',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(STATUS_URL, { cache: 'no-store' }));
    expect(context().anonymousAvailable).toBe(false);
    await send();
    expect(creationCalls()).toHaveLength(0);
    expect(messageCalls()).toHaveLength(0);
  });

  it('restores focus to the remounted launcher after close', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider();

    const original = document.createElement('button');
    original.id = 'allai-launcher';
    document.body.append(original);
    original.focus();
    act(() => context().open());
    original.remove();

    const replacement = document.createElement('button');
    replacement.id = 'allai-launcher';
    document.body.append(replacement);
    act(() => context().close());

    await waitFor(() => expect(document.activeElement).toBe(replacement));
    replacement.remove();
  });

  it('accepts only a route-bound account next step from a validated answer', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: true,
          reason: 'available',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        return sseEvents({
          type: 'answer',
          text: 'You can buy this listing after creating an account.',
          source_revision_set: 'a'.repeat(64),
          next_step: {
            action: 'buy_listing',
            label: 'Buy listing',
            url: '/listings/example-listing',
            requires_account: true,
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    await send();

    expect(context().messages.at(-1)).toMatchObject({
      content: 'You can buy this listing after creating an account.',
      factRevisionSet: 'a'.repeat(64),
      nextStep: {
        action: 'buy_listing',
        url: '/listings/example-listing',
        requires_account: true,
      },
    });
  });

  it('drops a next step whose account flag conflicts with its public action', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: true,
          reason: 'available',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        return sseEvents({
          type: 'answer',
          text: 'Browse public listings.',
          source_revision_set: 'b'.repeat(64),
          next_step: {
            action: 'browse_listings',
            label: 'Browse listings',
            url: '/listings',
            requires_account: true,
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    await send();

    expect(context().messages.at(-1)?.nextStep).toBeUndefined();
  });

  it('renders a safe failure without an account next step', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) {
        return response(200, {
          available: true,
          reason: 'available',
          supported_locales: ['en', 'es', 'zh-Hans'],
          cache_seconds: 5,
        });
      }
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        return sseEvents({
          type: 'safe_failure',
          outcome: 'no_matches',
          text: 'No matches were found for this query at this time.',
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    await send();

    expect(context().messages.at(-1)).toMatchObject({
      content: 'No matches were found for this query at this time.',
      safeOutcome: 'no_matches',
    });
    expect(context().messages.at(-1)?.nextStep).toBeUndefined();
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('anonymous initial-message stale-session recovery', () => {
  it('recovers 404 -> fresh session -> 200 SSE once with one UI pair and the same AbortSignal', async () => {
    let messageAttempt = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === SESSION_URL && init?.method === 'POST') {
        return response(200, { session_id: 'fresh-session' });
      }
      if (url === MESSAGE_URL) {
        messageAttempt += 1;
        return messageAttempt === 1 ? response(404, { detail: 'unrelated routing 404' }) : sseResponse();
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${SESSION_URL}/stale-session`));
    await send();

    expect(messageCalls()).toHaveLength(2);
    expect(creationCalls()).toHaveLength(1);
    const [initialCall, retryCall] = messageCalls();
    const initialPayload = messagePayload(initialCall);
    const retryPayload = messagePayload(retryCall);
    expect(initialPayload).toEqual({
      session_id: 'stale-session',
      message: 'hello',
      context: { page: '/listings/example-listing', listing_id: 'example-listing' },
      locale: 'en',
      stream: true,
    });
    expect(retryPayload).toEqual({ ...initialPayload, session_id: 'fresh-session' });
    expect(requestInit(retryCall).headers).toBe(requestInit(initialCall).headers);
    expect(requestInit(retryCall).signal).toBe(requestInit(initialCall).signal);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');
    expectSinglePair('answer');
  });

  it('bounds a 404 -> 404 sequence to one replacement and two message attempts without body matching', async () => {
    const routing404 = response(404, { detail: 'route does not exist' });
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === SESSION_URL && init?.method === 'POST') {
        return response(200, { session_id: 'fresh-session' });
      }
      if (url === MESSAGE_URL) return routing404;
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();

    expect(messageCalls()).toHaveLength(2);
    expect(creationCalls()).toHaveLength(1);
    expect(routing404.json).not.toHaveBeenCalled();
    expectSinglePair('');
    expect(context().messages.at(-1)?.listingFailure).toBe('error');
  });

  it('does not retry the message when replacement-session creation fails', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === SESSION_URL && init?.method === 'POST') return response(500);
      if (url === MESSAGE_URL) return response(404);
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();

    expect(messageCalls()).toHaveLength(1);
    expect(creationCalls()).toHaveLength(1);
    expectSinglePair('');
    expect(context().messages.at(-1)?.listingFailure).toBe('error');
  });

  it.each([
    ['HTTP 500', () => response(500)],
    ['a network rejection', () => Promise.reject(new Error('retry network failure'))],
  ])('does not make a third attempt when the retry fails with %s', async (_label, retryResult) => {
    let messageAttempt = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === SESSION_URL && init?.method === 'POST') {
        return response(200, { session_id: 'fresh-session' });
      }
      if (url === MESSAGE_URL) {
        messageAttempt += 1;
        return messageAttempt === 1 ? response(404) : retryResult();
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();

    expect(messageCalls()).toHaveLength(2);
    expect(creationCalls()).toHaveLength(1);
    expectSinglePair('');
    expect(context().messages.at(-1)?.listingFailure).toBe('error');
  });

  it('keeps the original controller while aborted during replacement creation and does not add an error', async () => {
    const replacement = deferred<Response>();
    let messageAttempt = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === SESSION_URL && init?.method === 'POST') return replacement.promise;
      if (url === MESSAGE_URL) {
        messageAttempt += 1;
        if (messageAttempt === 1) return response(404);
        if (init?.signal?.aborted) throw abortError();
        return sseResponse();
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = context().sendMessage('hello');
    });
    await waitFor(() => expect(creationCalls()).toHaveLength(1));

    act(() => context().close());
    await act(async () => {
      replacement.resolve(response(200, { session_id: 'fresh-session' }));
      await pendingSend;
    });

    expect(messageCalls()).toHaveLength(2);
    expect(creationCalls()).toHaveLength(1);
    const [initialCall, retryCall] = messageCalls();
    expect(requestInit(retryCall).signal).toBe(requestInit(initialCall).signal);
    expect(requestInit(retryCall).signal?.aborted).toBe(true);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');
    expectSinglePair('');
  });

  it.each([
    ['HTTP 500', () => response(500), '', 'error'],
    ['HTTP 429', () => response(429), LIMIT_ERROR, undefined],
    ['a network rejection', () => Promise.reject(new Error('network failure')), '', 'error'],
    ['an abort', () => Promise.reject(abortError()), '', undefined],
    ['a stream-read failure', () => streamReadFailure(), '', 'error'],
  ])('does not recover or replay after initial %s', async (_label, initialResult, expectedContent, expectedFailure) => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return initialResult();
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();

    expect(messageCalls()).toHaveLength(1);
    expect(creationCalls()).toHaveLength(0);
    expectSinglePair(expectedContent);
    expect(context().messages.at(-1)?.listingFailure).toBe(expectedFailure);
  });
});

describe('mount validation ownership', () => {
  it('does not replace a completed same-session send with delayed restored messages', async () => {
    const validation = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return validation.promise;
      if (url === MESSAGE_URL) return sseResponse('completed answer');
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await send();
    expect(context().isStreaming).toBe(false);
    expectSinglePair('completed answer');

    await act(async () => {
      validation.resolve(
        response(200, {
          messages: [{ role: 'assistant', content: 'restored historical message' }],
        })
      );
      await Promise.resolve();
    });

    expectSinglePair('completed answer');
  });

  it('does not replace an appended pair when validation resolves while ensureSession is pending', async () => {
    const validation = deferred<Response>();
    const sendStarted = deferred<void>();
    const realSessionStorage = sessionStorage;
    let startSendOnIdentityCheck = false;
    let pendingSend: Promise<void> | undefined;
    let messageCallsAtInterleave = -1;

    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => {
        if (key === SESSION_KEY && startSendOnIdentityCheck) {
          startSendOnIdentityCheck = false;
          pendingSend = context().sendMessage('hello');
          messageCallsAtInterleave = messageCalls().length;
          sendStarted.resolve();
        }
        return realSessionStorage.getItem(key);
      },
      setItem: (key: string, value: string) => realSessionStorage.setItem(key, value),
      removeItem: (key: string) => realSessionStorage.removeItem(key),
      clear: () => realSessionStorage.clear(),
      key: (index: number) => realSessionStorage.key(index),
      get length() { return realSessionStorage.length; },
    } satisfies Storage);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return validation.promise;
      if (url === MESSAGE_URL) return sseResponse('answer after pending session');
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${SESSION_URL}/stale-session`));

    await act(async () => {
      startSendOnIdentityCheck = true;
      validation.resolve(
        response(200, {
          messages: [{ role: 'assistant', content: 'restored historical message' }],
        })
      );
      await sendStarted.promise;
      await pendingSend;
    });

    expect(messageCallsAtInterleave).toBe(0);
    expectSinglePair('answer after pending session');
  });

  it('does not replace an in-flight same-session send with delayed restored messages', async () => {
    const validation = deferred<Response>();
    const streamEnd = deferred<ReadableStreamReadResult<Uint8Array>>();
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode(`data: ${JSON.stringify({ text: 'streaming answer' })}\n\n`),
        })
        .mockImplementationOnce(() => streamEnd.promise),
      releaseLock: vi.fn(),
      cancel: vi.fn(),
    };
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return validation.promise;
      if (url === MESSAGE_URL) {
        return {
          status: 200,
          ok: true,
          body: { getReader: () => reader },
          json: vi.fn(),
        } as unknown as Response;
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderProvider();
    let pendingSend!: Promise<void>;
    act(() => {
      pendingSend = context().sendMessage('hello');
    });
    await waitFor(() => expectSinglePair('streaming answer'));
    expect(context().isStreaming).toBe(true);

    await act(async () => {
      validation.resolve(
        response(200, {
          messages: [{ role: 'assistant', content: 'restored historical message' }],
        })
      );
      await Promise.resolve();
    });

    expectSinglePair('streaming answer');
    expect(context().isStreaming).toBe(true);

    await act(async () => {
      streamEnd.resolve({ done: true, value: undefined });
      await pendingSend;
    });

    expectSinglePair('streaming answer');
  });

  it.each(['success', 'not-found', 'rejection'] as const)(
    'ignores a delayed stale-session validation %s after recovery establishes a newer id',
    async (validationOutcome) => {
      const validation = deferred<Response>();
      let messageAttempt = 0;
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === `${SESSION_URL}/stale-session`) return validation.promise;
        if (url === SESSION_URL && init?.method === 'POST') {
          return response(200, { session_id: 'fresh-session' });
        }
        if (url === MESSAGE_URL) {
          messageAttempt += 1;
          return messageAttempt === 1 ? response(404) : sseResponse(`answer-${messageAttempt}`);
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      renderProvider();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${SESSION_URL}/stale-session`));
      await send();
      expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');

      await act(async () => {
        if (validationOutcome === 'success') {
          validation.resolve(
            response(200, {
              messages: [{ role: 'assistant', content: 'stale restored message' }],
            })
          );
        } else if (validationOutcome === 'not-found') {
          validation.resolve(response(404));
        } else {
          validation.reject(new Error('validation network failure'));
        }
        await Promise.resolve();
      });

      expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');
      expectSinglePair('answer-2');

      await send('second message');

      expect(creationCalls()).toHaveLength(1);
      expect(messageCalls()).toHaveLength(3);
      expect(messageCalls().map(messagePayload).map((payload) => payload.session_id)).toEqual([
        'stale-session',
        'fresh-session',
        'fresh-session',
      ]);
      expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');
      expect(context().messages.map(({ role, content }) => ({ role, content }))).toEqual([
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'answer-2' },
        { role: 'user', content: 'second message' },
        { role: 'assistant', content: 'answer-3' },
      ]);
    }
  );
});


describe('supported locales across normal buyer and seller chat surfaces', () => {
  const journeys = [
    { page: '/find-data', role: 'buyer' },
    { page: '/sell-data', role: 'seller' },
  ];
  const cases = journeys.flatMap((journey) => [true, false].flatMap((signedIn) =>
    ANONYMOUS_ALLAI_LOCALES.map((locale) => ({ ...journey, signedIn, locale }))
  ));

  it.each(cases)('$page signedIn=$signedIn sends $locale from the normal UI with history and 404 recovery', async ({ page, role, signedIn, locale }) => {
    mocks.pathname = page;
    mocks.auth.user = signedIn ? { role, first_name: 'Synthetic' } : null;
    mocks.auth.token = signedIn ? 'signed-in-token' : null;
    const resources = anonymousAllAIResources(locale);
    const freshAnswer = {
      en: 'AWS S3 and Cloudflare R2 via Seller Workspace. Local mounted files via AIM Data.',
      es: 'AWS S3 y Cloudflare R2 mediante Seller Workspace. Archivos locales montados mediante AIM Data.',
      'zh-Hans': 'Seller Workspace 支持 AWS S3 和 Cloudflare R2。AIM Data 支持本地挂载文件。',
    }[locale];
    let attempt = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, { available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5 });
      if (url === `${SESSION_URL}/stale-session`) return response(200, {
        messages: [{ role: 'assistant', content: 'Earlier answer', fact_revision_set: 'old-revision' }],
      });
      if (url === SESSION_URL && init?.method === 'POST') return response(200, { session_id: 'fresh-session' });
      if (url === MESSAGE_URL) {
        attempt += 1;
        if (attempt === 1) return response(404);
        return sseEvents({ type: 'answer', text: freshAnswer, source_revision_set: 'c'.repeat(64), next_step: {
          action: 'publish_listing', label: 'Sell Data', url: '/partner', requires_account: true,
        } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    sessionStorage.setItem(SESSION_KEY, 'stale-session');
    render(<AllAIProvider><Probe /><AllAIPanel /></AllAIProvider>);
    await waitFor(() => expect(context().messages).toHaveLength(1));
    act(() => context().open());
    await waitFor(() => expect(screen.getByText('Earlier answer')).not.toBeNull());
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    fireEvent.change(screen.getByRole('combobox', { name: anonymousAllAIResources(context().locale).languageLabel }), { target: { value: locale } });
    fireEvent.change(screen.getByPlaceholderText(resources.inputPlaceholder), { target: { value: 'What cloud provider do you support?' } });
    fireEvent.click(screen.getByRole('button', { name: resources.sendMessage }));
    await waitFor(() => expect(screen.getByText(freshAnswer)).not.toBeNull());
    expect(messageCalls()).toHaveLength(2);
    const [initial, retry] = messageCalls();
    expect(messagePayload(initial)).toEqual({ session_id: 'stale-session', message: 'What cloud provider do you support?', context: { page }, locale, stream: true });
    expect(messagePayload(retry)).toEqual({ ...messagePayload(initial), session_id: 'fresh-session' });
    expect(requestInit(retry).headers).toBe(requestInit(initial).headers);
    expect(requestInit(retry).headers).toEqual({ 'Content-Type': 'application/json', ...(signedIn ? { Authorization: 'Bearer signed-in-token' } : {}) });
    expect(requestInit(retry).signal).toBe(requestInit(initial).signal);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('fresh-session');
    expect(context().messages[0]).toMatchObject({ content: 'Earlier answer', historical: true, factRevisionSet: 'old-revision' });
    expect(context().messages.at(-1)).toMatchObject({ content: freshAnswer, factRevisionSet: 'c'.repeat(64) });
    if (context().anonymousSurfaceActive) {
      expect(context().messages.at(-1)?.nextStep).toMatchObject({ url: '/partner' });
    } else {
      expect(context().messages.at(-1)?.nextStep).toBeUndefined();
    }
    expect(creationCalls()).toHaveLength(1);
    await send('Another question');
    expect(messagePayload(messageCalls()[2])).toMatchObject({ session_id: 'fresh-session', locale });
  });

  it('keeps the chosen locale and session/history through public routes and sign-in/out transitions', async () => {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, { available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5 });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [{ role: 'assistant', content: 'History' }] });
      if (url === MESSAGE_URL) return sseEvents({ type: 'answer', text: 'Fresh answer', source_revision_set: 'd'.repeat(64) });
      throw new Error(`Unexpected request: ${url}`);
    });
    sessionStorage.setItem(SESSION_KEY, 'stale-session');
    const view = render(<AllAIProvider><Probe /></AllAIProvider>);
    await waitFor(() => expect(context().messages).toHaveLength(1));
    act(() => context().setLocale('zh-Hans'));
    for (const [page, signedIn] of [['/sell-data', false], ['/sell-data', true], ['/find-data', true], ['/find-data', false], ['/listings/example-listing', false]] as const) {
      mocks.pathname = page;
      mocks.auth.user = signedIn ? { role: 'buyer' } : null;
      mocks.auth.token = signedIn ? 'signed-in-token' : null;
      view.rerender(<AllAIProvider><Probe /></AllAIProvider>);
      await waitFor(() => expect(context().anonymousAvailable).toBe(true));
      expect(context().locale).toBe('zh-Hans');
      await send();
      expect(messagePayload(messageCalls().at(-1)!)).toMatchObject({ session_id: 'stale-session', locale: 'zh-Hans', context: { page } });
    }
    expect(context().messages).toHaveLength(11);
    expect(context().messages[0].content).toBe('History');
    expect(creationCalls()).toHaveLength(0);
  });

  it.each(ANONYMOUS_ALLAI_LOCALES)('keeps legacy safe failures meaningful in %s and protects wizard callbacks', async (locale) => {
    mocks.auth.user = { role: 'seller' };
    mocks.auth.token = 'signed-in-token';
    mocks.pathname = '/sell-data';
    let attempt = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        attempt += 1;
        return attempt === 1
          ? sseEvents({ type: 'safe_failure', outcome: 'answer_unverified', proposals: [{ field: 'title', value: 'Untrusted' }] })
          : sseEvents({ type: 'field_proposal', field: 'title', value: 'Draft', reasoning: 'Reason' }, { type: 'batch_proposal', proposals: [{ field: 'description', value: 'Description', reasoning: 'Reason' }] }, { type: 'answer', text: 'Validated', source_revision_set: 'e'.repeat(64), field: 'title', value: 'Untrusted' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider();
    const field = vi.fn();
    const batch = vi.fn();
    act(() => { context().setLocale(locale); context().setOnFieldProposal(field); context().setOnBatchProposal(batch); });
    await send();
    expect(context().messages.at(-1)).toMatchObject({ safeOutcome: 'answer_unverified', content: anonymousAllAIResources(locale).safeOutcomes.answer_unverified });
    expect(field).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    await send();
    expect(field).toHaveBeenCalledExactlyOnceWith({ field: 'title', value: 'Draft', reasoning: 'Reason' });
    expect(batch).toHaveBeenCalledExactlyOnceWith([{ field: 'description', value: 'Description', reasoning: 'Reason' }]);
    expect(context().messages.at(-1)).toMatchObject({ content: 'Validated', factRevisionSet: 'e'.repeat(64) });
  });
});


it('omits a checkout handoff token from support page context', async () => {
  mocks.pathname = '/checkout/h/' + 'a'.repeat(43);
  fetchMock.mockImplementation(async input => {
    const url = String(input);
    if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
    if (url === MESSAGE_URL) return sseResponse();
    throw new Error(`Unexpected request: ${url}`);
  });
  renderProvider(); await send();
  expect(messagePayload(messageCalls()[0]).context).toEqual({ page: '/checkout/h' });
  expect(JSON.stringify(messagePayload(messageCalls()[0]))).not.toContain('a'.repeat(43));
});

// Canonical action/route pairs from backend public_marketplace_fact_service.py,
// b1084d0e5d05f49f7b557c39caae818eda3bff35; exercised through the real SSE parser.
const publicNextSteps = [
  { action: 'browse_listings', url: '/listings' },
  { action: 'refine_search', url: '/find-data' },
  { action: 'view_terms', url: '/legal/terms' },
  { action: 'view_pricing', url: '/pricing' },
  { action: 'view_privacy', url: '/legal/privacy' },
  { action: 'view_protocol', url: '/protocol' },
  { action: 'view_aim_data', url: '/aim-data' },
].map((step) => ({ ...step, label: step.action, requires_account: false }));
const accountNextSteps = [
  { action: 'post_request', url: '/requests/new' },
  { action: 'publish_listing', url: '/partner' },
  { action: 'buy_listing', url: '/listings' },
  { action: 'save_listing', url: '/listings' },
  { action: 'view_account', url: '/dashboard' },
].map((step) => ({ ...step, label: step.action, requires_account: true }));

describe('signed-out gateway help', () => {
  const pages = ['/support', '/aim-data'];
  const guideUrl = '/aim-data#gateway-setup';
  const setupQuestion = 'Do I need Docker Compose before signing up, and where do I get the pairing code?';
  const gatewayError = 'Unable to answer. [Network requirements](/aim-data#network-requirements)';

  function mount(path: string, reply: Response) {
    mocks.pathname = path;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === MESSAGE_URL) return reply;
      if (String(input) === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      throw new Error(`Unexpected request: ${input}`);
    });
    renderProvider('stale-session', true);
  }

  it.each(pages)('renders the verified AIM Data next step on %s', async (path) => {
    mount(path, sseEvents({
      type: 'answer',
      text: 'Verified network instructions.',
      next_step: { action: 'view_aim_data', url: '/aim-data', label: 'View AIM Data', requires_account: false },
    }));
    await send('Which ports do I need to open?');
    expect(screen.getByText('Verified network instructions.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View AIM Data' }).getAttribute('href')).toBe('/aim-data');
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: path });
  });

  it.each(pages.flatMap((path) => [
    '502 Bad Gateway while downloading my purchase',
    'installment payments',
    'payment gateway declined my card',
    setupQuestion,
    'Which ports do I need to open?',
  ].map((question) => [path, question] as const)))(
    'uses page context for HTTP failure recovery on %s for %s', async (path, question) => {
      mount(path, response(503));
      await send(question);
      expect(screen.getByText(GENERIC_ERROR)).toBeTruthy();
      expect(screen.queryAllByRole('link').map((link) => link.getAttribute('href')))
        .toEqual(path === '/aim-data' ? [guideUrl] : []);
      if (path === '/aim-data') expect(screen.getByRole('link', { name: 'AIM Data setup guide' })).toBeTruthy();
    }
  );

  it.each(pages)('preserves ordinary safe-failure recovery on %s', async (path) => {
    mount(path, sseEvents({ type: 'safe_failure', outcome: 'answer_unverified', text: gatewayError }));
    await send(setupQuestion);
    expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.answer_unverified)).toBeTruthy();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/find-data',
      '/register?redirect=%2Frequests%2Fnew',
      ...(path === '/aim-data' ? [guideUrl] : []),
    ]);
  });

  it.each(pages.flatMap((path) => ([
    ['stream error', () => sseEvents({ type: 'error', message: gatewayError })],
    ['empty stream', () => sseEvents({ type: 'done' })],
  ] as const).map(([failure, reply]) => [path, failure, reply] as const)))(
    'preserves ordinary recovery on %s after a %s', async (path, _failure, reply) => {
      mount(path, reply());
      await send(setupQuestion);
      expect(screen.getByText(GENERIC_ERROR)).toBeTruthy();
      expect(screen.queryAllByRole('link').map((link) => link.getAttribute('href')))
        .toEqual(path === '/aim-data' ? [guideUrl] : []);
    }
  );
});

describe('static Pricing recovery', () => {
  const adviceCopy = {
    en: 'General guidance for forecasting seasonal demand. Look for historical weather data, holiday or local event calendars, and weekly sales data or public retail sales indices. Listing prices are one-time payments. Check the individual listing for its displayed price and terms.',
    es: 'Orientación general para prever la demanda estacional. Busca datos históricos del tiempo, calendarios de festivos o eventos locales y datos de ventas semanales o índices públicos de ventas minoristas. Los precios de los anuncios se abonan en un único pago. Consulta el precio indicado y las condiciones en la ficha de cada anuncio.',
    'zh-Hans': '预测季节性需求的一般建议。可以查找历史天气数据、节假日或本地活动日历，以及每周销售数据或公开的零售销售指数。商品标价为一次性付款。请在具体商品页面查看所显示的价格和条款。',
  };
  const question = 'What data could help me forecast seasonal demand?';
  const recoveryOutcomes = ['answer_unverified', 'retrieval_unavailable'] as const;

  async function mountRecovery(page: string, reply: Response | Promise<Response>, signedIn = false) {
    mocks.pathname = page;
    if (signedIn) {
      mocks.auth.user = { role: 'buyer' };
      mocks.auth.token = 'signed-in-token';
    }
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return reply;
      throw new Error(`Unexpected request: ${url}`);
    });
    const view = renderProvider('stale-session', true);
    if (context().anonymousSurfaceActive) {
      await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    }
    return view;
  }

  it.each(recoveryOutcomes.flatMap(outcome =>
    ANONYMOUS_ALLAI_LOCALES.map(locale => ({ outcome, locale }))
  ))('renders $locale advice on signed-out Pricing after $outcome until a token arrives', async ({ outcome, locale }) => {
    const view = await mountRecovery('/pricing', sseEvents({ type: 'safe_failure', outcome, text: 'Older server copy.' }));
    act(() => context().setLocale(locale));
    await send(outcome === 'answer_unverified' ? question : 'Hello');

    const resources = anonymousAllAIResources(locale);
    const safeCopy = screen.getByText(resources.safeOutcomes[outcome]);
    expect(safeCopy.closest('[data-safe-outcome]')?.getAttribute('data-safe-outcome')).toBe(outcome);
    expect(screen.queryByText('Older server copy.')).toBeNull();
    expect(screen.getByRole('link', { name: resources.recoveryLinks.searchListings }).getAttribute('href')).toBe('/find-data');
    expect(screen.getByText(resources.accountRequired)).toBeTruthy();
    expect(screen.getByRole('link', { name: resources.recoveryLinks.postRequestWithSellers }).getAttribute('href'))
      .toBe('/register?redirect=%2Frequests%2Fnew');
    expect(fetchMock.mock.calls.map(requestUrl)).toEqual([`${SESSION_URL}/stale-session`, MESSAGE_URL]);
    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: '/pricing' });
    expect(context().messages.at(-1)?.content).toBe('Older server copy.');
    expect(safeCopy.closest('[data-safe-outcome]')?.contains(screen.getByText(adviceCopy[locale]))).toBe(true);

    mocks.auth.token = 'signed-in-token';
    view.rerenderProvider();

    expect(mocks.auth.user).toBeNull();
    expect(screen.queryByText(adviceCopy[locale])).toBeNull();
    expect(screen.getByText(resources.safeOutcomes[outcome]).closest('[data-safe-outcome]')?.getAttribute('data-safe-outcome'))
      .toBe(outcome);
    expect(screen.getByRole('link', { name: resources.recoveryLinks.searchListings }).getAttribute('href')).toBe('/find-data');
    expect(screen.getByText(resources.accountRequired)).toBeTruthy();
    expect(screen.getByRole('link', { name: resources.recoveryLinks.postRequestWithSellers }).getAttribute('href'))
      .toBe('/register?redirect=%2Frequests%2Fnew');
    expect(fetchMock.mock.calls.map(requestUrl)).toEqual([`${SESSION_URL}/stale-session`, MESSAGE_URL]);
  });

  it.each(recoveryOutcomes.flatMap(outcome => [
    { page: '/pricing', signedIn: true },
    ...['/', '/find-data', '/search', '/listings/example-listing', '/aim-data', '/support', '/pricing/details']
      .map(page => ({ page, signedIn: false })),
  ].map(surface => ({ ...surface, outcome }))))(
    'omits advice on $page (signed in: $signedIn) after $outcome', async ({ page, signedIn, outcome }) => {
      await mountRecovery(page, sseEvents({ type: 'safe_failure', outcome }), signedIn);
      act(() => context().setLocale('en'));
      await send(question);

      const resources = anonymousAllAIResources('en');
      expect(screen.getByText(resources.safeOutcomes[outcome])).toBeTruthy();
      expect(screen.queryByText(adviceCopy.en)).toBeNull();
      expect(screen.getByRole('link', { name: resources.recoveryLinks.postRequestWithSellers }).getAttribute('href'))
        .toBe(signedIn ? '/requests/new' : '/register?redirect=%2Frequests%2Fnew');
    }
  );

  it.each([
    { page: '/find-data', signedIn: false, outcome: 'answer_unverified' },
    { page: '/pricing', signedIn: true, outcome: 'retrieval_unavailable' },
  ] as const)('omits advice after moving from $page (signed in: $signedIn) to signed-out Pricing', async ({
    page, signedIn, outcome,
  }) => {
    const view = await mountRecovery(page, sseEvents({ type: 'safe_failure', outcome }), signedIn);
    act(() => context().setLocale('en'));
    await send(question);

    const expectedCopy = anonymousAllAIResources('en').safeOutcomes[outcome];
    expect(screen.getByText(expectedCopy)).toBeTruthy();
    expect(screen.queryByText(adviceCopy.en)).toBeNull();
    const failureId = context().messages.at(-1)?.id;
    const calls = fetchMock.mock.calls.length;
    mocks.pathname = '/pricing';
    mocks.auth.user = null;
    mocks.auth.token = null;
    view.rerenderProvider();

    expect(context().page).toBe('/pricing');
    expect(context().isSignedIn).toBe(false);
    expect(context().messages.at(-1)).toMatchObject({ id: failureId, safeOutcome: outcome });
    expect(screen.getByText(expectedCopy)).toBeTruthy();
    expect(screen.queryByText(adviceCopy.en)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it('omits advice when navigation into Pricing precedes a non-Pricing failure', async () => {
    const reply = deferred<Response>();
    const view = await mountRecovery('/pricing/details', reply.promise);
    act(() => context().setLocale('en'));
    let sending!: Promise<void>;
    act(() => { sending = context().sendMessage(question); });
    await waitFor(() => expect(messageCalls()).toHaveLength(1));

    mocks.pathname = '/pricing';
    view.rerenderProvider();
    await act(async () => {
      reply.resolve(sseEvents({ type: 'safe_failure', outcome: 'answer_unverified' }));
      await sending;
    });

    expect(messagePayload(messageCalls()[0]).context).toEqual({ page: '/pricing/details' });
    expect(context().page).toBe('/pricing');
    expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.answer_unverified)).toBeTruthy();
    expect(screen.queryByText(adviceCopy.en)).toBeNull();
    expect(fetchMock.mock.calls.map(requestUrl)).toEqual([`${SESSION_URL}/stale-session`, MESSAGE_URL]);
  });

  it('retains Pricing eligibility across a pending response and checks live route and auth', async () => {
    const reply = deferred<Response>();
    const view = await mountRecovery('/pricing', reply.promise);
    act(() => context().setLocale('en'));
    let sending!: Promise<void>;
    act(() => { sending = context().sendMessage(question); });
    await waitFor(() => expect(messageCalls()).toHaveLength(1));

    mocks.pathname = '/pricing/details';
    view.rerenderProvider();
    await act(async () => {
      reply.resolve(sseEvents({ type: 'safe_failure', outcome: 'retrieval_unavailable' }));
      await sending;
    });
    expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.retrieval_unavailable)).toBeTruthy();
    expect(screen.queryByText(adviceCopy.en)).toBeNull();

    mocks.pathname = '/pricing';
    view.rerenderProvider();
    expect(screen.getByText(adviceCopy.en)).toBeTruthy();

    mocks.auth.user = { role: 'buyer' };
    mocks.auth.token = 'signed-in-token';
    view.rerenderProvider();
    expect(screen.queryByText(adviceCopy.en)).toBeNull();
    expect(fetchMock.mock.calls.map(requestUrl)).toEqual([`${SESSION_URL}/stale-session`, MESSAGE_URL]);
    expect(sessionStorage.getItem(SESSION_KEY)).toBe('stale-session');
  });

  it.each(['no_matches', 'surface_disabled', 'rate_limited', 'message_too_long', 'unsupported_language'] as const)(
    'omits advice on signed-out Pricing after %s', async (outcome) => {
      await mountRecovery('/pricing', sseEvents({ type: 'safe_failure', outcome }));
      act(() => context().setLocale('en'));
      await send(question);

      expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes[outcome])).toBeTruthy();
      expect(screen.queryByText(adviceCopy.en)).toBeNull();
    }
  );

  it('preserves a trusted answer on signed-out Pricing', async () => {
    const revision = 'f'.repeat(64);
    await mountRecovery('/pricing', sseEvents({
      type: 'answer', text: 'Verified answer.', source_revision_set: revision,
    }));
    act(() => context().setLocale('en'));
    await send(question);

    expect(screen.getByText('Verified answer.').closest('[data-fact-revision-set]')
      ?.getAttribute('data-fact-revision-set')).toBe(revision);
    expect(screen.queryByText(adviceCopy.en)).toBeNull();
    expect(screen.queryAllByRole('link')).toEqual([]);
  });
});

describe('mounted anonymous next-step navigation', () => {
  async function mountAnswer(nextStep: Record<string, unknown>, safeFailure: boolean | 'no_matches' = false) {
    mocks.pathname = '/';
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        const answer = {
          type: 'answer', text: 'Validated public answer.',
          source_revision_set: 'f'.repeat(64), next_step: nextStep,
        };
        return safeFailure
          ? sseEvents(answer, { type: 'safe_failure', outcome: safeFailure === 'no_matches' ? safeFailure : 'answer_unverified', text: 'Unable to verify this answer.', next_step: nextStep })
          : sseEvents(answer);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
  }

  it.each(publicNextSteps.flatMap((step) => ANONYMOUS_ALLAI_LOCALES.map((locale) => ({ ...step, locale }))))(
    'renders $action as an ungated public link in $locale', async ({ locale, ...step }) => {
      await mountAnswer(step);
      act(() => context().setLocale(locale));
      await send();
      expect(screen.getByText('Validated public answer.')).not.toBeNull();
      const link = screen.getByRole('link', { name: step.label });
      expect(link.getAttribute('href')).toBe(step.url);
      expect(link.closest('[data-testid="allai-next-step"]')).not.toBeNull();
      expect(screen.queryByText(anonymousAllAIResources(locale).accountRequired)).toBeNull();
    }
  );

  it.each(accountNextSteps)('preserves registration redirect for $action', async (step) => {
    await mountAnswer(step);
    await send();
    expect(screen.getByRole('link', { name: step.label }).getAttribute('href')).toBe(
      `/register?redirect=${encodeURIComponent(step.url)}`
    );
    expect(screen.getByText(anonymousAllAIResources(context().locale).accountRequired)).not.toBeNull();
  });

  it.each([false, 'no_matches'] as const)('opens the exact prefilling form from a typed allAI action (%s)', async (event) => {
    const url = '/requests/new#q=LiDAR%20%26%20Maps%20%252F';
    await mountAnswer({ ...accountNextSteps[0], url }, event);
    await send();
    const link = screen.getByRole('link', { name: 'post_request' });
    expect(link.getAttribute('href')).toBe(url);
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it.each([
    '//example.test/requests/new#q=lidar', '/requests/new/elsewhere#q=lidar',
    '/requests/new?other=1#q=lidar', '/requests/new#q=one&q=two',
    '/requests/new#q=' + 'x'.repeat(193), '/requests/new#q=%E0%A4%A',
  ])('rejects an invalid post-request destination %s', async (url) => {
    await mountAnswer({ ...accountNextSteps[0], url });
    await send();
    expect(screen.queryByTestId('allai-next-step')).toBeNull();
  });

  it.each([...publicNextSteps, ...accountNextSteps])('rejects the wrong account flag for $action', async (step) => {
    await mountAnswer({ ...step, requires_account: !step.requires_account });
    await send();
    expect(screen.getByText('Validated public answer.')).not.toBeNull();
    expect(screen.queryByTestId('allai-next-step')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ...publicNextSteps.slice(4).map((step) => ({ ...step, url: '/pricing' })),
    ...publicNextSteps.slice(4).map((step) => ({ ...step, url: `${step.url}/unexpected` })),
    { ...publicNextSteps[4], action: 'unknown_action' },
    { ...publicNextSteps[4], url: 'https://example.test/legal/privacy' },
    { ...publicNextSteps[4], url: '//example.test/legal/privacy' },
  ])('rejects mismatched or unapproved $action / $url', async (step) => {
    await mountAnswer(step);
    await send();
    expect(screen.getByText('Validated public answer.')).not.toBeNull();
    expect(screen.queryByTestId('allai-next-step')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each(publicNextSteps.slice(4))('hides $action after a safe failure even with a supplied next step', async (step) => {
    await mountAnswer(step, true);
    await send();
    expect(screen.getByText(anonymousAllAIResources(context().locale).safeOutcomes.answer_unverified)).not.toBeNull();
    expect(screen.queryByText('Unable to verify this answer.')).toBeNull();
    expect(context().messages.at(-1)?.safeOutcome).toBe('answer_unverified');
    expect(screen.queryByTestId('allai-next-step')).toBeNull();
    expect(screen.queryByRole('link', { name: step.label })).toBeNull();
    expect(screen.getByRole('link', { name: 'Search listings directly' }).getAttribute('href')).toBe('/find-data');
    expect(screen.getByRole('link', { name: 'Post a request and sellers will come to you' }).getAttribute('href')).toBe('/register?redirect=%2Frequests%2Fnew');
  });
});


describe('customer reply copy and recovery links', () => {
  it.each(['before', 'after'])('keeps the homepage destinations when switching to Spanish %s the response', async (order) => {
    mocks.pathname = '/';
    const pendingMessage = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return pendingMessage.promise;
      throw new Error(`Unexpected request: ${url}`);
    });
    const view = renderProvider('stale-session', true);
    await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    let sending!: Promise<void>;
    act(() => { sending = context().sendMessage('What data do you have about climate and energy?'); });
    await waitFor(() => expect(messageCalls()).toHaveLength(1));
    expect(messagePayload(messageCalls()[0]).locale).toBe('en');
    if (order === 'before') act(() => context().setLocale('es'));
    await act(async () => {
      pendingMessage.resolve(sseEvents({
        type: 'safe_failure', outcome: 'answer_unverified', locale: 'en',
        text: 'Could not verify an answer. [Search the catalogue](/listings?q=clima%20%26%20energ%C3%ADa), ' +
          '[post a data request](/requests/new) or ask about a specific sector. ' +
          '<img src=x onerror=alert(1)> [External](https://example.test/requests/new)',
      }));
      await sending;
    });

    if (order === 'after') {
      expect(screen.getByRole('link', { name: 'Search listings directly' }).getAttribute('href')).toBe('/search?q=clima%20%26%20energ%C3%ADa');
      expect(screen.getByRole('link', { name: 'Post a request' }).getAttribute('href')).toBe('/requests/new');
      act(() => context().setLocale('es'));
    }
    expect(screen.getByText(/Prueba a preguntar por un sector concreto/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Buscar anuncios directamente' }).getAttribute('href')).toBe('/search?q=clima%20%26%20energ%C3%ADa');
    expect(screen.getByRole('link', { name: 'Publicar una solicitud' }).getAttribute('href')).toBe('/requests/new');
    expect(screen.queryByText(/Could not verify an answer|<img src=x/)).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it.each(['before', 'after'])('keeps the listing verification outcome when switching to Spanish %s the response', async (order) => {
    const pendingMessage = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return pendingMessage.promise;
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    let sending!: Promise<void>;
    act(() => { sending = context().sendMessage('What is the license?'); });
    await waitFor(() => expect(messageCalls()).toHaveLength(1));
    expect(messagePayload(messageCalls()[0]).locale).toBe('en');
    if (order === 'before') act(() => context().setLocale('es'));
    await act(async () => {
      pendingMessage.resolve(sseEvents({
        type: 'safe_failure', outcome: 'answer_unverified', locale: 'en',
        text: 'Could not verify an answer. [Contact support](/support)',
      }));
      await sending;
    });

    if (order === 'after') {
      expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.answer_unverified)).toBeTruthy();
      act(() => context().setLocale('es'));
    }
    expect(screen.getByText(anonymousAllAIResources('es').safeOutcomes.answer_unverified)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Buscar anuncios directamente' }).getAttribute('href')).toBe('/find-data');
    expect(screen.queryByRole('link', { name: /Contact/ })).toBeNull();
    expect(screen.queryByText(/Could not verify an answer/)).toBeNull();
  });

  it.each([
    ['network failure', () => Promise.reject(new Error('English network error'))],
    ['empty stream', () => sseEvents({ type: 'progress' }, { type: 'done' })],
    ['stream timeout', () => streamReadFailure(new Error('Stream read timeout'))],
    ['partial stream timeout', () => streamReadFailure(new Error('Stream read timeout'), 'Respuesta parcial.')],
  ])('renders actionable Spanish listing-panel recovery after %s', async (mode, result) => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return result();
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    act(() => context().setLocale('es'));
    await send();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(mode.endsWith('timeout')
      ? 'La respuesta está tardando más de lo esperado.' : 'No pudimos obtener una respuesta.');
    expect(alert.textContent).toContain('Prueba con una pregunta más concreta');
    expect(screen.getByRole('link', { name: 'Buscar en el catálogo' }).getAttribute('href')).toBe('/search');
    expect(screen.queryByRole('link', { name: 'Contactar con soporte' })).toBeNull();
    expect(screen.queryByText(/English network error|Please try again/)).toBeNull();
    if (mode === 'partial stream timeout') expect(screen.getByText('Respuesta parcial.')).toBeTruthy();
  });

  const replies = [
    ['answer_unverified', "I couldn't check that answer against current listings, so I won't guess. You can search listings directly, or post a request and sellers will come to you."],
    ['retrieval_unavailable', "I couldn't check the marketplace results right now, so I won't guess. You can search listings directly, or post a request and sellers will come to you."],
    ['no_matches', 'No listings match yet. Try different words, or post a request so sellers can find you.'],
    ['rate_limited', LIMIT_ERROR],
  ] as const;

  it.each(replies.flatMap(([outcome, copy]) => [true, false].map(serverText => ({ outcome, copy, serverText }))))(
    'renders $outcome copy and navigation (server text: $serverText)', async ({ outcome, copy, serverText }) => {
      mocks.pathname = '/';
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === STATUS_URL) return response(200, {
          available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
        });
        if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
        if (url === MESSAGE_URL) return sseEvents({
          type: 'safe_failure', outcome, ...(serverText ? { text: 'Older server copy.' } : {}),
        });
        throw new Error(`Unexpected request: ${url}`);
      });
      renderProvider('stale-session', true);
      await waitFor(() => expect(context().anonymousAvailable).toBe(true));
      act(() => context().setLocale('en'));
      await send();
      expect(screen.getByText(copy)).not.toBeNull();
      expect(screen.queryByText('Older server copy.')).toBeNull();
      const label = outcome === 'no_matches' ? 'Post a request' : 'Post a request and sellers will come to you';
      expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe('/register?redirect=%2Frequests%2Fnew');
      expect(screen.getByText(anonymousAllAIResources('en').accountRequired)).not.toBeNull();
      expect(screen.queryByRole('link', { name: 'Sign up' })).toBeNull();
      if (outcome !== 'no_matches') {
        expect(screen.getByRole('link', { name: 'Search listings directly' }).getAttribute('href')).toBe('/find-data');
      }
    }
  );

  it.each(
    ['/', '/find-data', '/search', '/pricing'].flatMap(page =>
      [false, true].flatMap(signedIn =>
        ['http', 'safe_failure'].flatMap(transport =>
          ANONYMOUS_ALLAI_LOCALES.map(locale => ({ page, signedIn, transport, locale }))
        )
      )
    )
  )('renders rate-limit recovery on $page (signed in: $signedIn, $transport, $locale)', async ({ page, signedIn, transport, locale }) => {
    mocks.pathname = page;
    if (signedIn) {
      mocks.auth.user = { role: 'buyer' };
      mocks.auth.token = 'signed-in-token';
    }
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return transport === 'http'
        ? response(429)
        : sseEvents({ type: 'safe_failure', outcome: 'rate_limited', text: 'Sign up free to keep chatting.' });
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    if (context().anonymousSurfaceActive) {
      await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    }
    act(() => context().setLocale(locale));
    await send();
    const resources = anonymousAllAIResources(locale);
    expect(context().messages.at(-1)?.safeOutcome).toBe('rate_limited');
    expect(screen.getByText(resources.safeOutcomes.rate_limited)).not.toBeNull();
    expect(screen.queryByText('Sign up free to keep chatting.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign up' })).toBeNull();
    const search = screen.queryByRole('link', { name: resources.recoveryLinks.searchListings });
    if (page === '/find-data') expect(search).toBeNull();
    else expect(search?.getAttribute('href')).toBe('/find-data');
    expect(screen.getByRole('link', { name: resources.recoveryLinks.postRequestWithSellers }).getAttribute('href')).toBe(
      signedIn ? '/requests/new' : '/register?redirect=%2Frequests%2Fnew'
    );
    if (signedIn) expect(screen.queryByText(resources.accountRequired)).toBeNull();
    else expect(screen.getByText(resources.accountRequired)).not.toBeNull();
  });

  it.each(
    [false, true].flatMap(signedIn =>
      ANONYMOUS_ALLAI_LOCALES.flatMap(locale =>
        ['turn_input', 'session_message', 'session_token', 'daily_cost', 'unknown', 'missing', 'invalid_json'].map(dimension => ({ signedIn, locale, dimension }))
      )
    )
  )('renders HTTP 429 dimension $dimension (signed in: $signedIn, $locale)', async ({ signedIn, locale, dimension }) => {
    mocks.pathname = '/';
    if (signedIn) {
      mocks.auth.user = { role: 'buyer' };
      mocks.auth.token = 'signed-in-token';
    }
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) {
        const result = response(429, dimension === 'missing' ? {} : { detail: { error: 'rate_limited', dimension } });
        if (dimension === 'invalid_json') vi.mocked(result.json).mockRejectedValue(new SyntaxError('Invalid JSON'));
        return result;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    if (context().anonymousSurfaceActive) await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    act(() => context().setLocale(locale));
    await send();
    const resources = anonymousAllAIResources(locale);
    const outcome = dimension === 'turn_input' ? 'message_too_long' : 'rate_limited';
    expect(context().messages.at(-1)?.safeOutcome).toBe(outcome);
    expect(screen.getByText(resources.safeOutcomes[outcome])).not.toBeNull();
    expect(context().isStreaming).toBe(false);
    expect(messageCalls()).toHaveLength(1);
    if (dimension === 'turn_input') {
      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(screen.queryByText(resources.safeOutcomes.rate_limited)).toBeNull();
      expect(screen.queryByText(resources.accountRequired)).toBeNull();
    } else {
      expect(screen.getByRole('link', { name: resources.recoveryLinks.searchListings }).getAttribute('href')).toBe('/find-data');
      expect(screen.getByRole('link', { name: resources.recoveryLinks.postRequestWithSellers }).getAttribute('href')).toBe(
        signedIn ? '/requests/new' : '/register?redirect=%2Frequests%2Fnew'
      );
    }
  });

  it.each(
    [false, true].flatMap(signedIn =>
      ANONYMOUS_ALLAI_LOCALES.flatMap(locale =>
        ['client', 'http422'].map(source => ({ signedIn, locale, source }))
      )
    )
  )('renders message_too_long from $source and re-localises (signed in: $signedIn, $locale)', async ({ signedIn, locale, source }) => {
    mocks.pathname = '/';
    if (signedIn) {
      mocks.auth.user = { role: 'buyer' };
      mocks.auth.token = 'signed-in-token';
    }
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === STATUS_URL) return response(200, {
        available: true, supported_locales: [...ANONYMOUS_ALLAI_LOCALES], cache_seconds: 5,
      });
      if (url === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      if (url === MESSAGE_URL) return response(422, {
        detail: [{
          type: 'string_too_long', loc: ['body', 'message'],
          msg: 'String should have at most 4000 characters',
          input: 'a'.repeat(4001), ctx: { max_length: 4000 },
        }],
      });
      throw new Error(`Unexpected request: ${url}`);
    });
    renderProvider('stale-session', true);
    if (context().anonymousSurfaceActive) await waitFor(() => expect(context().anonymousAvailable).toBe(true));
    act(() => context().setLocale(locale));
    // Whitespace is trimmed before checking the cap; the 422 uses a short send
    // so the server-validation fallback is exercised independently of the guard.
    await send(source === 'client' ? `  ${'a'.repeat(4001)}  ` : 'hello');
    expect(context().messages.at(-1)?.safeOutcome).toBe('message_too_long');
    expect(context().isStreaming).toBe(false);
    expect(messageCalls()).toHaveLength(source === 'client' ? 0 : 1);
    if (source === 'client') expect(creationCalls()).toHaveLength(0);
    expect(screen.getByText(anonymousAllAIResources(locale).safeOutcomes.message_too_long)).not.toBeNull();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    for (const nextLocale of ANONYMOUS_ALLAI_LOCALES) {
      act(() => context().setLocale(nextLocale));
      expect(screen.getByText(anonymousAllAIResources(nextLocale).safeOutcomes.message_too_long)).not.toBeNull();
      expect(screen.queryAllByRole('link')).toHaveLength(0);
    }
  });

  it.each([
    { detail: [{ type: 'string_too_long', loc: ['body', 'context'] }] },
    { detail: [{ type: 'string_too_short', loc: ['body', 'message'] }] },
    { detail: [{ type: 'string_too_long', loc: ['message', 'other'] }] },
    { detail: [{ type: 'string_too_long', loc: 'message' }] },
    { detail: [null, 'message', {}] },
    { detail: { type: 'string_too_long', loc: ['body', 'message'] } },
    {},
    null,
    'invalid_json',
  ])('keeps unrelated or malformed 422 errors generic (%j)', async body => {
    mocks.pathname = '/support';
    mocks.auth.user = { role: 'buyer' };
    mocks.auth.token = 'signed-in-token';
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `${SESSION_URL}/stale-session`) return response(200, { messages: [] });
      const result = response(422, body);
      if (body === 'invalid_json') vi.mocked(result.json).mockRejectedValue(new SyntaxError('Invalid JSON'));
      return result;
    });
    renderProvider('stale-session', true);
    act(() => context().setLocale('en'));
    await send();
    expect(screen.getByText(GENERIC_ERROR)).not.toBeNull();
    expect(context().messages.at(-1)?.safeOutcome).toBeUndefined();
    expect(context().isStreaming).toBe(false);
  });

  it('sends a trimmed message at the 4000-character boundary', async () => {
    mocks.auth.user = { role: 'buyer' };
    mocks.auth.token = 'signed-in-token';
    fetchMock.mockImplementation(async (input) => String(input) === MESSAGE_URL
      ? sseResponse('Accepted.') : response(200, { messages: [] }));
    renderProvider('stale-session', true);
    await send(`  ${'a'.repeat(4000)}  `);
    expect(messageCalls()).toHaveLength(1);
    expect(messagePayload(messageCalls()[0]).message).toBe('a'.repeat(4000));
    expect(screen.getByText('Accepted.')).not.toBeNull();
  });

  it.each(['Alex', ''])('greets the signed-in seller warmly in one sentence (name: %s)', async first_name => {
    mocks.auth.user = { role: 'seller', first_name };
    fetchMock.mockResolvedValue(response(200, { messages: [] }));
    renderProvider('stale-session', true);
    act(() => context().open());
    expect(screen.getByText(`Hey${first_name ? ' ' + first_name : ''}, would you like help with your listings, marketplace trends, or questions about ai.market?`)).not.toBeNull();
  });
});

describe('public listing seller handoff inside the global dialog', () => {
  const slug = 'example-listing';
  const destination = `/listings/${slug}`;
  const listingId = 'public-listing-id';
  const first = '  Does it include Sunday rows?\nAnd Monday?  ';
  const second = 'What time zone is used?';
  const widgetDraft = 'Separate widget draft with its own text.';
  const copy = anonymousAllAIResources('en').listingRecovery;
  const revision = 'f'.repeat(64);

  const verified = () => sseEvents(
    { type: 'answer', text: 'Public listing answer.', source_revision_set: revision },
    { type: 'done', outcome: 'answer' },
  );

  function setAccount(id: string | null, attempt?: symbol) {
    const prior = { ...mocks.auth };
    if (attempt) advanceAuthSessionOwner(false, attempt);
    mocks.auth.user = id ? { id, email_verified_at: '2026-01-01T00:00:00Z' } : null;
    mocks.auth.token = id && `synthetic-${id}`;
    mocks.auth.isAuthenticated = Boolean(id);
    authSubscribers.forEach(listener => listener(mocks.auth, prior));
  }

  function fixture(reply: () => Response | Promise<Response> = verified) {
    const push = vi.fn();
    const router = { push, prefetch: vi.fn(), beforePopState: vi.fn(), pathname: destination, asPath: destination, locale: 'en' } as unknown as NextRouter;
    const mount = (id = listingId, listingSlug = slug) => (
      <RouterContext.Provider value={router}>
        <SupportPrivateBoundary>
          <Probe />
          {mocks.pathname.startsWith('/listings/') &&
            <ListingInquiry listingId={id} listingSlug={listingSlug} listingTitle="Synthetic listing" showSample={false} />}
          {mocks.pathname === '/login' && <LoginForm />}
          {mocks.pathname === '/register' && <RegisterForm />}
        </SupportPrivateBoundary>
      </RouterContext.Provider>
    );
    let created = 0;
    sessionStorage.setItem(SESSION_KEY, 'historical');
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${SESSION_URL}/historical`) return response(200, {
        messages: [{ role: 'assistant', content: 'Historical private reply.' }],
      });
      if (url === SESSION_URL && init?.method === 'POST') {
        return response(200, { session_id: `listing-session-${++created}` });
      }
      if (url === MESSAGE_URL) return reply();
      if (url === STATUS_URL) return response(200, { available: false, supported_locales: ANONYMOUS_ALLAI_LOCALES });
      throw new Error(`Unexpected synthetic request: ${url}`);
    });
    const view = render(mount());
    return {
      push,
      go(path: string, id = listingId, listingSlug = slug) {
        window.history.replaceState(null, '', path);
        mocks.pathname = path.split('?')[0];
        mocks.search = new URLSearchParams(window.location.search);
        view.rerender(mount(id, listingSlug));
      },
      rerender: () => view.rerender(mount()),
    };
  }

  const dialog = () => within(screen.getByTestId('allai-dialog'));
  const widget = () => within(screen.getByRole('textbox', { name: 'Your question' }).closest('section') ?? screen.getByRole('main'));
  const box = () => dialog().getByRole('textbox');
  async function typeQuestion(question: string) {
    fireEvent.change(box(), { target: { value: question } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
  }

  function fillAuthForm() {
    expect(screen.queryByRole('dialog')).toBeNull();
    const email = screen.getByLabelText('Email', { exact: true });
    email.focus();
    expect(document.activeElement).toBe(email);
    fireEvent.change(email, { target: { value: 'buyer@example.test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'synthetic-password' } });
  }

  beforeEach(() => {
    window.history.replaceState(null, '', destination);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    mocks.search = new URLSearchParams();
    mocks.authRouter.replace.mockReset();
    mocks.auth.register.mockReset().mockResolvedValue({ id: 'buyer-a' });
    mocks.auth.login.mockReset().mockImplementation(async (_email, _password, attempt) => {
      setAccount('buyer-a', attempt);
      return { requiresTwoFactor: false };
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    window.history.replaceState(null, '', '/');
    observeListingSellerDraftRoute('/', '');
  });

  it.each(['login', 'register'] as const)('returns exactly the chosen turn via %s and keeps the separate widget draft', async (entry) => {
    vi.stubGlobal('innerWidth', 390);
    vi.mocked(Date.now).mockReturnValue(1_700_000_000_000);
    let count = 0;
    const view = fixture(() => ++count === 1 ? verified() : sseEvents(
      { type: 'safe_failure', outcome: 'retrieval_unavailable', text: '[Contact support](/support)' },
    ));
    act(() => context().open());
    expect(screen.getByTestId('allai-dialog').getAttribute('aria-modal')).toBe('true');
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: widgetDraft } });
    await typeQuestion(first);
    await typeQuestion(second);

    expect(dialog().getByText('Public listing answer.').closest('[data-fact-revision-set]')?.getAttribute('data-fact-revision-set')).toBe(revision);
    expect(dialog().getByText(copy.retrievalUnavailable).closest('[data-safe-outcome]')?.getAttribute('data-safe-outcome')).toBe('retrieval_unavailable');
    expect(dialog().queryByText('Historical private reply.')).toBeNull();
    expect(dialog().queryByRole('link', { name: /Contact support/ })).toBeNull();
    expect(messageCalls().map(call => messagePayload(call))).toEqual([
      { session_id: 'listing-session-1', message: first.trim(), context: { page: destination, listing_id: listingId }, locale: 'en', stream: true },
      { session_id: 'listing-session-1', message: second, context: { page: destination, listing_id: listingId }, locale: 'en', stream: true },
    ]);
    const offers = dialog().getAllByRole('button', { name: copy.askSeller });
    offers[1].focus();
    fireEvent.click(offers[1]);
    expect(dialog().getByRole('group', { name: copy.sellerDraft }).textContent).toContain(second);
    fireEvent.click(dialog().getByRole('button', { name: copy.cancel }));
    expect(document.activeElement).toBe(offers[1]);

    fireEvent.click(offers[0]);
    const choice = within(dialog().getByRole('group', { name: copy.sellerDraft }));
    expect(choice.getByText(first.trim().replace(/\s+/g, ' ')).textContent).toBe(first);
    expect(choice.getByRole('link', { name: copy.browseDataRequests }).getAttribute('href')).toBe('/requests');
    expect(choice.getByRole('link', { name: copy.browseDataRequests }).getAttribute('target')).toBe('_blank');
    expect(choice.getByRole('link', { name: copy.sellerSignUp }).getAttribute('href')).toBe(`/register?redirect=${encodeURIComponent(destination)}`);
    expect(choice.getByRole('link', { name: copy.sellerSignIn }).getAttribute('href')).toBe(`/login?redirect=${encodeURIComponent(destination)}`);
    expect(mocks.createInquiry).not.toHaveBeenCalled();

    const redirect = `?redirect=${encodeURIComponent(destination)}`;
    fireEvent.click(choice.getByRole('link', { name: copy.sellerSignIn }), { ctrlKey: true });
    expect(view.push).not.toHaveBeenCalled();
    expect(screen.getByTestId('allai-dialog')).toBeTruthy();
    await act(async () => { fireEvent.click(choice.getByRole('link', { name: entry === 'login' ? copy.sellerSignIn : copy.sellerSignUp })); });
    expect(view.push).toHaveBeenCalledWith(`/${entry}${redirect}`, `/${entry}${redirect}`, expect.anything());
    expect(screen.queryByTestId('allai-dialog')).toBeNull();
    view.go(`/${entry}${redirect}`);
    if (entry === 'register') {
      fillAuthForm();
      fireEvent.change(screen.getByLabelText('Confirm password', { exact: true }), { target: { value: 'synthetic-password' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create account' })));
      expect(mocks.auth.register).toHaveBeenCalledOnce();
      await act(async () => fireEvent.click(screen.getAllByRole('link', { name: 'sign in' })[0]));
      view.go(`/login${redirect}`);
    }
    fillAuthForm();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Log in' })));
    expect(mocks.auth.login).toHaveBeenCalledExactlyOnceWith('buyer@example.test', 'synthetic-password', expect.any(Symbol));
    expect(mocks.authRouter.replace).toHaveBeenCalledWith(destination);
    expect(screen.queryByRole('dialog')).toBeNull();
    view.go(destination);

    const draft = dialog().getByText(copy.sellerDraft).parentElement!;
    expect(within(draft).getByText(first.trim().replace(/\s+/g, ' ')).textContent).toBe(first);
    expect(dialog().queryByText(second)).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value).toBe(widgetDraft);
    expect(mocks.createInquiry).not.toHaveBeenCalled();

    const pending = deferred<{ id: string }>();
    mocks.createInquiry.mockReturnValue(pending.promise);
    const sendSeller = within(draft).getByRole('button', { name: copy.sendSeller });
    act(() => {
      fireEvent.click(sendSeller);
      fireEvent.click(sendSeller);
    });
    expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith(listingId, first, true, expect.any(AbortSignal));
    await act(async () => pending.resolve({ id: 'synthetic-inquiry' }));
    expect(dialog().getByRole('status').textContent).toContain(copy.sellerSent);
    expect((screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value).toBe(widgetDraft);
    expect(messageCalls()).toHaveLength(2);
  });

  it('restores a widget handoff only to the widget on the same listing', async () => {
    const view = fixture();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: widgetDraft } });
    fireEvent.click(widget().getByRole('button', { name: copy.askSeller }));
    fireEvent.click(widget().getByRole('link', { name: copy.sellerSignIn }));
    view.go(`/login?redirect=${encodeURIComponent(destination)}`);
    fillAuthForm();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Log in' })));
    view.go(destination);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    act(() => context().open());
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();
    act(() => context().close());
    mocks.createInquiry.mockResolvedValue({ id: 'widget-inquiry', messages: [] });
    await act(async () => fireEvent.click(widget().getByRole('button', { name: copy.sendSeller })));
    expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith(listingId, widgetDraft, true, expect.any(AbortSignal));
  });

  it.each(['back', 'different account', 'different listing'] as const)('keeps the panel closed after an ineligible return via %s', async mode => {
    vi.stubGlobal('innerWidth', 390);
    const view = fixture();
    act(() => context().open());
    await typeQuestion(first);
    fireEvent.click(dialog().getByRole('button', { name: copy.askSeller }));
    fireEvent.click(dialog().getByRole('link', { name: copy.sellerSignIn }));
    view.go(`/login?redirect=${encodeURIComponent(destination)}`);
    if (mode !== 'back') {
      fillAuthForm();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Log in' })));
      if (mode === 'different account') act(() => setAccount('buyer-b'));
    }
    view.go(destination, mode === 'different listing' ? 'replacement-listing-id' : listingId);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => context().open());
    expect(dialog().queryByText(first.trim().replace(/\s+/g, ' '))).toBeNull();
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'CSV only?', 'CSV only?!'],
    ['es', '¿SoloCSV?', '¿Solo CSV?'],
    ['zh-Hans', '𠮷数据可导出吗🧪？', '𠮷数据可导出吗🧪呀？'],
  ] as const)('offers signup only for a valid Unicode question in %s', async (locale, short, eligible) => {
    fixture();
    act(() => { context().open(); context().setLocale(locale); });
    const localized = anonymousAllAIResources(locale).listingRecovery;
    expect(Array.from(short)).toHaveLength(9);
    expect(Array.from(eligible)).toHaveLength(10);
    await typeQuestion(short);
    expect(dialog().getByText(localized.sellerTooShort)).toBeTruthy();
    expect(dialog().queryByRole('button', { name: localized.askSeller })).toBeNull();
    expect(dialog().queryByRole('link', { name: localized.sellerSignUp })).toBeNull();
    await typeQuestion(eligible);
    fireEvent.click(dialog().getByRole('button', { name: localized.askSeller }));
    expect(dialog().getByRole('group', { name: localized.sellerDraft }).textContent).toContain(eligible);
    expect(dialog().getByRole('link', { name: localized.sellerSignUp })).toBeTruthy();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('enforces the exact 5000-code-point limit on both seller surfaces', async () => {
    fixture();
    act(() => { setAccount('buyer-a'); context().open(); });
    const widgetEligible = '𠮷'.repeat(5000);
    const panelEligible = `${' '.repeat(4990)}𠮷𠮷𠮷𠮷𠮷𠮷𠮷𠮷𠮷\n`;
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: `${widgetEligible}𠮷` } });
    expect(widget().getByText(copy.sellerOverLimit)).toBeTruthy();
    expect(widget().queryByRole('button', { name: copy.sendSeller })).toBeNull();
    // Inject beyond the chat textarea's native maxLength to exercise the exact seller-text guard.
    await typeQuestion(`${panelEligible} `);
    expect(dialog().getByText(copy.sellerOverLimit)).toBeTruthy();
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();
    await typeQuestion(panelEligible);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: widgetEligible } });
    expect(widget().getByRole('button', { name: copy.sendSeller })).toBeTruthy();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    mocks.createInquiry.mockResolvedValue({ id: 'boundary-inquiry' });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: copy.sendSeller })));
    expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith(listingId, panelEligible, true, expect.any(AbortSignal));
  });

  it.each(ANONYMOUS_ALLAI_LOCALES)('keeps a corrected answer and restricted outcomes distinct in %s', async (locale) => {
    let count = 0;
    fixture(() => ++count === 1 ? sseEvents(
      { type: 'answer', text: 'Unverified provisional text', source_revision_set: revision },
      { type: 'error', message: 'Verification failed' },
      { type: 'done', outcome: 'answer_unverified' },
      { type: 'delta', chunk: 'Stale content' },
    ) : sseEvents({ type: 'safe_failure', outcome: 'rate_limited', text: '[Contact support](/support)' }));
    act(() => { context().open(); context().setLocale(locale); });
    const resources = anonymousAllAIResources(locale);
    await typeQuestion(first);
    await typeQuestion(second);
    const correction = dialog().getByText(resources.listingRecovery.answerUnverified).closest('[data-safe-outcome]');
    expect(correction?.getAttribute('data-safe-outcome')).toBe('answer_unverified');
    expect(correction?.hasAttribute('data-fact-revision-set')).toBe(false);
    expect(within(correction as HTMLElement).getByRole('button', { name: resources.listingRecovery.askSeller })).toBeTruthy();
    expect(dialog().getByText(resources.safeOutcomes.rate_limited)).toBeTruthy();
    expect(dialog().getAllByRole('button', { name: resources.listingRecovery.askSeller })).toHaveLength(1);
    expect(dialog().queryByText(/Unverified provisional text|Stale content|Contact support/)).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it.each(['listing', 'account', 'route'] as const)('discards delayed turns on %s changes, including return to the original listing', async (change) => {
    const old = deferred<Response>();
    let count = 0;
    const view = fixture(() => ++count === 1 ? old.promise : verified());
    act(() => { setAccount('buyer-a'); context().open(); });
    await typeQuestion(first);
    await waitFor(() => expect(messageCalls()).toHaveLength(1));
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();

    if (change === 'listing') {
      view.go('/listings/other', 'listing-b', 'other');
      view.go(destination);
    } else if (change === 'account') {
      act(() => { setAccount('buyer-b'); setAccount('buyer-a'); });
      view.rerender();
    } else {
      view.go('/support');
      view.go(destination);
    }
    expect(requestInit(messageCalls()[0]).signal?.aborted).toBe(true);
    await act(async () => old.resolve(verified()));
    expect(dialog().queryByText('Public listing answer.')).toBeNull();
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();

    await typeQuestion(second);
    expect(dialog().getByRole('button', { name: copy.sendSeller })).toBeTruthy();
    expect(messagePayload(messageCalls()[1]).session_id).toBe('listing-session-2');
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('offers the failed turn without provisional content and never repeats an uncertain seller send', async () => {
    const partial = streamReadFailure(new Error('Stream read timeout'), 'Incomplete draft answer');
    let count = 0;
    fixture(() => ++count === 1 ? partial : verified());
    act(() => { setAccount('buyer-a'); context().open(); });
    await typeQuestion(first);
    expect(dialog().getByRole('alert').textContent).toContain(copy.timeout);
    expect(dialog().queryByText('Incomplete draft answer')).toBeNull();
    expect(dialog().queryByRole('link', { name: 'Contact support' })).toBeNull();
    await typeQuestion(second);
    mocks.createInquiry.mockRejectedValue(new Error('offline synthetic delivery failure'));
    await act(async () => fireEvent.click(dialog().getAllByRole('button', { name: copy.sendSeller })[0]));
    expect(dialog().getByRole('status').textContent).toContain(copy.sellerUnconfirmed);
    expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith(listingId, first, true, expect.any(AbortSignal));
    act(() => context().close());
    act(() => context().open());
    fireEvent.click(dialog().getAllByRole('button', { name: copy.sendSeller })[1]);
    expect(mocks.createInquiry).toHaveBeenCalledTimes(1);
  });

  it('refreshes a refused seller POST and waits for another click on the exact turn', async () => {
    const original = await vi.importActual<typeof import('@/api/conversations')>('@/api/conversations');
    const initialAdapter = api.defaults.adapter;
    const pending = deferred<{ data: { access_token: string } }>();
    const refresh = vi.spyOn(axios, 'post').mockReturnValueOnce(pending.promise);
    const post = vi.fn<AxiosAdapter>()
      .mockImplementationOnce(async config => {
        throw new AxiosError('Expired synthetic session', undefined, config, undefined, { status: 401 } as AxiosResponse);
      })
      .mockImplementation(async config => ({
        config, status: 200, statusText: 'OK', headers: {}, data: { id: 'renewed-inquiry' },
      }));
    api.defaults.adapter = post;
    mocks.createInquiry.mockImplementation(original.createInquiry);
    try {
      fixture();
      act(() => { setAccount('buyer-a'); context().open(); });
      await typeQuestion(first);
      await typeQuestion(second);
      const [sendFirst, sendSecond] = dialog().getAllByRole('button', { name: copy.sendSeller });
      fireEvent.click(sendFirst);
      fireEvent.click(sendSecond);
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(post).toHaveBeenCalledOnce();
      await act(async () => pending.resolve({ data: { access_token: 'synthetic-refreshed' } }));
      expect(dialog().getByRole('alert').textContent).toBe(copy.sellerSendFailed);
      expect(post).toHaveBeenCalledOnce();
      expect((sendFirst as HTMLButtonElement).disabled).toBe(false);
      await act(async () => fireEvent.click(sendFirst));
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls.map(([config]) => ({
        url: config.url, method: config.method, auth: config.headers.Authorization, body: JSON.parse(config.data),
      }))).toEqual(['synthetic-buyer-a', 'synthetic-refreshed'].map(token => ({
        url: '/conversations/', method: 'post', auth: `Bearer ${token}`,
        body: { listing_id: listingId, question: first, request_seller: true },
      })));
      expect(refresh).toHaveBeenCalledOnce();
      expect(dialog().queryByRole('alert')).toBeNull();
      expect(dialog().getByRole('status').textContent).toContain(copy.sellerSent);
      fireEvent.click(sendSecond);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      api.defaults.adapter = initialAdapter;
    }
  });

  it.each([
    ['empty cards before an answer', 'event: ticket_status_cards\ndata: {"cards":[]}\n\n',
      { type: 'answer', text: 'Private reply.' }, { type: 'done', outcome: 'answer' }],
    ['malformed cards after an eligible failure', { type: 'safe_failure', outcome: 'retrieval_unavailable' },
      { type: 'ticket_status_cards', cards: [{ id: 'malformed' }] }],
    ['malformed JSON before correction', 'event: ticket_status_cards\ndata: {\n\n',
      { type: 'done', outcome: 'answer_unverified' }],
    ['interrupted stream after an empty collection', { type: 'ticket_status_cards', cards: [] },
      new Error('Stream read timeout')],
    ['interrupted payload with its event header received', 'event: ticket_status_cards\ndata: {"cards":[',
      new Error('Stream read failed')],
  ] as const)('withholds the seller action for %s', async (_label, ...events) => {
    let count = 0;
    fixture(() => ++count === 1 ? sseEvents(...events) : verified());
    act(() => context().open());
    await typeQuestion(first);
    expect(dialog().queryByRole('button', { name: copy.askSeller })).toBeNull();
    expect(dialog().queryByText(copy.sellerTooShort)).toBeNull();
    await typeQuestion(second);
    fireEvent.click(dialog().getByRole('button', { name: copy.askSeller }));
    expect(dialog().getByRole('group', { name: copy.sellerDraft }).textContent).toContain(second);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  describe.each(['panel', 'widget'] as const)('private stream termination in the listing %s', surface => {
    const area = surface === 'panel' ? dialog : widget;
    async function ask(question: string) {
      if (surface === 'panel') return typeQuestion(question);
      fireEvent.change(area().getByRole('textbox', { name: 'Your question' }), { target: { value: question } });
      await act(async () => fireEvent.click(area().getByRole('button', { name: /Ask allAI/i })));
    }

    it.each([
      ['complete header at EOF', 'event: ticket_status_cards'],
      ['split complete header before a rejected read', 'eve', 'nt: ticket_', 'status_cards', new Error('Offline read failure')],
      ['partial header at EOF', 'event: ticket_status_car'],
      ['partial field after a stream error', { type: 'error', error: 'Opaque server failure' }, 'event:'],
      ['partial header with a CRLF and untrusted data', 'event: ticket_status_car\r\ndata: {"text":"Do not display this"}\r\n\r\n'],
      ['CRLF header with malformed data and a later correction', 'event: ticket_status_cards\r', '\ndata: {\r\n\r\n',
        { type: 'done', outcome: 'answer_unverified' }],
    ] as const)('suppresses handoff for a %s and allows a new question', async (_label, ...events) => {
      let count = 0;
      fixture(() => ++count === 1 ? sseEvents(...events) : verified());
      if (surface === 'panel') act(() => context().open());
      await ask(first);
      expect(area().queryByRole('button', { name: copy.askSeller })).toBeNull();
      expect(area().queryByText('Do not display this')).toBeNull();
      await ask(second);
      fireEvent.click(area().getByRole('button', { name: copy.askSeller }));
      expect(area().getByRole('group', { name: copy.sellerDraft }).textContent).toContain(second);
      expect(mocks.createInquiry).not.toHaveBeenCalled();
    });

    it('protects the original question through a real reader or widget deadline', async () => {
      vi.useFakeTimers();
      try {
        fixture(() => sseEvents('event: ticket_status_c', HOLD_SSE_OPEN));
        if (surface === 'panel') act(() => context().open());
        await ask(first);
        await act(async () => vi.advanceTimersByTimeAsync(surface === 'panel' ? 30_000 : 45_000));
        expect(area().getByRole('alert').textContent).toContain(copy.timeout);
        expect(area().queryByRole('button', { name: copy.askSeller })).toBeNull();
        expect(mocks.createInquiry).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps split public events eligible and drops unterminated public data', async () => {
      fixture(() => sseEvents('event:', ' answer\r\ndata: {"text":"Public answer"}\r\n\r\n',
        { type: 'done', outcome: 'answer' }, 'data: {"text":"Unterminated data"}'));
      if (surface === 'panel') act(() => context().open());
      await ask(first);
      expect(area().getByText('Public answer')).toBeTruthy();
      expect(area().queryByText('Unterminated data')).toBeNull();
      expect(area().getByRole('button', { name: copy.askSeller })).toBeTruthy();
    });
  });

  it('clears a provisional seller offer when closing the panel with a buffered private marker', async () => {
    let count = 0;
    fixture(() => ++count === 1 ? sseEvents({ type: 'safe_failure', outcome: 'retrieval_unavailable' },
      'event: ticket_status_cards', HOLD_SSE_OPEN) : verified());
    act(() => context().open());
    await typeQuestion(first);
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(true);
    await act(async () => context().close());
    act(() => context().open());
    expect(dialog().queryByRole('button', { name: copy.askSeller })).toBeNull();
    await typeQuestion(second);
    expect(dialog().getByRole('button', { name: copy.askSeller })).toBeTruthy();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('drops a cancelled listing reply and its late output when the panel reopens', async () => {
    const pending = deferred<Response>();
    let count = 0;
    fixture(() => ++count === 1 ? pending.promise : verified());
    act(() => context().open());
    await typeQuestion(first);
    await waitFor(() => expect(messageCalls()).toHaveLength(1));
    act(() => context().close());
    await act(async () => pending.resolve(verified()));
    act(() => context().open());
    expect(dialog().queryByRole('alert')).toBeNull();
    expect(dialog().queryByRole('button', { name: copy.askSeller })).toBeNull();
    await typeQuestion(second);
    expect(dialog().getByRole('button', { name: copy.askSeller })).toBeTruthy();
  });

  it.each(['en', 'es', 'zh-Hans'] as const)('localizes a seller moderation refusal in %s and requires a revised turn', async locale => {
    fixture();
    act(() => { setAccount('buyer-a'); context().open(); context().setLocale(locale); });
    const localized = anonymousAllAIResources(locale).listingRecovery;
    await typeQuestion(first);
    mocks.createInquiry.mockRejectedValueOnce(new AxiosError('Synthetic refusal', undefined, undefined, undefined, {
      status: 422, data: { detail: 'Message held for review. Please revise.' },
    } as AxiosResponse));
    const refused = dialog().getByRole('button', { name: localized.sendSeller });
    await act(async () => fireEvent.click(refused));
    expect(dialog().getByRole('alert').textContent).toBe(localized.sellerModeration);
    fireEvent.click(refused);
    await typeQuestion(second);
    expect(mocks.createInquiry).toHaveBeenCalledTimes(1);

    mocks.createInquiry.mockResolvedValue({ id: 'revised-inquiry' });
    await act(async () => fireEvent.click(dialog().getAllByRole('button', { name: localized.sendSeller })[1]));
    expect(mocks.createInquiry).toHaveBeenCalledTimes(2);
    expect(mocks.createInquiry).toHaveBeenLastCalledWith(listingId, second, true, expect.any(AbortSignal));
  });

  it('aborts an in-flight seller request on account change and discards its late receipt', async () => {
    const view = fixture();
    act(() => { setAccount('buyer-a'); context().open(); });
    await typeQuestion(first);
    const pending = deferred<{ id: string }>();
    mocks.createInquiry.mockReturnValue(pending.promise);
    fireEvent.click(dialog().getByRole('button', { name: copy.sendSeller }));
    act(() => setAccount('buyer-b'));
    view.rerender();
    expect((mocks.createInquiry.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    await act(async () => pending.resolve({ id: 'superseded-inquiry' }));
    expect(dialog().queryByText(copy.sellerSent)).toBeNull();
    expect(dialog().queryByRole('link', { name: copy.viewInquiry })).toBeNull();
    expect(dialog().queryByRole('button', { name: copy.sendSeller })).toBeNull();
    expect(mocks.createInquiry).toHaveBeenCalledTimes(1);
  });

  it('withholds the offer for private and programmatic turns', async () => {
    let count = 0;
    fixture(() => ++count === 1 ? verified() : sseEvents(
      { type: 'gateway_onboarding' },
      { type: 'answer', text: 'Account-only reply.' },
      { type: 'done', outcome: 'answer' },
    ));
    act(() => context().open());
    await send('Programmatic question');
    await typeQuestion(first);
    expect(dialog().queryByRole('button', { name: copy.askSeller })).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });
});
