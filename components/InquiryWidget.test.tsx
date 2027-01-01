// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationDetail } from '@/types';
import { AxiosError } from 'axios';
import {
  beginListingSellerLogin, beginListingSellerRegistration, completeListingSellerAuth, noteListingSellerRegistration,
} from '@/lib/continuity/listing-seller-draft';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import BuyerListingDisplay from './listings/BuyerListingDisplay';
import { BuyerSamplePreview } from './listings/BuyerAtAGlance';
import { EvaluationButton, ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import type { User } from '@/types';

const mocks = vi.hoisted(() => ({
  auth: { isAuthenticated: false, user: { id: 'viewer' }, token: 'synthetic' },
  createInquiry: vi.fn(),
  getConversation: vi.fn(),
  replyToConversation: vi.fn(),
  updateSince: vi.fn(),
}));

vi.mock('@/store/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/store/auth')>(),
  useAuthStore: Object.assign(() => mocks.auth, { getState: () => mocks.auth, subscribe: () => () => {} }),
}));

vi.mock('@/api/conversations', () => ({
  createInquiry: mocks.createInquiry,
  getConversation: mocks.getConversation,
  replyToConversation: mocks.replyToConversation,
}));

vi.mock('@/hooks/useConversationPoll', () => ({
  useConversationPoll: () => ({ updateSince: mocks.updateSince }),
}));

vi.mock('next/navigation', () => ({ usePathname: () => '/listings/weather-observations' }));

vi.mock('next/link', () => ({
  default: ({ children, onNavigate, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => <a {...props} onClick={(event) => {
    event.preventDefault();
    onNavigate?.(event);
  }}>{children}</a>,
}));

import InquiryWidget from './InquiryWidget';
import { AllAIProvider, useAllAI } from './allai/AllAIContext';

const SESSION_URL = 'http://localhost:8000/api/allai/support/anonymous/session';
const MESSAGE_URL = 'http://localhost:8000/api/allai/support/anonymous/message';

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

let fetchMock: FetchMock;

function response(status: number, data: unknown = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    body: null,
    json: vi.fn().mockResolvedValue(data),
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function progressiveSseResponse(firstText: string, secondText: string) {
  const continueStream = deferred<void>();
  let readCount = 0;
  const encode = (text: string) => (
    new TextEncoder().encode(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`)
  );
  const reader = {
    read: vi.fn(async () => {
      readCount += 1;
      if (readCount === 1) return { done: false, value: encode(firstText) };
      if (readCount === 2) {
        await continueStream.promise;
        return { done: false, value: encode(secondText) };
      }
      return { done: true, value: undefined };
    }),
    cancel: vi.fn(),
    releaseLock: vi.fn(),
  };

  return {
    response: {
      status: 200,
      ok: true,
      body: { getReader: () => reader },
      json: vi.fn(),
    } as unknown as Response,
    continue: () => continueStream.resolve(),
  };
}

function completedSseResponse(text: string, event: Record<string, unknown> = {}) {
  let readCount = 0;
  const reader = {
    read: vi.fn(async () => {
      readCount += 1;
      if (readCount === 1) {
        return {
          done: false,
          value: new TextEncoder().encode(
            `data: ${JSON.stringify({ text, ...event })}\n\n` +
              (event.type === 'answer' ? 'event: done\ndata: {"outcome":"answer"}\n\n' : '')
          ),
        };
      }
      return { done: true, value: undefined };
    }),
    cancel: vi.fn(),
    releaseLock: vi.fn(),
  };

  return {
    status: 200,
    ok: true,
    body: { getReader: () => reader },
    json: vi.fn(),
  } as unknown as Response;
}

function pendingSseResponse() {
  const pendingRead = deferred<ReadableStreamReadResult<Uint8Array>>();
  const reader = {
    read: vi.fn(() => pendingRead.promise),
    cancel: vi.fn(),
    releaseLock: vi.fn(),
  };

  return {
    response: {
      status: 200,
      ok: true,
      body: { getReader: () => reader },
      json: vi.fn(),
    } as unknown as Response,
    reader,
  };
}

function renderWidget(links?: Pick<React.ComponentProps<typeof InquiryWidget>, 'schemaHref' | 'documentationHref' | 'sampleHref'>) {
  return render(
    <InquiryWidget
      listingId="listing-123"
      listingSlug="weather-observations"
      listingTitle="Weather Observations"
      {...links}
    />
  );
}

function renderWidgetWithLanguagePicker() {
  function LanguagePicker() {
    const { setLocale } = useAllAI();
    return <button onClick={() => setLocale('es')}>Español</button>;
  }
  render(
    <AllAIProvider>
      <LanguagePicker />
      <InquiryWidget listingId="listing-123" listingSlug="weather-observations" listingTitle="Weather Observations" />
    </AllAIProvider>
  );
}

function renderSpanishWidget() {
  renderWidgetWithLanguagePicker();
  fireEvent.click(screen.getByRole('button', { name: 'Español' }));
}

function typeQuestion(question: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: mocks.auth.isAuthenticated ? 'Send to seller' : 'Ask allAI' }));
}

const destination = '/listings/weather-observations';
const loginHref = `/login?redirect=${encodeURIComponent(destination)}`;

function openSellerChoice(name = 'Ask the seller') {
  const button = screen.getAllByRole('button', { name }).find(element => !(element as HTMLButtonElement).disabled);
  expect(button).toBeTruthy();
  fireEvent.click(button!);
  return screen.getByRole('group');
}

beforeEach(() => {
  mocks.auth.isAuthenticated = false;
  mocks.auth.user = { id: 'viewer' };
  mocks.auth.token = 'synthetic';
  mocks.createInquiry.mockReset();
  mocks.getConversation.mockReset();
  mocks.replyToConversation.mockReset();
  mocks.updateSince.mockReset();
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  Element.prototype.scrollIntoView = vi.fn();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllGlobals();
});

describe('InquiryWidget', () => {
  it.each([false, true])('explains the question route before writing when signed in is %s', (signedIn) => {
    mocks.auth.isAuthenticated = signedIn;
    renderWidget();
    const question = screen.getByRole('textbox') as HTMLTextAreaElement;
    const disclosure = document.getElementById(question.getAttribute('aria-describedby')!)!;
    expect(disclosure.textContent).toContain('allAI answers using public listing information.');
    expect(question.value).toBe('');
    expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('focuses an editable evaluation draft, preserves edits and hands the exact text to sign-in', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({detail: 'Preview unavailable'}, {status: 404}));
    const listing = render(<BuyerListingDisplay slug="weather-observations" evaluationEligible>
      <BuyerSamplePreview slug="weather-observations" listingId="listing-123" />
      <ListingInquiry listingId="listing-123" listingSlug="weather-observations" listingTitle="Weather" showSample />
      <EvaluationButton />
    </BuyerListingDisplay>);
    const button = await screen.findByRole('button', {name: 'Ask about an evaluation'});
    const question = screen.getByRole('textbox', {name: 'Your question'}) as HTMLTextAreaElement;
    fireEvent.click(button);
    expect(document.activeElement).toBe(question);
    expect(question.value).toBe(anonymousAllAIResources('en').evaluation.draft);
    const edited = 'Can I evaluate the hourly observations in CSV?';
    fireEvent.change(question, {target: {value: edited}});
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(question);
    expect(question.value).toBe(edited);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.createInquiry).not.toHaveBeenCalled();

    fireEvent.click(within(openSellerChoice()).getByRole('link', {name: 'Sign in'}));
    listing.unmount();
    const attempt = beginListingSellerLogin(destination);
    expect(attempt).toBeDefined();
    mocks.auth.isAuthenticated = true;
    completeListingSellerAuth(attempt);
    renderWidget();
    expect(screen.getByText('Question for the seller').parentElement?.textContent).toContain(edited);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('scrolls only the live thread when an anonymous allAI answer arrives', async () => {
    vi.stubGlobal('scrollTo', vi.fn());
    const reply = deferred<Response>();
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockReturnValueOnce(reply.promise);
    const { container } = renderWidget();
    typeQuestion('How often is this updated?');
    const thread = container.querySelector<HTMLElement>('[aria-live="polite"].overflow-y-auto')!;
    expect(within(thread).getByText('How often is this updated?')).toBeTruthy();
    Object.defineProperty(thread, 'scrollHeight', { value: 480 });
    thread.scrollTop = 0;

    reply.resolve(completedSseResponse('Updated daily.', { type: 'answer' }));
    await within(thread).findByText('Updated daily.');
    await within(thread).findByRole('button', { name: 'Ask the seller' });
    expect(thread.scrollTop).toBe(thread.scrollHeight);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('does not disclose an unbound legacy draft to a signed-in buyer', () => {
    mocks.auth.isAuthenticated = true;
    sessionStorage.setItem('inquiry_draft_listing-123', 'Unbound private draft');
    renderWidget();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('Unbound private draft')).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it.each(['How do I get a full data set', 'Can I request other data sets?'].flatMap(question =>
    (['draft', 'answer', 'fallback', 'unavailable'] as const).map(result => ({ question, result })),
  ))('keeps the public board beside seller auth for $result on $question', async ({ question, result }) => {
    const responses = {
      answer: () => completedSseResponse('Verified public answer', { type: 'answer' }),
      fallback: () => completedSseResponse('Fallback', { type: 'safe_failure', outcome: 'answer_unverified' }),
      unavailable: () => response(403),
    };
    const resultCopy = {
      answer: 'Verified public answer',
      fallback: anonymousAllAIResources('en').listingRecovery.noAnswer,
      unavailable: anonymousAllAIResources('en').safeOutcomes.surface_disabled,
    };
    render(<ListingInquiry listingId="listing-123" listingSlug="weather-observations"
      listingTitle="Synthetic listing" showSample={false} />);

    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    const boardName = 'Browse Data Requests (new tab)';
    expect(screen.queryByRole('link', { name: boardName })).toBeNull();
    if (result === 'draft') {
      fireEvent.change(input, { target: { value: question } });
    } else {
      fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
        .mockImplementationOnce(async () => responses[result]());
      typeQuestion(question);
      await screen.findByText(resultCopy[result]);
    }
    const choice = openSellerChoice();
    const board = within(choice).getByRole('link', { name: boardName, description: 'Public board. Sign in to post.' });
    expect(within(choice).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      `/register?redirect=${encodeURIComponent(destination)}`, loginHref, '/requests',
    ]);
    expect(document.activeElement).toBe(within(choice).getByText('Question for the seller'));
    expect(board.tabIndex).toBe(0);
    board.focus();
    expect(document.activeElement).toBe(board);
    expect(board.getAttribute('target')).toBe('_blank');
    expect(board.getAttribute('rel')).toBe('noopener noreferrer');
    const fetchCount = fetchMock.mock.calls.length;
    const unsent = input.value;
    board.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(board);
    expect(choice.textContent).toContain(question);
    expect(input.value).toBe(unsent);
    expect(fetchMock).toHaveBeenCalledTimes(fetchCount);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();
    expect(beginListingSellerLogin(destination)).toBeUndefined();
  });

  it('keeps the board available when the listing sign-in destination is unavailable', () => {
    render(<ListingInquiry listingId="listing-123" listingSlug="" listingTitle="Synthetic listing" showSample={false} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'How do I get a full data set' } });
    const choice = openSellerChoice();
    expect(choice.textContent).toContain(anonymousAllAIResources('en').listingRecovery.sellerAuthUnavailable);
    expect(within(choice).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/requests']);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['answer_unverified', true, 'allAI couldn’t find a reliable answer in the public listing information.'],
    ['no_matches', true, 'allAI couldn’t find a reliable answer in the public listing information.'],
    ['no_matches', false, 'allAI couldn’t find a reliable answer in the public listing information.'],
    ['retrieval_unavailable', true, 'allAI couldn’t check the public listing information right now.'],
  ])('offers a seller handoff for %s when public links are available (%s)', async (outcome, hasPublicInfo, copy) => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(completedSseResponse('Safe failure', { type: 'safe_failure', outcome }));
    renderWidget(hasPublicInfo ? { schemaHref: '#listing-schema', documentationHref: '#listing-documentation', sampleHref: '#listing-sample-files' } : undefined);
    typeQuestion('What are the join keys?');

    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'View field names and types' })?.getAttribute('href'))
      .toBe(hasPublicInfo ? '#listing-schema' : undefined);
    expect(screen.queryByRole('link', { name: 'View public documentation' })?.getAttribute('href'))
      .toBe(hasPublicInfo ? '#listing-documentation' : undefined);
    expect(screen.queryByRole('link', { name: 'View the public sample' })?.getAttribute('href'))
      .toBe(hasPublicInfo ? '#listing-sample-files' : undefined);
    const choice = openSellerChoice();
    expect(within(choice).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);
    expect(within(choice).getByRole('link', { name: 'Create a free account' }).getAttribute('href'))
      .toBe(`/register?redirect=${encodeURIComponent(destination)}`);
    expect(within(choice).getByRole('link', { name: 'Browse Data Requests (new tab)' }).getAttribute('href')).toBe('/requests');
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();
    expect(sessionStorage.getItem('inquiry_draft_listing-123')).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it.each(['Sign in', 'Create a free account'])('resumes only the exact selected turn through %s and waits for explicit send', async entry => {
    const first = '  How do I get a full data set \n';
    const second = '  Can I request other data sets? 🧪\n ';
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(completedSseResponse('Verified information', { type: 'answer' }))
      .mockResolvedValueOnce(completedSseResponse('Fallback', { type: 'safe_failure', outcome: 'answer_unverified' }));
    const listing = renderWidget();
    typeQuestion(first);
    await screen.findByText('Verified information');
    typeQuestion(second);
    await screen.findByText(/couldn’t find a reliable answer/);
    const chosen = entry === 'Sign in' ? first : second;
    const unsent = ' An independent edit before auth 🧪 ';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: unsent } });
    const actions = screen.getAllByRole('button', { name: 'Ask the seller' });
    expect(actions).toHaveLength(3);
    fireEvent.click(actions[entry === 'Sign in' ? 0 : 1]);
    const choice = screen.getByRole('group');
    expect(choice.textContent).toContain(chosen);
    expect(within(choice).getByRole('link', { name: entry }).getAttribute('href')).not.toContain('data');
    fireEvent.click(within(choice).getByRole('link', { name: entry }));
    listing.unmount();
    expect(sessionStorage.getItem('inquiry_draft_listing-123')).toBeNull();
    const account = { id: 'viewer', email_verified_at: '2026-12-01T10:00:00Z' } as User;
    if (entry === 'Create a free account') {
      const registration = beginListingSellerRegistration(destination);
      expect(registration).toBeDefined();
      noteListingSellerRegistration(registration, account);
      expect(mocks.createInquiry).not.toHaveBeenCalled();
    }
    const attempt = beginListingSellerLogin(destination);
    expect(attempt).toBeDefined();
    mocks.auth.user = account;
    mocks.auth.isAuthenticated = true;
    completeListingSellerAuth(attempt);
    renderWidget();
    const restored = screen.getByText('Question for the seller').parentElement!;
    expect(restored.textContent).toContain(chosen);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(unsent);
    expect(restored.textContent).not.toContain(chosen === first ? second : first);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A later independent edit' } });
    mocks.createInquiry.mockReturnValue(deferred<ConversationDetail>().promise);
    fireEvent.click(within(restored).getByRole('button', { name: 'Send to seller' }));
    expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-123', chosen, true, expect.any(AbortSignal));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('A later independent edit');
  });

  it('cancels the inline auth choice without staging a draft or sending', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(completedSseResponse('fallback', { type: 'safe_failure', outcome: 'no_matches' }));
    renderWidget();
    typeQuestion('Can I request other data sets?');
    await screen.findByText(/couldn’t find a reliable answer/);
    const choice = openSellerChoice();
    fireEvent.click(within(choice).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group')).toBeNull();
    expect(beginListingSellerLogin(destination)).toBeUndefined();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Can I request other data sets?');
  });

  it.each(['rate_limited', 'surface_disabled', 'unsupported_language'] as const)(
    'keeps the explicit seller action available after %s',
    async (outcome) => {
      const exact = '  Can I request other data sets? 🧪\n ';
      fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
        .mockResolvedValueOnce(outcome === 'rate_limited' ? response(429) : outcome === 'surface_disabled'
          ? response(403) : completedSseResponse('opaque payload', { type: 'safe_failure', outcome }));
      mocks.auth.isAuthenticated = true;
      mocks.createInquiry.mockReturnValue(deferred<ConversationDetail>().promise);
      renderWidget();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: exact } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
      await screen.findByText(anonymousAllAIResources('en').safeOutcomes[outcome]);
      const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send to seller' });
      expect(send.disabled).toBe(false);
      expect(mocks.createInquiry).not.toHaveBeenCalled();
      fireEvent.click(send);
      expect(mocks.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-123', exact, true, expect.any(AbortSignal));
    },
  );

  it('explains why an overlong question cannot be sent to the seller', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(response(413));
    mocks.auth.isAuthenticated = true;
    renderWidget();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Blocked question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    await screen.findByText('Shorten this question before sending it to the seller.');
    expect((screen.getByRole('button', { name: 'Send to seller' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });

  it('sends the selected language and shows actionable Spanish guidance on a network failure', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockRejectedValueOnce(new Error('English network error'));
    renderSpanishWidget();
    typeQuestion('¿Qué formato tiene?');

    const alert = await screen.findByRole('alert');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).locale).toBe('es');
    expect(alert.textContent).toContain('allAI no pudo consultar la información pública del anuncio en este momento.');
    expect(alert.textContent).not.toMatch(/English network error|couldn't get an answer/);
    const group = openSellerChoice('Preguntar al vendedor');
    expect(within(group).getByRole('link', { name: 'Iniciar sesión' }).getAttribute('href')).toBe(loginHref);
    expect(within(group).getByRole('link', {
      name: 'Ver solicitudes de datos (nueva pestaña)', description: 'Tablón público. Inicia sesión para publicar.',
    }).getAttribute('href')).toBe('/requests');
    expect(group.textContent).toContain('¿Qué formato tiene?');
  });

  it.each(['/support', 'https://ai.market/support'])('removes the backend support dead end from %s', async (href) => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(completedSseResponse(
        `No pude verificar una respuesta. [Contacta con soporte](${href}). [Externo](//example.test/support)`,
        { type: 'safe_failure', outcome: 'answer_unverified', locale: 'es' },
      ));
    renderSpanishWidget();
    typeQuestion('¿Qué significan las valoraciones?');

    expect(await screen.findByText(/allAI no pudo encontrar una respuesta fiable/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Contactar con soporte' })).toBeNull();
    expect(within(openSellerChoice('Preguntar al vendedor')).getByRole('link', { name: 'Crear una cuenta gratuita' })).toBeTruthy();
    expect(screen.queryByText(/No pude verificar una respuesta/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Externo' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['before', 'after'])('localizes seller options when switching to Spanish %s the response', async (order) => {
    const pendingMessage = deferred<Response>();
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockReturnValueOnce(pendingMessage.promise);
    renderWidgetWithLanguagePicker();
    typeQuestion('What do the ratings mean?');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).locale).toBe('en');
    const switchToSpanish = () => fireEvent.click(screen.getByRole('button', { name: 'Español' }));
    if (order === 'before') switchToSpanish();
    pendingMessage.resolve(completedSseResponse(
      'Could not verify an answer. [Contact support](/support)',
      { type: 'safe_failure', outcome: 'answer_unverified', locale: 'en' },
    ));

    if (order === 'after') {
      await screen.findByText(/couldn’t find a reliable answer/);
      switchToSpanish();
    }
    expect(await screen.findByText(/allAI no pudo encontrar una respuesta fiable/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Contactar con soporte' })).toBeNull();
    expect(within(openSellerChoice('Preguntar al vendedor')).getByRole('link', { name: 'Crear una cuenta gratuita' })).toBeTruthy();
    expect(screen.getByText(/allAI no pudo encontrar una respuesta fiable/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();
    expect(screen.queryByText(/Could not verify an answer/)).toBeNull();
  });

  it.each(['https://ai.market.example/support', '/\\example.test/support', 'javascript:alert(1)'])(
    'retains localized safe-failure copy when a backend link targets %s', async (href) => {
      fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
        .mockResolvedValueOnce(completedSseResponse(
          `[Untrusted](${href})`, { type: 'safe_failure', outcome: 'answer_unverified' },
        ));
      renderSpanishWidget();
      typeQuestion('¿Qué significan las valoraciones?');

      expect(await screen.findByText(/allAI no pudo encontrar una respuesta fiable/)).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Untrusted' })).toBeNull();
    },
  );

  it('creates an anonymous session, sends listing context, and renders streamed deltas', async () => {
    const stream = progressiveSseResponse('It contains ', 'daily readings.');
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return stream.response;
      throw new Error(`Unexpected request: ${url}`);
    });

    renderWidget();
    typeQuestion('How often is it updated?');

    expect(await screen.findByText('It contains')).toBeTruthy();
    stream.continue();
    expect(await screen.findByText('It contains daily readings.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(SESSION_URL);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{}',
    });
    expect(fetchMock.mock.calls[1][0]).toBe(MESSAGE_URL);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      session_id: 'anon-session',
      message: 'Question about the listing "Weather Observations" (slug: weather-observations):\n\nHow often is it updated?',
      context: {
        page: '/listings/weather-observations',
        listing_id: 'listing-123',
      },
      locale: 'en',
      stream: true,
    });
    const choice = openSellerChoice();
    expect(choice.textContent).toContain('How often is it updated?');
    expect(within(choice).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });

  it('renders allAI answers with Markdown while showing the buyer question verbatim', async () => {
    const listingUrl = 'https://ai.market/listings/x';
    const question = `**Sales &#38; Transactions** <${listingUrl}>`;
    const { container } = renderWidget();
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockResolvedValueOnce(completedSseResponse([
        'Sales &#38; Transactions &#40;10k&#41;',
        'Synthetic Retail Sales &#38; Transactions &#40;10k &#43; 730k rows&#41;',
        'CC BY 4&#46;0',
        '&#91;x&#93;&#40;https://evil.example&#41;',
        '&#33;&#91;i&#93;&#40;https://evil.example/p.png&#41;',
        '<img src="https://evil.example/raw.png">',
        `<${listingUrl}>`,
      ].join('\n\n')));

    typeQuestion(question);

    expect(await screen.findByText('Sales & Transactions (10k)')).toBeTruthy();
    expect(screen.getByText('Synthetic Retail Sales & Transactions (10k + 730k rows)')).toBeTruthy();
    expect(screen.getByText('CC BY 4.0')).toBeTruthy();
    expect(screen.getByText('[x](https://evil.example)')).toBeTruthy();
    expect(screen.getByText('![i](https://evil.example/p.png)')).toBeTruthy();
    expect(container.querySelector('a[href*="evil.example"], img[src*="evil.example"]')).toBeNull();
    const link = screen.getByRole('link', { name: 'View listing' });
    expect(link.getAttribute('href')).toBe(listingUrl);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText(question).textContent).toBe(question);
  });

  it('drops a cached session after a message 404 and creates a fresh session on retry', async () => {
    const requestOrder: string[] = [];
    let sessionAttempt = 0;
    let messageAttempt = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      requestOrder.push(url);
      if (url === SESSION_URL) {
        sessionAttempt += 1;
        return response(200, { session_id: `S${sessionAttempt}` });
      }
      if (url === MESSAGE_URL) {
        messageAttempt += 1;
        return messageAttempt === 1
          ? response(404, { detail: 'session expired' })
          : completedSseResponse('Recovered with a fresh session.');
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    renderWidget();
    typeQuestion('Can I recover from an expired session?');

    expect((await screen.findByRole('alert')).textContent).toContain(
      "allAI couldn’t check the public listing information right now."
    );
    expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));

    expect(await screen.findByText('Recovered with a fresh session.')).toBeTruthy();
    expect(requestOrder).toEqual([SESSION_URL, MESSAGE_URL, SESSION_URL, MESSAGE_URL]);
    const messagePayloads = fetchMock.mock.calls
      .filter(([input]) => String(input) === MESSAGE_URL)
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(messagePayloads).toEqual([
      expect.objectContaining({ session_id: 'S1' }),
      expect.objectContaining({ session_id: 'S2' }),
    ]);
  });

  it('shows an actionable still-working state after eight seconds and resets on completion', async () => {
    vi.useFakeTimers();
    const stream = progressiveSseResponse('It contains ', 'daily readings.');
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return stream.response;
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      renderWidget();
      expect(screen.queryByText(/your question will be forwarded to the seller/i)).toBeNull();
      const status = screen.getByRole('status');
      expect(status.textContent).toBe('');
      expect(status.className).toBe('sr-only');

      typeQuestion('  How often is it updated?  ');
      expect(screen.getByRole('button', { name: 'Checking public information...' })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_999);
      });
      expect(screen.getByRole('button', { name: 'Checking public information...' })).toBeTruthy();
      expect(status.textContent).toBe('');
      expect(status.className).toBe('sr-only');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByRole('button', { name: 'Still working...' })).toBeTruthy();
      expect(screen.getByRole('status')).toBe(status);
      expect(status.textContent).toContain(
        'allAI is checking current public information. You may keep waiting'
      );
      expect(status.className).not.toContain('sr-only');
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Ask the seller' }).disabled).toBe(true);
      await act(async () => {
        stream.continue();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('It contains daily readings.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
      expect(status.textContent).toBe('');
      expect(status.className).toBe('sr-only');
      expect(openSellerChoice().textContent).toContain('  How often is it updated?  ');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends an anonymous attempt at exactly 45 seconds with retry and sign-in recovery', async () => {
    vi.useFakeTimers();
    const stream = progressiveSseResponse('Partial answer', ' that arrives too late.');
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return stream.response;
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      renderWidget();
      typeQuestion('Will a stalled request release the form?');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(
        'Will a stalled request release the form?',
        { selector: 'p' }
      )).toBeTruthy();
      expect(screen.getByText('Partial answer')).toBeTruthy();
      const sessionSignal = fetchMock.mock.calls[0][1]?.signal as AbortSignal;
      const requestSignal = fetchMock.mock.calls[1][1]?.signal as AbortSignal;
      expect(sessionSignal).toBe(requestSignal);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(44_999);
      });
      expect(screen.getByRole('button', { name: 'Still working...' })).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(requestSignal.aborted).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('This is taking longer than expected.');
      expect(screen.queryByText(
        'Will a stalled request release the form?',
        { selector: 'p' }
      )).toBeNull();
      expect(screen.queryByText('Partial answer')).toBeNull();
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
        'Will a stalled request release the form?'
      );
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
      expect(requestSignal.aborted).toBe(true);
      expect(openSellerChoice().textContent).toContain('Will a stalled request release the form?');
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves a nonempty textarea edit rather than the submitted snapshot on timeout sign-in', async () => {
    vi.useFakeTimers();
    const pendingMessage = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return pendingMessage.promise;
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      renderWidget();
      typeQuestion('Original question before timeout');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Revised question after timeout' } });
      const choice = openSellerChoice();
      expect(choice.textContent).toContain('Revised question after timeout');
      expect(choice.textContent).not.toContain('Original question before timeout');
      expect(within(choice).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries with a new session after session creation itself reaches the deadline', async () => {
    vi.useFakeTimers();
    const stalledSession = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => stalledSession.promise)
      .mockResolvedValueOnce(response(200, { session_id: 'S2' }))
      .mockResolvedValueOnce(completedSseResponse('The retry completed.'));

    try {
      renderWidget();
      typeQuestion('Can I retry a stalled session creation?');
      const firstSignal = fetchMock.mock.calls[0][1]?.signal as AbortSignal;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(44_999);
      });
      expect(firstSignal.aborted).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(firstSignal.aborted).toBe(true);
      expect(screen.getByRole('alert').textContent).toContain(
        'This is taking longer than expected.'
      );

      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByText('The retry completed.')).toBeTruthy();
      expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
        SESSION_URL,
        SESSION_URL,
        MESSAGE_URL,
      ]);
      expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toMatchObject({
        session_id: 'S2',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts a successful anonymous response immediately before the overall deadline', async () => {
    vi.useFakeTimers();
    const stream = progressiveSseResponse('The listing is ', 'still available.');
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return stream.response;
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      renderWidget();
      typeQuestion('Is this still available?');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('The listing is')).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(44_999);
        stream.continue();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2);
      });

      expect(screen.getByText('The listing is still available.')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a cleared deadline from an ordinary error abort a retry', async () => {
    vi.useFakeTimers();
    const firstSession = deferred<Response>();
    const retrySession = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => firstSession.promise)
      .mockImplementationOnce(() => retrySession.promise)
      .mockResolvedValueOnce(completedSseResponse('The retry succeeded.'));

    try {
      renderWidget();
      typeQuestion('Can I retry safely?');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
        firstSession.resolve(response(500));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('alert').textContent).toContain(
        "allAI couldn’t check the public listing information right now."
      );

      fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(40_000);
      });

      expect(screen.getByRole('button', { name: 'Still working...' })).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        retrySession.resolve(response(200, { session_id: 'retry-session' }));
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_001);
      });

      expect(screen.getByText('The retry succeeded.')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the completed turn actionable through a later timeout', async () => {
    vi.useFakeTimers();
    const stalledStream = pendingSseResponse();
    let messageAttempt = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) {
        messageAttempt += 1;
        return messageAttempt === 1
          ? completedSseResponse('The first answer succeeded.')
          : stalledStream.response;
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      renderWidget();
      typeQuestion('First question');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('The first answer succeeded.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Ask the seller' })).toBeTruthy();

      typeQuestion('Second question');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });

      expect(screen.getByRole('alert').textContent).toContain(
        'This is taking longer than expected.'
      );
      expect(screen.getAllByRole('button', { name: 'Ask the seller' })).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets the anonymous wait state when a terminal error arrives after eight seconds', async () => {
    vi.useFakeTimers();
    const pendingSession = deferred<Response>();
    fetchMock.mockReturnValue(pendingSession.promise);

    try {
      renderWidget();
      typeQuestion('Is this still available?');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      expect(screen.getByRole('button', { name: 'Still working...' })).toBeTruthy();
      expect(screen.getByRole('status').textContent).not.toBe('');

      pendingSession.resolve(response(500));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByRole('alert').textContent).toContain(
        "allAI couldn’t check the public listing information right now."
      );
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe('');
      expect(screen.getByRole('status').className).toBe('sr-only');
      // Next's links schedule an idle visibility check in jsdom.
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['before', 7_999],
    ['after', 8_000],
  ])('cleans up without stale timers or state warnings when unmounted %s the wait fires', async (
    _timing,
    elapsed
  ) => {
    vi.useFakeTimers();
    const pendingSession = deferred<Response>();
    fetchMock.mockReturnValue(pendingSession.promise);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const view = renderWidget();
      typeQuestion('Will this request outlive the widget?');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(elapsed);
      });
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);

      pendingSession.resolve(response(500));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(vi.getTimerCount()).toBe(0);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      vi.useRealTimers();
    }
  });

  it('cancels and releases a pending SSE reader without stale updates on unmount', async () => {
    const stream = pendingSseResponse();
    const removeAbortListener = vi.spyOn(AbortSignal.prototype, 'removeEventListener');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === SESSION_URL) return response(200, { session_id: 'anon-session' });
      if (url === MESSAGE_URL) return stream.response;
      throw new Error(`Unexpected request: ${url}`);
    });

    try {
      const view = renderWidget();
      typeQuestion('Will the pending stream be cleaned up?');
      await waitFor(() => expect(stream.reader.read).toHaveBeenCalledTimes(1));
      const requestSignal = fetchMock.mock.calls[1][1]?.signal as AbortSignal;

      view.unmount();

      await waitFor(() => expect(stream.reader.releaseLock).toHaveBeenCalledTimes(1));
      expect(stream.reader.cancel).toHaveBeenCalledTimes(1);
      expect(requestSignal.aborted).toBe(true);
      expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      removeAbortListener.mockRestore();
      consoleError.mockRestore();
    }
  });

  it('drafts an evaluation in the reply and sends the edited text only on Reply', async () => {
    mocks.auth.isAuthenticated = true;
    mocks.createInquiry.mockResolvedValue({id: 'conversation-1', messages: [], status: 'auto_answered'});
    mocks.replyToConversation.mockResolvedValue({success: true, message_id: 'reply-1'});
    mocks.getConversation.mockRejectedValue(new Error('Refresh failed'));
    fetchMock.mockResolvedValueOnce(Response.json({detail: 'Preview unavailable'}, {status: 404}));
    render(<BuyerListingDisplay slug="weather-observations" evaluationEligible>
      <BuyerSamplePreview slug="weather-observations" listingId="listing-123" />
      <ListingInquiry listingId="listing-123" listingSlug="weather-observations" listingTitle="Weather" showSample />
      <EvaluationButton />
    </BuyerListingDisplay>);
    const evaluation = anonymousAllAIResources('en').evaluation;
    const button = await screen.findByRole('button', {name: evaluation.button});
    typeQuestion('Is this current?');
    const reply = await screen.findByPlaceholderText('Follow up...') as HTMLInputElement;
    fireEvent.click(button);
    expect(document.activeElement).toBe(reply);
    expect(reply.value).toBe(evaluation.draft);
    const edited = 'Can I try the hourly data?';
    fireEvent.change(reply, {target: {value: edited}});
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(reply);
    expect(reply.value).toBe(edited);
    expect(mocks.replyToConversation).not.toHaveBeenCalled();
    expect(mocks.createInquiry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', {name: 'Reply'}));
    await screen.findByRole('alert');
    expect(mocks.replyToConversation).toHaveBeenCalledExactlyOnceWith('conversation-1', edited, 'buyer');
  });

  it('keeps authenticated submission on the existing inquiry path and shows the conversation', async () => {
    const conversation: ConversationDetail = {
      id: 'conversation-1',
      listing_id: 'listing-123',
      listing_title: 'Weather Observations',
      buyer_id: 'buyer-1',
      seller_id: 'seller-1',
      status: 'auto_answered',
      last_message_at: '2026-08-05T10:00:00Z',
      unread_by_buyer: 0,
      unread_by_seller: 0,
      messages: [{
        id: 'message-1',
        conversation_id: 'conversation-1',
        role: 'buyer',
        content: 'Is this current?',
        created_at: '2026-08-05T10:00:00Z',
      }, {
        id: 'message-2',
        conversation_id: 'conversation-1',
        role: 'seller',
        content: '**Updated daily** &#38; <https://ai.market/listings/x>',
        created_at: '2026-08-05T10:00:00Z',
      }],
      created_at: '2026-08-05T10:00:00Z',
    };
    mocks.auth.isAuthenticated = true;
    mocks.createInquiry.mockResolvedValue(conversation);
    mocks.replyToConversation.mockResolvedValue({ success: true, message_id: 'reply-1' });
    mocks.getConversation.mockRejectedValue(new Error('Refresh failed'));

    renderWidget();
    typeQuestion('Is this current?');

    await waitFor(() => {
      expect(mocks.createInquiry).toHaveBeenCalledWith('listing-123', 'Is this current?', true, expect.any(AbortSignal));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await screen.findByRole('heading', { name: 'Your Inquiry' });
    const sellerReply = '**Updated daily** &#38; <https://ai.market/listings/x>';
    expect(screen.getByText(sellerReply).textContent).toBe(sellerReply);
    const reply = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(reply, { target: { value: 'How often is it updated?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    await screen.findByRole('alert');
    expect(reply.disabled).toBe(true);
  });

  it('keeps an authenticated mediation rejection visible after submission ends', async () => {
    mocks.auth.isAuthenticated = true;
    const error = new AxiosError('Message rejected');
    error.response = {
      status: 422,
      data: { detail: 'Message held for review. Please revise.' },
    } as typeof error.response;
    mocks.createInquiry.mockRejectedValue(error);

    renderWidget();
    typeQuestion('Please contact me at 555-0100.');

    expect((await screen.findByRole('alert')).textContent).toContain(
      "Please revise your message before sending it again."
    );
    expect(screen.getByRole('button', { name: 'Send to seller' })).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Please contact me at 555-0100.'
    );
  });

  it('uses a safe fallback for structured validation details', async () => {
    mocks.auth.isAuthenticated = true;
    const error = new AxiosError('Validation failed');
    error.response = {
      status: 422,
      data: {
        detail: [{
          loc: ['body', 'listing_id'],
          msg: 'Input should be a valid UUID',
          type: 'uuid_parsing',
        }],
      },
    } as typeof error.response;
    mocks.createInquiry.mockRejectedValue(error);

    renderWidget();
    typeQuestion('What time zone is used?');

    expect((await screen.findByRole('alert')).textContent).toContain(
      "We couldn't send your question. Try sending it again."
    );
    expect(screen.getByRole('button', { name: 'Send to seller' })).toBeTruthy();
  });

  it('asks for revision before exposing a seller send for a short draft', () => {
    mocks.auth.isAuthenticated = true;
    renderWidget();
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'CSV only?' } });
    expect(screen.getByText(/Use at least 10 characters/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'CSV only?!' } });
    expect(screen.getByRole('button', { name: 'Send to seller' })).toBeTruthy();
  });

  it('shows public information and seller handoff instead of a raw answer error', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { session_id: 'anon-session' }))
      .mockRejectedValueOnce(new Error('Private request error details'));

    renderWidget({ schemaHref: '#listing-schema', documentationHref: '#technical-documentation', sampleHref: '#listing-sample-files' });
    typeQuestion('Please do not lose this question');

    const fallback = await screen.findByRole('alert');
    expect(fallback.textContent).toContain('allAI couldn’t check the public listing information right now.');
    expect(fallback.textContent).not.toMatch(/Private request error details|Try a narrower question/);
    expect(within(fallback).getByRole('link', { name: 'View field names and types' }).getAttribute('href')).toBe('#listing-schema');
    expect(within(fallback).getByRole('link', { name: 'View public documentation' }).getAttribute('href')).toBe('#technical-documentation');
    expect(within(fallback).getByRole('link', { name: 'View the public sample' }).getAttribute('href')).toBe('#listing-sample-files');
    expect(within(openSellerChoice()).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Please do not lose this question'
    );
    expect(screen.queryByText('Want to contact the seller?')).toBeNull();
    expect(mocks.createInquiry).not.toHaveBeenCalled();
  });
});

it.each([
 ['Listing is not published', "This listing isn't available for questions right now. Browse similar data.", true],
 ['Cannot inquire about your own listing', "This is your own listing, so you can't send it a question.", false],
])('guides an authenticated question refused with %s', async (detail, message, browse) => {
 mocks.auth.isAuthenticated = true;
 const error = new AxiosError('refused');
 error.response = {status:400, data:{detail}} as typeof error.response;
 mocks.createInquiry.mockRejectedValue(error);
 renderWidget();
 typeQuestion('Is this listing current?');
 expect((await screen.findByRole('alert')).textContent).toBe(message);
 const link = screen.queryByRole('link', {name:'Browse similar data.'});
 expect(link?.getAttribute('href')).toBe(browse ? '/find-data' : undefined);
});
