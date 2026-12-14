// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DetailPage from '@/app/dashboard/inquiries/[id]/page';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { ConversationDetail, User } from '@/types';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));
vi.mock('@/api/auth', () => ({}));

const inquiry = '00000000-0000-4000-8000-000000000001';
const otherInquiry = '00000000-0000-4000-8000-000000000002';
const privatePath = (id: string) => `/inquiries/${id}/private-history`;
const when = '2026-12-01T10:00:00Z';
const question = '¿Cuántas filas? 数据 🚀\n<img src=x onerror=alert(1)>';
const answer = 'Seis · 六\n[synthetic](https://example.invalid)';
const response = (data: unknown, status = 200) => ({ status, data });
const oneTurn = (question: string) => ({ attachments: [{ turns: [{ question, outcome: 'failed', answer: null }] }] });
const unanswered = [
  ['interrupted', 'The question was interrupted.'],
  ['failed', 'allAI couldn’t answer this question.'],
  ['no_matches', 'No matches were found.'],
  ['retrieval_unavailable', 'Listing information was unavailable.'],
  ['answer_unverified', 'allAI couldn’t verify an answer.'],
  ['surface_disabled', 'allAI was unavailable.'],
  ['rate_limited', 'The chat limit was reached.'],
  ['unsupported_language', 'The language was unsupported.'],
] as const;

function detail(id = inquiry, overrides: Partial<ConversationDetail> = {}): ConversationDetail {
  return {
    id, listing_id: 'listing', listing_title: 'Synthetic listing', buyer_id: 'buyer', seller_id: null,
    status: 'awaiting_seller', created_at: when, last_message_at: when, unread_by_buyer: 0, unread_by_seller: 0,
    messages: [{ id: 'm', inquiry_id: id, role: 'buyer', content: 'Shared synthetic message', created_at: when }],
    ...overrides,
  };
}

function auth(id: string | null = 'buyer', role: User['role'] = 'buyer', token = 'synthetic-token') {
  useAuthStore.setState({
    user: id ? { id, role } as User : null, token: id ? token : null,
    isAuthenticated: !!id, hydrated: true, isLoading: false,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function route(id = inquiry) {
  return <Suspense fallback="Loading"><DetailPage params={Promise.resolve({ id })} /></Suspense>;
}

async function mount(id = inquiry) {
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(route(id)); });
  return view;
}

const privateSection = () => screen.queryByRole('region', { name: 'Private allAI history' });
const privateCalls = () => api.get.mock.calls.filter(([url]) => url.endsWith('/private-history'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', 'true');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en');
  vi.stubGlobal('fetch', () => { throw new Error('Network forbidden'); });
  vi.stubGlobal('XMLHttpRequest', class { constructor() { throw new Error('Network forbidden'); } });
  Element.prototype.scrollIntoView = vi.fn();
  auth();
  api.get.mockImplementation(async (url: string) => url.endsWith('/private-history')
    ? response(oneTurn('Synthetic private question')) : response(detail(url.split('/').at(-1))));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('buyer-private inquiry history', () => {
  it('renders attachments in order with all outcomes, accessible labels and literal Unicode text', async () => {
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response({ attachments: [
      { turns: [{ question, outcome: 'answer', answer }, ...unanswered.slice(0, 3).map(([outcome]) => (
        { question: `Synthetic ${outcome}`, outcome, answer: null }
      ))] },
      { turns: unanswered.slice(3).map(([outcome]) => ({ question: `Synthetic ${outcome}`, outcome, answer: null })) },
    ] }));
    await mount();
    const region = privateSection()!;
    const turns = within(region).getAllByRole('listitem');
    expect(turns).toHaveLength(9);
    expect(turns[0].textContent).toBe(`Your question${question}allAI answer${answer}`);
    unanswered.forEach(([code, label], index) => {
      expect(turns[index + 1].textContent).toBe(`Your questionSynthetic ${code}${label}`);
    });
    expect(region.querySelector('img, a')).toBeNull();
    expect(region.contains(screen.getByText('Shared synthetic message'))).toBe(false);
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    expect(privateCalls()).toEqual([[privatePath(inquiry), {
      adapter: 'fetch', fetchOptions: { cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' },
      skipAuthReplay: true, timeout: 15_000, signal: expect.any(AbortSignal),
    }]]);
  });

  it.each([
    ['es-ES', 'Historial privado de allAI', 'La consulta se interrumpió.', 'es'],
    ['zh-CN', 'allAI 私密历史记录', '提问已中断。', 'zh-Hans'],
  ])('uses the existing locale preference for %s', async (language, heading, label, lang) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response({
      attachments: [{ turns: [{ question, outcome: 'interrupted', answer: null }] }],
    }));
    await mount();
    const region = screen.getByRole('region', { name: heading });
    expect(region.lang).toBe(lang);
    expect(within(region).getByText(label)).toBeTruthy();
  });

  it.each([undefined, 'false', '1'])('requires the rollout flag to be explicitly true (%s)', async (flag) => {
    vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', flag);
    await mount();
    expect(privateCalls()).toHaveLength(0);
    expect(privateSection()).toBeNull();
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
  });

  it.each([
    ['seller role even with an owner field', 'buyer', 'seller', {}],
    ['seller participant', 'buyer', 'buyer', { buyer_id: null, seller_id: 'buyer' }],
    ['missing buyer and seller IDs', 'buyer', 'buyer', { buyer_id: null }],
    ['unrelated buyer', 'other', 'buyer', {}],
    ['mismatched detail ID', 'buyer', 'buyer', { id: otherInquiry }],
  ] as const)('does not request history for %s', async (_, viewer, role, overrides) => {
    auth(viewer, role);
    api.get.mockResolvedValue(response(detail(inquiry, overrides)));
    await mount();
    expect(privateCalls()).toHaveLength(0);
    expect(privateSection()).toBeNull();
  });

  it('does not request history without authentication or a successful detail read', async () => {
    auth(null);
    await mount();
    expect(api.get).not.toHaveBeenCalled();
    api.get.mockRejectedValue(new Error('Synthetic detail failure'));
    await act(async () => auth());
    expect(api.get).toHaveBeenCalledExactlyOnceWith(`/conversations/${inquiry}`);
    expect(privateSection()).toBeNull();
  });

  it('does not use a detail read that predates an auth owner change to admit private history', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    api.get.mockReturnValueOnce(pending.promise);
    await mount();
    await act(async () => {
      advanceAuthSessionOwner(false);
      pending.resolve(response(detail()));
    });
    expect(privateCalls()).toHaveLength(0);
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
  });

  it.each([401, 403, 404, 503, 206])('hides history on HTTP %s and preserves the conversation', async (status) => {
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response(oneTurn(question), status));
    await mount();
    expect(privateSection()).toBeNull();
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
    expect(privateCalls()).toHaveLength(1);
  });

  it.each([
    { name: 'legacy empty', data: { attachments: [] } },
    { name: 'missing envelope', data: {} },
    { name: 'empty attachment', data: { attachments: [...oneTurn(question).attachments, { turns: [] }] } },
    ...[
      { question, outcome: 'failed' },
      { question, outcome: 'message_too_long', answer: null },
      { question, outcome: 'answer', answer: null },
      { question, outcome: 'answer', answer: '' },
      { question, outcome: 'failed', answer },
      { question: 3, outcome: 'failed', answer: null },
      { question: 'bad\0text', outcome: 'failed', answer: null },
      null,
    ].map((turn, index) => ({ name: `malformed later turn ${index + 1}`, data: { attachments: [
      ...oneTurn(question).attachments, { turns: [turn] },
    ] } })),
  ])('suppresses the entire history for $name', async ({ data }) => {
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response(data));
    await mount();
    expect(privateSection()).toBeNull();
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
  });

  it.each(['account switch', 'sign-out', 'A-B-A', 'owner generation'] as const)('discards an old success after %s', async (change) => {
    const pending = deferred<ReturnType<typeof response>>();
    api.get.mockResolvedValueOnce(response(detail())).mockReturnValueOnce(pending.promise);
    await mount();
    const signal = privateCalls()[0][1].signal;
    await act(async () => {
      if (change === 'owner generation') advanceAuthSessionOwner(false);
      else auth(change === 'sign-out' ? null : 'other');
      if (change === 'A-B-A') {
        api.get.mockResolvedValue(response(detail(inquiry, { buyer_id: null })));
        auth();
      }
      pending.resolve(response(oneTurn(question)));
    });
    expect(signal.aborted).toBe(true);
    expect(privateSection()).toBeNull();
  });

  it('removes rendered history on sign-out', async () => {
    await mount();
    expect(privateSection()).toBeTruthy();
    await act(async () => auth(null));
    expect(privateSection()).toBeNull();
  });

  it('rejects a stale read given a newer credential and a revoked response', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    api.get.mockResolvedValueOnce(response(detail())).mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({ response: { status: 401, data: oneTurn(question) } });
    await mount();
    await act(async () => auth('buyer', 'buyer', 'rotated-synthetic-token'));
    expect(privateCalls()).toHaveLength(2);
    await act(async () => pending.resolve(response(oneTurn(question))));
    expect(privateSection()).toBeNull();
  });

  it('replaces history after route changes and aborts on unmount', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    api.get.mockResolvedValueOnce(response(detail())).mockReturnValueOnce(pending.promise);
    const view = await mount();
    const first = privateCalls()[0][1].signal;
    await act(async () => view.rerender(route(otherInquiry)));
    expect(first.aborted).toBe(true);
    expect(privateCalls()[1][0]).toBe(privatePath(otherInquiry));
    await act(async () => pending.resolve(response(oneTurn(question))));
    expect(within(privateSection()!).getByText('Synthetic private question')).toBeTruthy();
    expect(privateSection()!.textContent).not.toContain(question);
    const second = privateCalls()[1][1].signal;
    view.unmount();
    expect(second.aborted).toBe(true);
  });

  it('clears before a page snapshot and revalidates on persisted return', async () => {
    await mount();
    expect(privateSection()).toBeTruthy();
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    expect(privateSection()).toBeNull();
    expect(privateCalls()[0][1].signal.aborted).toBe(true);
    api.get.mockResolvedValueOnce(response(null, 403));
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(privateCalls()).toHaveLength(2);
    expect(privateSection()).toBeNull();
  });

  it('clears on tab hide and only shows the newly authorized history on return', async () => {
    await mount();
    expect(privateSection()).toBeTruthy();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(privateSection()).toBeNull();
    expect(privateCalls()).toHaveLength(1);
    api.get.mockResolvedValueOnce(response(oneTurn('Synthetic updated history')));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(privateCalls()).toHaveLength(2);
    expect(within(privateSection()!).getByText('Synthetic updated history')).toBeTruthy();
    expect(screen.queryByText('Synthetic private question')).toBeNull();
  });

  it('drops rendered history when the existing conversation poll observes revocation', async () => {
    await mount();
    expect(privateSection()).toBeTruthy();
    api.get.mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(api.get).toHaveBeenLastCalledWith(`/conversations/${inquiry}/poll`, { params: { since: when } });
    expect(privateSection()).toBeNull();
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
  });
});
