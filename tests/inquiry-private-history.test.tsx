// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

function auth(id: string | null = 'buyer', role: User['role'] | 'pending' = 'buyer', token = 'synthetic-token',
  capabilities?: readonly string[]) {
  const user = id ? {
    id,
    email: 'synthetic@example.invalid',
    first_name: null,
    last_name: null,
    company_name: null,
    // The test also models the backend's pending role, which the UI type omits.
    role: role as User['role'],
    status: 'active' as const,
    created_at: when,
    email_verified_at: null,
    totp_enabled: false,
    auth_methods: [],
    primary_auth: 'password',
    capabilities,
  } : null;
  useAuthStore.setState({
    user, token: id ? token : null,
    isAuthenticated: !!id, hydrated: true, isLoading: false,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const httpError = (status: number) => ({ isAxiosError: true, response: { status } });
const replyAck = response({ success: true, message_id: 'accepted-reply' });

async function sendReply() {
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Synthetic reply' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  });
}

async function poll() {
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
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
    ['pending owner', 'pending', undefined],
    ['seller-role owner', 'seller', undefined],
    ['dual-capability owner', 'seller', ['buyer', 'seller']],
    ['admin owner', 'admin', undefined],
    ['model provider owner', 'model_provider', undefined],
  ] as const)('shows history for the exact inquiry buyer as %s', async (_, role, capabilities) => {
    auth('buyer', role, 'synthetic-token', capabilities);
    await mount();
    expect(privateCalls()).toHaveLength(1);
    expect(within(privateSection()!).getByText('Synthetic private question')).toBeTruthy();
  });

  it('keeps the same buyer history across global role changes', async () => {
    auth('buyer', 'pending');
    await mount();
    await act(async () => auth('buyer', 'seller', 'synthetic-token', ['buyer', 'seller']));
    expect(privateCalls()).toHaveLength(1);
    expect(within(privateSection()!).getByText('Synthetic private question')).toBeTruthy();
  });

  it.each([
    ['seller participant', 'seller', 'buyer', { buyer_id: null, seller_id: 'seller' }],
    ['seller participant with buyer ID present', 'seller', 'seller', { seller_id: 'seller' }],
    ['same buyer and seller ID', 'buyer', 'buyer', { seller_id: 'buyer' }],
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

  it('requires positive authentication even when buyer ID and token are present', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    await mount();
    expect(privateCalls()).toHaveLength(0);
    expect(privateSection()).toBeNull();
  });

  it.each(['seller', 'other'])('clears rendered history when switching to %s', async (viewer) => {
    api.get.mockImplementation(async (url: string) => url.endsWith('/private-history')
      ? response(oneTurn(question)) : response(detail(inquiry, { seller_id: 'seller' })));
    await mount();
    expect(privateSection()).toBeTruthy();
    await act(async () => auth(viewer, 'seller'));
    expect(privateSection()).toBeNull();
    expect(privateCalls()).toHaveLength(1);
    expect(screen.getByText('Shared synthetic message')).toBeTruthy();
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

  describe.each(['detail', 'poll', 'reply'] as const)('%s access observation', (source) => {
    async function observe(result: Promise<unknown>) {
      if (source === 'poll') {
        api.get.mockReturnValueOnce(result);
        await poll();
        expect(api.get).toHaveBeenLastCalledWith(`/conversations/${inquiry}/poll`, { params: { since: when } });
      } else {
        if (source === 'detail') {
          api.post.mockResolvedValueOnce(replyAck);
          api.get.mockReturnValueOnce(result);
        } else {
          api.post.mockReturnValueOnce(result);
        }
        await sendReply();
        expect(api.post).toHaveBeenCalledExactlyOnceWith(`/conversations/${inquiry}/reply`, {
          content: 'Synthetic reply', role: 'buyer',
        }, { skipAuthReplay: true });
      }
    }

    it.each([401, 403, 404])('clears rendered plaintext upon HTTP %s', async (status) => {
      await mount();
      const observed = deferred<unknown>();
      await observe(observed.promise);
      expect(privateSection()).toBeTruthy();
      await act(async () => observed.reject(httpError(status)));
      expect(privateSection()).toBeNull();
      expect(privateCalls()[0][1].signal.aborted).toBe(true);
      expect(screen.getByText('Shared synthetic message')).toBeTruthy();
    });

    it('aborts a pending private read and rejects its late success on access loss', async () => {
      const pending = deferred<ReturnType<typeof response>>();
      api.get.mockResolvedValueOnce(response(detail())).mockReturnValueOnce(pending.promise);
      await mount();
      const observed = deferred<unknown>();
      await observe(observed.promise);
      await act(async () => observed.reject(httpError(404)));
      expect(privateCalls()[0][1].signal.aborted).toBe(true);
      await act(async () => pending.resolve(response(oneTurn(question))));
      expect(privateSection()).toBeNull();
      expect(privateCalls()).toHaveLength(1);
    });

    it('preserves authorized history on transient failures', async () => {
      await mount();
      const observed = deferred<unknown>();
      await observe(observed.promise);
      await act(async () => observed.reject(httpError(503)));
      expect(privateSection()).toBeTruthy();
      expect(privateCalls()[0][1].signal.aborted).toBe(false);
      expect(screen.getByText('Shared synthetic message')).toBeTruthy();
      if (source !== 'poll') expect(screen.getByRole('alert')).toBeTruthy();
    });
  });

  it('rejects a late detail success after the poll observes access loss', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response(oneTurn(question)))
      .mockReturnValueOnce(pending.promise).mockRejectedValueOnce(httpError(404));
    api.post.mockResolvedValueOnce(replyAck);
    await mount();
    await sendReply();
    await poll();
    expect(privateSection()).toBeNull();
    await act(async () => pending.resolve(response(detail())));
    expect(privateSection()).toBeNull();
    expect(privateCalls()).toHaveLength(1);
    expect(screen.getByText(/Reply accepted/)).toBeTruthy();
  });

  it('clears history on poll access loss even when a detail refresh advanced the shared cursor', async () => {
    const pending = deferred<unknown>();
    api.post.mockResolvedValueOnce(replyAck);
    await mount();
    api.get.mockReturnValueOnce(pending.promise);
    await poll();
    await sendReply();
    expect(privateCalls()).toHaveLength(2);
    expect(privateSection()).toBeTruthy();
    await act(async () => pending.reject(httpError(404)));
    expect(privateSection()).toBeNull();
    expect(privateCalls()[1][1].signal.aborted).toBe(true);
  });

  it('requires a new successful buyer detail refresh to re-admit history after a detail denial', async () => {
    api.post.mockResolvedValueOnce(replyAck);
    await mount();
    api.get.mockRejectedValueOnce(httpError(403));
    await sendReply();
    expect(privateSection()).toBeNull();
    api.get.mockResolvedValueOnce(response(detail())).mockResolvedValueOnce(response(oneTurn('Fresh private history')));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh conversation' })));
    expect(privateCalls()).toHaveLength(2);
    expect(within(privateSection()!).getByText('Fresh private history')).toBeTruthy();
  });

  it('keeps an accepted reply in the shared thread without letting a pre-revocation reply re-admit history', async () => {
    const pending = deferred<typeof replyAck>();
    api.post.mockReturnValueOnce(pending.promise);
    await mount();
    await sendReply();
    api.get.mockRejectedValueOnce(httpError(404));
    await poll();
    expect(privateSection()).toBeNull();
    await act(async () => pending.resolve(replyAck));
    expect(api.get).toHaveBeenLastCalledWith(`/conversations/${inquiry}`);
    expect(screen.getByText(/Reply accepted/)).toBeTruthy();
    expect(privateSection()).toBeNull();
    expect(privateCalls()).toHaveLength(1);
  });

  describe.each(['true', 'false'])('shared replies with private history flag %s', (flag) => {
    beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', flag); });

    it('reconciles an accepted reply after a same-account session generation change', async () => {
      const pending = deferred<typeof replyAck>();
      const reconciliation = deferred<ReturnType<typeof response>>();
      api.post.mockReturnValueOnce(pending.promise);
      await mount();
      const privateRead = privateCalls()[0]?.[1].signal;
      const expectedPrivateReads = flag === 'true' ? 1 : 0;
      expect(privateCalls()).toHaveLength(expectedPrivateReads);
      if (flag === 'true') expect(privateSection()).toBeTruthy();
      await sendReply();
      await act(async () => advanceAuthSessionOwner(false));
      if (flag === 'true') expect(privateRead.aborted).toBe(true);
      expect(privateSection()).toBeNull();

      api.get.mockReturnValueOnce(reconciliation.promise);
      await act(async () => pending.resolve(replyAck));
      expect(api.get).toHaveBeenLastCalledWith(`/conversations/${inquiry}`);
      expect(screen.getByText(/Reply accepted/)).toBeTruthy();
      const composer = screen.getByRole('textbox');
      expect(composer).toHaveProperty('value', '');
      expect(composer).toHaveProperty('disabled', true);
      expect(privateSection()).toBeNull();

      const original = detail();
      const submitted = { ...original.messages![0], id: 'accepted-reply', content: 'Synthetic reply' };
      await act(async () => reconciliation.resolve(response({ ...original, messages: [...original.messages!, submitted] })));
      expect(screen.getByText('Synthetic reply')).toBeTruthy();
      expect(screen.queryByText(/Reply accepted/)).toBeNull();
      expect(composer).toHaveProperty('value', '');
      expect(composer).toHaveProperty('disabled', false);
      expect(privateSection()).toBeNull();
      expect(privateCalls()).toHaveLength(expectedPrivateReads);
      const reply = screen.getByRole('button', { name: 'Reply' });
      expect(reply).toHaveProperty('disabled', true);
      fireEvent.click(reply);
      fireEvent.keyDown(composer, { key: 'Enter' });
      expect(api.post).toHaveBeenCalledExactlyOnceWith(`/conversations/${inquiry}/reply`, {
        content: 'Synthetic reply', role: 'buyer',
      }, { skipAuthReplay: true });
    });

    it.each([
      [422, 'Please revise your message before sending it again.'],
      [503, "We couldn't send your reply just now."],
    ])('reports a failed reply after a same-account session generation change (HTTP %i)', async (status, feedback) => {
      const pending = deferred<typeof replyAck>();
      api.post.mockReturnValueOnce(pending.promise);
      await mount();
      const expectedPrivateReads = flag === 'true' ? 1 : 0;
      expect(privateCalls()).toHaveLength(expectedPrivateReads);
      if (flag === 'true') expect(privateSection()).toBeTruthy();

      await sendReply();
      await act(async () => advanceAuthSessionOwner(false));
      expect(privateSection()).toBeNull();

      const failure = httpError(status);
      await act(async () => pending.reject(status === 422 ? {
        ...failure, response: { ...failure.response, data: { detail: 'Message held for review. Please revise.' } },
      } : failure));

      const composer = screen.getByRole('textbox');
      expect(composer).toHaveProperty('value', 'Synthetic reply');
      expect(composer).toHaveProperty('disabled', false);
      expect(screen.getByRole('button', { name: 'Reply' })).toHaveProperty('disabled', false);
      expect(api.post).toHaveBeenCalledExactlyOnceWith(`/conversations/${inquiry}/reply`, {
        content: 'Synthetic reply', role: 'buyer',
      }, { skipAuthReplay: true });
      expect(privateSection()).toBeNull();
      expect(privateCalls()).toHaveLength(expectedPrivateReads);
      expect(screen.getByRole('alert').textContent).toContain(feedback);
    });

    it.each(['route', 'account', 'account A-B-A'] as const)('ignores a reply success after a %s change', async (change) => {
      const pending = deferred<typeof replyAck>();
      api.post.mockReturnValueOnce(pending.promise);
      const view = await mount();
      await sendReply();
      await act(async () => {
        if (change === 'route') view.rerender(route(otherInquiry));
        else {
          auth('seller', 'seller');
          if (change === 'account A-B-A') auth();
        }
      });
      const requestsAfterChange = api.get.mock.calls.length;
      const hasPrivateHistory = flag === 'true' && change !== 'account';
      expect(Boolean(privateSection())).toBe(hasPrivateHistory);
      const composer = screen.getByRole('textbox');
      fireEvent.change(composer, { target: { value: 'Replacement draft' } });
      await act(async () => pending.resolve(replyAck));
      expect(api.get).toHaveBeenCalledTimes(requestsAfterChange);
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Reply accepted/)).toBeNull();
      expect(composer).toHaveProperty('value', 'Replacement draft');
      expect(Boolean(privateSection())).toBe(hasPrivateHistory);
    });
  });

  it('does not clear replacement history on denial from a reply for the previous inquiry', async () => {
    const pending = deferred<typeof replyAck>();
    api.post.mockReturnValueOnce(pending.promise);
    const view = await mount();
    await sendReply();
    await act(async () => view.rerender(route(otherInquiry)));
    expect(privateSection()).toBeTruthy();
    await act(async () => pending.reject(httpError(404)));
    expect(privateSection()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
