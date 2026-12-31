// @vitest-environment jsdom

import { StrictMode } from 'react';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import type { OwnedRequest } from '@/api/client';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import { MAX_CHECKPOINT_BYTES, openCheckpoint, type CheckpointOptions } from '@/lib/continuity/checkpoint';
import { beginListingSellerLogin, completeListingSellerAuth, stageListingSellerDraft } from '@/lib/continuity/listing-seller-draft';
import { ListingContinuity, type ListingAdmission } from '@/lib/continuity/listing';
import { LISTING_TURN_TIMEOUT_MS } from '@/lib/continuity/listing-admission-http';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import BuyerListingDisplay from './listings/BuyerListingDisplay';
import BuyerAtAGlance, { BuyerSamplePreview } from './listings/BuyerAtAGlance';
import { EvaluationButton, ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import type { User } from '@/types';
import InquiryWidget from './InquiryWidget';

const conversations = vi.hoisted(() => ({ createInquiry: vi.fn(), getConversation: vi.fn(), replyToConversation: vi.fn() }));
vi.mock('@/api/conversations', () => conversations);

function auth(accountId: string | null, token = accountId ? 'synthetic-token' : null) {
  useAuthStore.setState({
    user: accountId ? { id: accountId } as User : null, token, isAuthenticated: Boolean(accountId), hydrated: true,
  });
}

function fixture(accountId: string | null = null) {
  const scope = {
    kind: 'listing', resourceId: 'listing-a', destination: '/listings/alpha',
    visitId: 'visit', generation: 'visit-generation', flowId: 'flow',
  } as const;
  const credential = 'a7'.repeat(32);
  const key = new Uint8Array(32).fill(17);
  const grant = {
    status: 'active', scope, credential, accountId, sessionGeneration: 'session-one',
    startedAt: Date.now(), expiresAt: Date.now() + 60_000, minimumRevision: 0,
  } as const;
  const authorization = vi.fn<CheckpointOptions['authorization']>(() => grant);
  const storage = {
    getItem: vi.fn((name: string) => sessionStorage.getItem(name)),
    setItem: vi.fn((name: string, value: string) => sessionStorage.setItem(name, value)),
    removeItem: vi.fn((name: string) => sessionStorage.removeItem(name)),
  };
  const options = { scope, authorization, storage };
  const streamQuestion = vi.fn<ListingAdmission['streamQuestion']>();
  const admission: ListingAdmission = { options, credential, key, streamQuestion, authOwner: authSessionOwner(), operation: 'start' };
  const restore = (): ListingAdmission => ({ ...admission, operation: 'restore', authOwner: authSessionOwner() });
  const snapshot = () => {
    const opened = openCheckpoint(options, 'restore', credential, key);
    if (opened.status !== 'ready') throw new Error(opened.status);
    const read = opened.checkpoint.read();
    opened.checkpoint.release();
    if (read.status !== 'active' || read.snapshot.kind !== 'listing') throw new Error(read.status);
    return read.snapshot;
  };
  return { admission, restore, snapshot, grant, authorization, storage, streamQuestion, slot: 'ai-market:continuity:flow' };
}

function qualifiedFixture(accountId: string | null = null) {
  const f = fixture(accountId);
  const clock = vi.fn<NonNullable<ListingAdmission['qualifiedClock']>>(deadline => Date.now() >= deadline ? 'expired' : 'active');
  const missPostCommit = () => {
    f.storage.setItem.mockImplementationOnce((name, value) => {
      sessionStorage.setItem(name, value);
      clock.mockReturnValueOnce('uncertain');
    });
  };
  const timing = { qualifiedClock: clock, qualifiedSampleRemaining: () => 60_000 };
  const admission = { ...f.admission, ...timing };
  return { ...f, clock, admission, missPostCommit, restore: () => ({ ...f.restore(), ...timing }) };
}

function widget(admission: ListingAdmission | null | undefined, listingId = 'listing-a', listingSlug = 'alpha') {
  return (
    <ListingContinuity.Provider value={admission}>
      <InquiryWidget listingId={listingId} listingSlug={listingSlug} listingTitle="Synthetic listing" />
    </ListingContinuity.Provider>
  );
}

function stream(closeOnTerminal = true) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start: value => { controller = value; }, cancel });
  const chunk = (value: string) => controller.enqueue(new TextEncoder().encode(value));
  const event = (name: string, payload: object) => {
    chunk(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    if (closeOnTerminal && (name === 'done' || name === 'safe_failure')) controller.close();
  };
  return { body, event, chunk, cancel, close: () => controller.close() };
}

const question = () => (screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value;
const edit = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value } });
const ask = () => fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
const settle = () => act(async () => {});
const backendAnswer = (text: string) => ({
  type: 'answer', outcome: 'answer', text, locale: 'en', source_revision_set: 'a'.repeat(64), next_step: null,
});
const backendUsage = {
  token_usage: {
    input_tokens: 103, cache_write_tokens: 0, cache_read_tokens: 0, output_tokens: 42, model: 'synthetic', estimated_cost_usd: 0,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  auth(null);
  window.history.replaceState(null, '', '/listings/alpha');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  expect(conversations.getConversation).not.toHaveBeenCalled();
  expect(conversations.replyToConversation).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('uses the sealed question editor and its existing draft when asking about an evaluation', async () => {
  const f = fixture();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({detail: 'Preview unavailable'}, {status: 404}));
  render(<BuyerListingDisplay slug="alpha" evaluationEligible>
    {widget(f.admission)}
    <BuyerSamplePreview slug="alpha" listingId="listing-a" />
    <EvaluationButton />
  </BuyerListingDisplay>);
  const button = await screen.findByRole('button', {name: 'Ask about an evaluation'});
  fireEvent.click(button);
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
  expect(f.snapshot().draft.question).toBe(anonymousAllAIResources('en').evaluation.draft);
  edit('My own question');
  fireEvent.click(button);
  expect(f.snapshot().draft.question).toBe('My own question');
  expect(f.streamQuestion).not.toHaveBeenCalled();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.mocked(fetch).mockClear();
});

it.each(['expired', 'unavailable'])('withdraws the evaluation invitation while %s and restores it on admission', async state => {
  const f = qualifiedFixture();
  const evaluation = anonymousAllAIResources('en').evaluation;
  const button = () => screen.queryByRole('button', {name: evaluation.button});
  const listing = (admission: ListingAdmission | null) => <BuyerListingDisplay slug="alpha" evaluationEligible>
    {widget(admission)}
    <BuyerAtAGlance slug="alpha" includeSample={false} />
    <BuyerSamplePreview slug="alpha" listingId="listing-a" />
    <EvaluationButton />
  </BuyerListingDisplay>;
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({detail: 'Preview unavailable'}, {status: 404}));
  const view = render(listing(state === 'expired' ? f.admission : null));
  await screen.findByText(/^No public sample\./);
  vi.mocked(fetch).mockClear();
  if (state === 'expired') {
    expect(button()).toBeTruthy();
    edit('My unsent question');
    f.clock.mockReturnValue('expired');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({detail: 'Preview unavailable'}, {status: 404}));
    await act(async () => { fireEvent.focus(window); });
    vi.mocked(fetch).mockClear();
  }
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(true);
  expect(button()).toBeNull();
  expect(screen.queryByText(evaluation.notice)).toBeNull();
  expect(screen.getByText('No public sample.')).toBeTruthy();

  view.rerender(listing(fixture().admission));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(false);
  expect(screen.getByText(evaluation.notice)).toBeTruthy();
  fireEvent.click(button()!);
  expect(question()).toBe(evaluation.draft);
});

describe('qualified mounted Listing', () => {
  it('adopts the same seal after missed start, edit, terminal and question recovery samples', async () => {
    const f = qualifiedFixture();
    f.missPostCommit();
    render(widget(f.admission));
    f.missPostCommit();
    edit('Sealed question');
    expect(question()).toBe('Sealed question');
    const reply = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: reply.body });
    ask();
    f.missPostCommit();
    await act(async () => reply.event('safe_failure', { outcome: 'retrieval_unavailable' }));
    expect(f.snapshot().turns[0].result).toEqual({ kind: 'fallback', outcome: 'retrieval_unavailable' });
    expect(screen.queryByRole('button', { name: 'Retry saving result' })).toBeNull();
    f.missPostCommit();
    fireEvent.click(screen.getByRole('button', { name: 'Use this question' }));
    expect(question()).toBe('Sealed question');
    expect(f.snapshot().draft.question).toBe(question());
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it('adopts a committed begin-turn as interrupted without dispatch and reconciles an interrupt write', async () => {
    const f = qualifiedFixture();
    render(widget(f.admission));
    edit('Question before dispatch');
    f.missPostCommit();
    ask();
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(f.snapshot().turns[0].result.kind).toBe('interrupted');
    expect(screen.getByRole('button', { name: 'Use this question' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use this question' }));
    f.streamQuestion.mockResolvedValueOnce({ interrupted: true });
    ask();
    f.missPostCommit();
    await settle();
    expect(f.snapshot().turns.at(-1)?.result.kind).toBe('interrupted');
    expect(screen.queryByRole('button', { name: 'Retry saving result' })).toBeNull();
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('binds the exact anonymous seal with post-bind clock loss persistent=%s', persistent => {
    const f = qualifiedFixture();
    const view = render(widget(f.admission));
    edit('Draft at handoff');
    act(() => auth('buyer-a'));
    f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'bound' });
    if (persistent) {
      f.storage.setItem.mockImplementationOnce((name, value) => {
        sessionStorage.setItem(name, value);
        f.clock.mockReturnValue('uncertain');
      });
    } else f.missPostCommit();
    view.rerender(widget(f.restore()));
    expect(question()).toBe(persistent ? '' : 'Draft at handoff');
    expect(f.snapshot()).toMatchObject({ accountId: 'buyer-a', revision: 2, draft: { question: 'Draft at handoff' } });
    expect(f.streamQuestion).not.toHaveBeenCalled();
    if (persistent) {
      f.clock.mockReturnValue('active');
      fireEvent.focus(window);
      expect(question()).toBe('');
      view.rerender(widget(f.restore()));
      expect(question()).toBe('Draft at handoff');
    }
    act(() => auth('buyer-b'));
    f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-b', sessionGeneration: 'other' });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
  });

  it('withholds on clock loss, regains the sealed draft, and never regains active access after expiry', () => {
    const f = qualifiedFixture();
    render(widget(f.admission));
    edit('Copy across clock observations');
    const seal = sessionStorage.getItem(f.slot);
    f.clock.mockReturnValue('uncertain');
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBe(seal);
    f.clock.mockReturnValue('active');
    fireEvent.focus(window);
    expect(question()).toBe('Copy across clock observations');
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe('Copy across clock observations');
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    f.clock.mockReturnValue('active');
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe('Copy across clock observations');
    f.authorization.mockReturnValue({ status: 'revoked' });
    fireEvent.focus(window);
    expect(question()).toBe('');
  });

  it.each(['route', 'account', 'admission'] as const)('drops a copy-only draft when the %s changes', boundary => {
    const f = qualifiedFixture();
    const view = render(widget(f.admission));
    edit('Only the original live widget can copy');
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe('Only the original live widget can copy');
    if (boundary === 'route') {
      window.history.replaceState(null, '', '/listings/elsewhere');
      fireEvent.popState(window);
      window.history.replaceState(null, '', '/listings/alpha');
    } else if (boundary === 'account') {
      act(() => auth('other-account'));
      act(() => auth(null));
    } else {
      view.rerender(widget(f.restore()));
    }
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    expect(sessionStorage.getItem(f.slot)).toBeNull();
  });

  it('aborts a seller request at cutoff and keeps delivery uncertainty beside neutral copy text', async () => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    let acknowledge!: (value: { id: string }) => void;
    conversations.createInquiry.mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    render(widget(f.admission));
    edit('Question dispatched to seller');
    fireEvent.click(screen.getByRole('button', { name: anonymousAllAIResources('en').listingRecovery.sendSeller }));
    const signal = conversations.createInquiry.mock.calls[0][3] as AbortSignal;
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(signal.aborted).toBe(true);
    expect(question()).toBe('Question dispatched to seller');
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeTruthy();
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.sellerUnconfirmed)).toBeTruthy();
    // The only action is copying the customer's own visible text; nothing that sends, retries or links away.
    expect(screen.getAllByRole('button').map(button => button.textContent))
      .toEqual([anonymousAllAIResources('en').listingRecovery.copyOwnQuestion]);
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => acknowledge({ id: 'late-inquiry' }));
    expect(question()).toBe('Question dispatched to seller');
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.sellerUnconfirmed)).toBeTruthy();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeNull();
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    expect(conversations.createInquiry).toHaveBeenCalledTimes(1);
  });

  it('adopts the draft clear after a confirmed seller send despite a missed post-commit sample', async () => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    conversations.createInquiry.mockResolvedValueOnce({ id: 'confirmed-inquiry' });
    render(widget(f.admission));
    edit('Question sent to seller');
    f.missPostCommit();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: anonymousAllAIResources('en').listingRecovery.sendSeller })));
    expect(question()).toBe('');
    expect(f.snapshot().draft.question).toBe('');
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeTruthy();
  });

  it.each(['draft', 'recovered turn'] as const)('handles a current %s acknowledgement whose first clock read is expired', async source => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    const exact = 'Confirmed question at cutoff';
    let acknowledge!: (value: { id: string }) => void;
    conversations.createInquiry.mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    render(widget(f.admission));
    edit(exact);
    if (source === 'recovered turn') {
      f.streamQuestion.mockResolvedValueOnce({ outcome: 'retrieval_unavailable' });
      ask();
      await settle();
      const turn = within(screen.getByRole('listitem'));
      fireEvent.click(turn.getByRole('button', { name: 'Use this question' }));
      fireEvent.click(turn.getByRole('button', { name: 'Send to seller' }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: anonymousAllAIResources('en').listingRecovery.sendSeller }));
    }
    expect(conversations.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-a', exact, true, expect.any(AbortSignal));
    const signal = conversations.createInquiry.mock.calls[0][3] as AbortSignal;
    f.storage.setItem.mockClear();
    f.clock.mockClear().mockReturnValue('expired');
    await act(async () => acknowledge({ id: 'confirmed-at-cutoff' }));
    expect(f.clock.mock.results[0]?.value).toBe('expired');
    expect(signal.aborted).toBe(false);
    expect(question()).toBe('');
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeNull();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerUnconfirmed)).toBeNull();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeNull();
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(f.slot)).toBeNull();
  });

  it('says the session ended with nothing to copy when no unsent question is left at expiry', async () => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    render(widget(f.admission));
    expect(question()).toBe('');
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.qaEnded)).toBeTruthy();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps a newer revision of the same question when acknowledgement first observes expiry', async () => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    const exact = 'Question edited again while pending';
    let acknowledge!: (value: { id: string }) => void;
    conversations.createInquiry.mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    render(widget(f.admission));
    edit(exact);
    f.streamQuestion.mockResolvedValueOnce({ outcome: 'retrieval_unavailable' });
    ask();
    await settle();
    const turn = within(screen.getByRole('listitem'));
    fireEvent.click(turn.getByRole('button', { name: 'Use this question' }));
    fireEvent.click(turn.getByRole('button', { name: 'Send to seller' }));
    edit('An intervening edit');
    edit(exact);
    f.storage.setItem.mockClear();
    f.clock.mockReturnValue('expired');
    await act(async () => acknowledge({ id: 'confirmed-at-cutoff' }));
    expect(question()).toBe(exact);
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeTruthy();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerUnconfirmed)).toBeNull();
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeNull();
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });

  it('ignores a stale acknowledgement after the reader is replaced', async () => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    const exact = 'Draft kept by the replacement reader';
    let acknowledge!: (value: { id: string }) => void;
    conversations.createInquiry.mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    const view = render(widget(f.admission));
    edit(exact);
    fireEvent.click(screen.getByRole('button', { name: anonymousAllAIResources('en').listingRecovery.sendSeller }));
    view.rerender(widget(f.restore()));
    expect((conversations.createInquiry.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    const seal = sessionStorage.getItem(f.slot);
    f.clock.mockClear();
    await act(async () => acknowledge({ id: 'stale-inquiry' }));
    expect(f.clock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(f.slot)).toBe(seal);
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeNull();
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe(exact);
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeTruthy();
  });

  it.each([
    { outcome: 'failed', newerDraft: '' },
    { outcome: 'failed', newerDraft: 'Independent edit during the send' },
    { outcome: 'fallback', newerDraft: '' },
    { outcome: 'fallback', newerDraft: 'Independent edit during the send' },
  ] as const)('handles acknowledgement and expiry for a recovered $outcome turn with newer draft "$newerDraft"', async ({ outcome, newerDraft }) => {
    auth('buyer-a');
    const f = qualifiedFixture('buyer-a');
    const exact = 'An eligible recovered seller question';
    if (outcome === 'failed') f.streamQuestion.mockRejectedValueOnce(new Error('Transport failed'));
    else f.streamQuestion.mockResolvedValueOnce({ outcome: 'retrieval_unavailable' });
    let acknowledge!: (value: { id: string }) => void;
    conversations.createInquiry.mockReturnValueOnce(new Promise(resolve => { acknowledge = resolve; }));
    render(widget(f.admission));
    edit(exact);
    ask();
    await settle();
    expect(f.snapshot().turns[0].result.kind).toBe(outcome);

    const turn = screen.getByRole('listitem');
    fireEvent.click(within(turn).getByRole('button', { name: 'Use this question' }));
    expect(question()).toBe(exact);
    fireEvent.click(within(turn).getByRole('button', { name: 'Send to seller' }));
    expect(conversations.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-a', exact, true, expect.any(AbortSignal));
    if (newerDraft) edit(newerDraft);
    await act(async () => acknowledge({ id: 'acknowledged-recovered-question' }));
    expect(question()).toBe(newerDraft);
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.sellerSent)).toBeTruthy();

    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(question()).toBe(newerDraft);
    expect(Boolean(screen.queryByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft))).toBe(Boolean(newerDraft));
    expect(screen.queryByRole('list')).toBeNull();
    // Own text visible: exactly one copy action. No text: exactly the link to the listing's public details.
    expect(screen.queryAllByRole('button').map(button => button.textContent))
      .toEqual(newerDraft ? [anonymousAllAIResources('en').listingRecovery.copyOwnQuestion] : []);
    expect(screen.queryAllByRole('link').map(link => link.getAttribute('href'))).toEqual(newerDraft ? [] : ['#listing-details']);
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    expect(conversations.createInquiry).toHaveBeenCalledTimes(1);
  });

  it('does not expose the legacy clock draft at expiry', () => {
    vi.useFakeTimers();
    const f = fixture();
    render(widget(f.admission));
    edit('Legacy sealed draft');
    act(() => vi.advanceTimersByTime(60_000));
    expect(question()).toBe('');
    expect(screen.queryByText(anonymousAllAIResources('en').listingRecovery.qaEndedWithDraft)).toBeNull();
  });
});

describe('admitted listing Q&A through InquiryWidget', () => {
  it('withholds legacy input before the provider supplies an admission', () => {
    sessionStorage.setItem('inquiry_draft_listing-a', 'Legacy input');
    render(widget(null));
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    expect(sessionStorage.getItem('inquiry_draft_listing-a')).toBe('Legacy input');
  });

  it('restores on StrictMode effect remount and withholds legacy input when the provider value is withdrawn', () => {
    const f = fixture();
    sessionStorage.setItem('inquiry_draft_listing-a', 'Legacy input');
    const view = render(<StrictMode>{widget(f.admission)}</StrictMode>);
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(screen.getByText(anonymousAllAIResources('en').listingRecovery.sellerGuidance)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /contact the seller/i })).toBeNull();
    edit('Sealed input');
    const raw = sessionStorage.getItem(f.slot);
    view.rerender(<StrictMode>{widget(undefined)}</StrictMode>);
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    expect(sessionStorage.getItem(f.slot)).toBe(raw);
    expect(sessionStorage.getItem('inquiry_draft_listing-a')).toBe('Legacy input');
    expect(f.streamQuestion).not.toHaveBeenCalled();
  });

  it('seals exact edits and terminal answers for immediate replacement and bypasses the legacy draft', async () => {
    const f = fixture();
    sessionStorage.setItem('inquiry_draft_listing-a', 'Unrelated legacy draft');
    let view = render(widget(f.admission));
    expect(question()).toBe('');
    edit('  Exact question 🧪\n ');
    view.unmount();
    view = render(widget(f.restore()));
    expect(question()).toBe('  Exact question 🧪\n ');

    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    ask();
    expect(f.streamQuestion).toHaveBeenCalledWith('Exact question 🧪', 'en', expect.any(AbortSignal));
    edit('Independent draft');
    await act(async () => {
      s.event('progress', { type: 'progress', stage: 'working' });
      s.event('answer', backendAnswer('Completed answer 📚'));
    });
    expect(screen.queryByText('Completed answer 📚')).toBeNull();
    const before = f.snapshot();
    expect(before).toMatchObject({
      draftRevision: 3, draft: { question: 'Independent draft' },
      turns: [{ ordinal: 1, question: '  Exact question 🧪\n ', result: { kind: 'interrupted' } }],
    });
    await act(async () => {
      s.event('usage', backendUsage);
      s.event('done', { elapsed_ms: 132, outcome: 'answer' });
    });
    view.unmount();
    render(widget(f.restore()));
    expect(screen.getByText('Completed answer 📚')).toBeTruthy();
    expect(question()).toBe('Independent draft');
    expect(f.snapshot()).toMatchObject({
      revision: before.revision + 1, draftRevision: before.draftRevision,
      turns: [{ result: { kind: 'answered', answer: 'Completed answer 📚' } }],
    });
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(f.slot)).not.toMatch(/Exact question|Completed answer|Independent draft/);
    expect(sessionStorage.getItem('inquiry_draft_listing-a')).toBe('Unrelated legacy draft');
  });

  it.each(['answer_unverified', 'answer', 'EOF'] as const)(
    'withholds a superseded answer after a feedback error followed by %s',
    async outcome => {
      const f = fixture();
      const view = render(widget(f.admission));
      const s = stream();
      f.streamQuestion.mockResolvedValueOnce({ body: s.body });
      edit('Feedback question');
      ask();
      await act(async () => {
        s.event('answer', backendAnswer('Superseded answer'));
        s.event('error', { error: 'We could not confirm your feedback was saved. Please try again later or contact support.' });
      });
      expect(screen.queryByText('Superseded answer')).toBeNull();
      expect(screen.queryByText(/confirm your feedback/)).toBeNull();
      expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(false);
      await act(async () => {
        s.event('usage', backendUsage);
        if (outcome === 'EOF') s.close();
        else s.event('done', { elapsed_ms: 132, outcome });
      });
      expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(true);
      view.unmount();
      render(widget(f.restore()));
      const corrected = outcome === 'answer_unverified';
      expect(f.snapshot().turns[0].result).toEqual(corrected
        ? { kind: 'fallback', outcome } : { kind: 'failed' });
      const resources = anonymousAllAIResources('en');
      expect(screen.getByText(corrected ? resources.listingRecovery.noAnswer : resources.listingRecovery.retrievalUnavailable))
        .toBeTruthy();
      expect(screen.queryByText('Superseded answer')).toBeNull();
    },
  );

  it('persists a typed pre-stream refusal and keeps the independent draft', async () => {
    const f = fixture();
    const view = render(widget(f.admission));
    f.streamQuestion.mockResolvedValueOnce({ outcome: 'message_too_long' });
    edit('  Exact refused input 🧪  ');
    ask();
    edit('Unsent next input');
    await settle();
    view.unmount();
    render(widget(f.restore()));
    expect(f.snapshot().turns).toEqual([{
      ordinal: 1, question: '  Exact refused input 🧪  ', result: { kind: 'fallback', outcome: 'message_too_long' },
    }]);
    expect(screen.getByText(anonymousAllAIResources('en').safeOutcomes.message_too_long)).toBeTruthy();
    expect(question()).toBe('Unsent next input');
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'done', payload: { outcome: 'no_matches' }, result: { kind: 'fallback', outcome: 'no_matches' } },
    { name: 'done', payload: { outcome: 'unknown' }, result: { kind: 'failed' } },
    { name: 'error', payload: { error: 'Opaque server error' }, result: { kind: 'failed' } },
  ])('seals $name $payload as $result.kind', async ({ name, payload, result }) => {
    const f = fixture();
    render(widget(f.admission));
    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    edit('Question for terminal event');
    ask();
    await act(async () => {
      s.event(name, payload);
      if (name === 'error') s.close();
    });
    expect(f.snapshot().turns[0].result).toEqual(result);
    expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(true);
    expect(screen.queryByText('Opaque server error')).toBeNull();
  });

  it('interrupts a stalled stream at the 45 second deadline and retains the unsent draft', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const view = render(widget(f.admission));
    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    edit('Question with a deadline');
    ask();
    await act(async () => s.event('answer', backendAnswer('Provisional answer')));
    edit('Still unsent');
    const signal = f.streamQuestion.mock.calls[0][2];
    await act(async () => vi.advanceTimersByTimeAsync(44_999));
    expect(signal.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(signal.aborted).toBe(true);
    expect(s.cancel).toHaveBeenCalledTimes(1);
    view.unmount();
    render(widget(f.restore()));
    expect(f.snapshot().turns[0].result).toEqual({ kind: 'interrupted' });
    expect(screen.queryByText('Provisional answer')).toBeNull();
    expect(question()).toBe('Still unsent');
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it('restores a pending turn as interrupted and fences a late stream across immediate replacement', async () => {
    const f = fixture();
    let late!: (body: ReadableStream<Uint8Array>) => void;
    f.streamQuestion.mockReturnValueOnce(new Promise(resolve => { late = body => resolve({ body }); }));
    const view = render(widget(f.admission));
    edit('Interrupted exact input  ');
    ask();
    edit('Independent new input');
    const raw = sessionStorage.getItem(f.slot);
    view.unmount();
    render(widget(f.restore()));
    expect(question()).toBe('Independent new input');
    expect(screen.getByText('allAI did not finish answering this question.')).toBeTruthy();
    expect(sessionStorage.getItem(f.slot)).toBe(raw);
    const s = stream();
    await act(async () => {
      s.event('answer', { text: 'Late answer' });
      s.event('done', { outcome: 'answer' });
      late(s.body);
    });
    expect(s.cancel).toHaveBeenCalled();
    expect(screen.queryByText('Late answer')).toBeNull();
    expect(sessionStorage.getItem(f.slot)).toBe(raw);
    fireEvent.click(screen.getByRole('button', { name: 'Use this question' }));
    expect(question()).toBe('Interrupted exact input  ');
    expect(f.snapshot().draftRevision).toBe(4);
  });

  it('keeps failed, fallback and truncated turns ordered with explicit recovery and fresh retries', async () => {
    const f = fixture();
    const view = render(widget(f.admission));
    f.streamQuestion.mockRejectedValueOnce(new Error('Transient error'));
    edit('First question');
    ask();
    await settle();
    const safe = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: safe.body });
    edit('Second question');
    ask();
    edit('Keep this draft');
    await act(async () => safe.event('safe_failure', {
      type: 'safe_failure', outcome: 'no_matches', locale: 'en', message: 'Opaque server copy', text: 'Opaque server copy',
    }));
    expect(question()).toBe('Keep this draft');
    expect(screen.queryByText('Opaque server copy')).toBeNull();
    const truncated = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: truncated.body });
    ask();
    await act(async () => {
      truncated.event('delta', { text: 'Unfinished output' });
      truncated.close();
    });
    view.unmount();
    render(widget(f.restore()));
    const history = within(screen.getByRole('list', { name: 'Private listing Q&A' }));
    expect(history.getAllByRole('listitem').map(item => item.querySelector('p')?.textContent))
      .toEqual(['First question', 'Second question', 'Keep this draft']);
    expect(history.getByText(anonymousAllAIResources('en').listingRecovery.noAnswer)).toBeTruthy();
    expect(history.queryByText('Unfinished output')).toBeNull();
    expect(f.snapshot().turns.map(turn => turn.result)).toEqual([
      { kind: 'failed' }, { kind: 'fallback', outcome: 'no_matches' }, { kind: 'interrupted' },
    ]);
  });

  it('withholds rejected edits and terminal results and can retry a seal without resending', async () => {
    const f = fixture();
    const view = render(widget(f.admission));
    const quota = () => { throw new DOMException('Quota', 'QuotaExceededError'); };
    edit('Accepted input');
    let before = sessionStorage.getItem(f.slot);
    f.storage.setItem.mockImplementationOnce(quota);
    edit('Rejected input');
    expect(question()).toBe('Accepted input');
    expect(sessionStorage.getItem(f.slot)).toBe(before);
    f.storage.setItem.mockImplementationOnce(quota);
    ask();
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(f.slot)).toBe(before);

    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    ask();
    edit('New draft');
    before = sessionStorage.getItem(f.slot);
    f.storage.setItem.mockImplementationOnce(quota);
    await act(async () => {
      s.event('answer', { text: 'Unsaved answer' });
      s.event('done', { outcome: 'answer' });
    });
    expect(screen.queryByText('Unsaved answer')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(sessionStorage.getItem(f.slot)).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Retry saving result' }));
    view.unmount();
    render(widget(f.restore()));
    expect(screen.getByText('Unsaved answer')).toBeTruthy();
    expect(question()).toBe('New draft');
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it('restores twenty large Unicode turns and rejects overflow without eviction', async () => {
    const f = fixture();
    const view = render(widget(f.admission));
    const questions = [];
    for (let ordinal = 1; ordinal <= 20; ordinal++) {
      const input = `${ordinal}:${'💬'.repeat(3997)}`;
      questions.push(input);
      const s = stream();
      f.streamQuestion.mockResolvedValueOnce({ body: s.body });
      edit(input);
      ask();
      await act(async () => {
        s.event('answer', { text: `${ordinal}:${'📚'.repeat(4096)}` });
        s.event('done', { outcome: 'answer' });
      });
    }
    edit('Exact final draft');
    const before = sessionStorage.getItem(f.slot);
    edit('文'.repeat(MAX_CHECKPOINT_BYTES));
    expect(question()).toBe('Exact final draft');
    expect(sessionStorage.getItem(f.slot)).toBe(before);
    view.unmount();
    render(widget(f.restore()));
    expect(f.snapshot().turns.map(turn => turn.question)).toEqual(questions);
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    expect(question()).toBe('Exact final draft');
  });

  it.each(['completed', 'pending', 'interrupted'] as const)(
    'binds and immediately remounts the largest anonymous snapshot with a %s last turn',
    async lastTurn => {
      vi.useFakeTimers();
      const f = fixture();
      const view = render(widget(f.admission));
      const firstQuestion = '  Exact first question 📚\n ';
      const firstAnswer = 'Verified answer 文';
      const s = stream();
      f.streamQuestion.mockResolvedValueOnce({ body: s.body });
      edit(firstQuestion);
      ask();
      await act(async () => {
        s.event('answer', backendAnswer(firstAnswer));
        s.event('done', { elapsed_ms: 132, outcome: 'answer' });
      });

      const turns: ReturnType<typeof f.snapshot>['turns'] = [
        { ordinal: 1, question: firstQuestion, result: { kind: 'answered', answer: firstAnswer } },
      ];
      if (lastTurn === 'completed') {
        for (let i = 0; i < 5; i++) edit(`Scratch draft ${i}`);
      } else {
        for (let i = 0; i < 3; i++) edit(`Scratch draft ${i}`);
        const secondQuestion = '  Exact second question 🧪\n ';
        const stalled = stream();
        f.streamQuestion.mockResolvedValueOnce({ body: stalled.body });
        edit(secondQuestion);
        ask();
        await settle();
        turns.push({ ordinal: 2, question: secondQuestion, result: { kind: 'interrupted' }, privateReply: true });
      }

      const before = f.snapshot();
      const accountId = '98bd6e47-b87a-4914-8dd1-80c03f898e1a';
      const expected = {
        ...before, accountId, turns, revision: lastTurn === 'interrupted' ? 11 : 10,
        draftRevision: before.draftRevision + 1,
        draft: { question: '  🧪 文 " \\ \n ' },
      };
      expect(before.revision).toBe(8);
      const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
      expected.draft.question += '文'.repeat(Math.floor((MAX_CHECKPOINT_BYTES - jsonBytes(expected)) / 3));
      expected.draft.question += 'x'.repeat(MAX_CHECKPOINT_BYTES - jsonBytes(expected));
      expect(jsonBytes(expected)).toBe(MAX_CHECKPOINT_BYTES);

      const beforeRaw = sessionStorage.getItem(f.slot);
      edit(expected.draft.question + 'x');
      expect(question()).toBe(before.draft.question);
      expect(f.snapshot()).toEqual(before);
      expect(sessionStorage.getItem(f.slot)).toBe(beforeRaw);

      edit(expected.draft.question);
      expect(question()).toBe(expected.draft.question);
      const accepted = f.snapshot();
      const raw = sessionStorage.getItem(f.slot);
      const writes = f.storage.setItem.mock.calls.length;
      edit(expected.draft.question + '文');
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(question()).toBe(expected.draft.question);
      expect(f.snapshot()).toEqual(accepted);
      expect(f.storage.setItem).toHaveBeenCalledTimes(writes);
      expect(sessionStorage.getItem(f.slot)).toBe(raw);

      if (lastTurn === 'interrupted') {
        await act(async () => vi.advanceTimersByTimeAsync(45_000));
        const [first, second] = accepted.turns;
        const { privateReply, ...publicInterruption } = second;
        expect(privateReply).toBe(true);
        expect(f.snapshot()).toEqual({ ...accepted, revision: 10, turns: [first, publicInterruption] });
        expected.turns = [first, publicInterruption];
      }
      view.unmount();
      advanceAuthSessionOwner(false);
      auth(accountId);
      f.authorization.mockReturnValue({ ...f.grant, accountId, sessionGeneration: 'bound' });
      const bound = render(widget(f.restore()));
      expect(question()).toBe(expected.draft.question);
      expect(f.snapshot()).toEqual(expected);
      bound.unmount();
      const boundRaw = sessionStorage.getItem(f.slot);
      render(widget(f.restore()));
      expect(question()).toBe(expected.draft.question);
      expect(f.snapshot()).toEqual(expected);
      expect(screen.getByText(firstAnswer)).toBeTruthy();
      expect(sessionStorage.getItem(f.slot)).toBe(boundRaw);
      expect(f.streamQuestion).toHaveBeenCalledTimes(turns.length);
    },
  );

  it('rechecks shortened expiry even if the operation that observes it cannot seal', async () => {
    vi.useFakeTimers();
    const f = qualifiedFixture();
    render(widget(f.admission));
    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    edit('Completed question');
    ask();
    await act(async () => {
      s.event('answer', { text: 'Before expiry' });
      s.event('done', { outcome: 'answer' });
    });
    edit('Live draft');
    f.authorization.mockReturnValue({ ...f.grant, expiresAt: Date.now() + 10 });
    f.storage.setItem.mockImplementationOnce(() => { throw new Error('Quota'); });
    edit('Rejected draft');
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(screen.queryByText('Before expiry')).toBeNull();
    expect(question()).toBe('Live draft');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    f.authorization.mockReturnValue({ status: 'revoked' });
    fireEvent.focus(window);
    expect(question()).toBe('');
  });

  it('suspends on transient authorization failure and needs a fresh matching admission to recover', () => {
    const f = fixture();
    const view = render(widget(f.admission));
    edit('Still sealed');
    f.authorization.mockReturnValue({ status: 'unavailable' });
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBeTruthy();
    f.authorization.mockReturnValue(f.grant);
    fireEvent.focus(window);
    expect(question()).toBe('');
    view.rerender(widget(f.restore()));
    expect(question()).toBe('Still sealed');
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    expect(question()).toBe('');
    view.rerender(widget(null));
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
  });

  it('fences the listing and canonical destination, grant scope, and committed revision', () => {
    const f = fixture();
    const view = render(widget(f.admission));
    edit('Scoped draft');
    const before = sessionStorage.getItem(f.slot);
    view.rerender(widget(f.restore(), 'listing-b', 'alpha'));
    expect(question()).toBe('');
    view.rerender(widget(f.restore(), 'listing-a', 'other-slug'));
    expect(question()).toBe('');
    f.authorization.mockReturnValue({ ...f.grant, scope: { ...f.grant.scope, generation: 'other' } });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
    f.authorization.mockReturnValue({ ...f.grant, minimumRevision: 9 });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBe(before);
  });

  it('binds authorized sign-in readback, accepts same-account return, and denies a revoked return', () => {
    const f = fixture();
    const view = render(widget(f.admission));
    edit('Anonymous draft carried through sign-in');
    act(() => {
      advanceAuthSessionOwner(false);
      auth('buyer-a');
    });
    expect(question()).toBe('');
    f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'bound' });
    const bound = f.restore();
    view.rerender(widget(bound));
    expect(question()).toBe('Anonymous draft carried through sign-in');
    expect(f.snapshot().accountId).toBe('buyer-a');
    expect(f.streamQuestion).not.toHaveBeenCalled();
    act(() => auth('buyer-a', 'rotated-token'));
    expect(question()).toBe('Anonymous draft carried through sign-in');

    const s = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    ask();
    edit('Independent bound draft');
    f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'rotated' });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('Independent bound draft');
    expect(f.snapshot().turns[0].result.kind).toBe('interrupted');
    expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(true);

    act(() => {
      advanceAuthSessionOwner(false);
      auth('buyer-b');
    });
    f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-b', sessionGeneration: 'wrong-account' });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
    act(() => {
      f.authorization.mockReturnValue({ status: 'revoked' });
      advanceAuthSessionOwner(false);
      auth('buyer-a');
    });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBeNull();
  });

  it('disarms the live admission on a batched A to B to A switch while the provider still holds the old grant', () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    const view = render(widget(f.admission));
    edit('Only the authorized account may recover this');
    const before = sessionStorage.getItem(f.slot);
    act(() => {
      auth('buyer-b');
      auth('buyer-a');
    });
    expect(question()).toBe('');
    fireEvent.focus(window);
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBe(before);
    f.authorization.mockReturnValue({ status: 'revoked' });
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
    expect(sessionStorage.getItem(f.slot)).toBeNull();
  });

  it('withholds the draft at bare expiry and aborts a live turn without accepting late text', async () => {
    const f = fixture();
    const s = stream();
    const view = render(widget(f.admission));
    f.streamQuestion.mockResolvedValueOnce({ body: s.body });
    edit('Will expire');
    ask();
    edit('Expired independent draft');
    f.authorization.mockReturnValue({ status: 'expired' });
    await act(async () => s.event('done', { outcome: 'answer' }));
    expect(question()).toBe('');
    expect(screen.queryByRole('list')).toBeNull();
    expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(true);
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    view.rerender(widget(f.restore()));
    expect(question()).toBe('');
  });
});

it.each(['How do I get a full data set', 'Can I request other data sets?'].flatMap(question =>
  (['draft', 'answer', 'fallback', 'unavailable'] as const).map(result => ({ question, result })),
))('offers the public board with sealed seller auth for $result on $question', async ({ question: selected, result }) => {
  const f = fixture();
  render(<ListingContinuity.Provider value={f.admission}>
    <ListingInquiry listingId="listing-a" listingSlug="alpha" listingTitle="Synthetic listing" showSample={false} />
  </ListingContinuity.Provider>);
  edit(selected);
  if (result === 'answer') {
    const answer = stream();
    f.streamQuestion.mockResolvedValueOnce({ body: answer.body });
    ask();
    answer.event('answer', backendAnswer('Verified public answer'));
    answer.event('done', { outcome: 'answer' });
    await screen.findByText('Verified public answer');
  } else if (result !== 'draft') {
    f.streamQuestion.mockResolvedValueOnce({ outcome: result === 'fallback' ? 'answer_unverified' : 'retrieval_unavailable' });
    ask();
    const copy = anonymousAllAIResources('en').listingRecovery;
    await screen.findByText(result === 'fallback' ? copy.noAnswer : copy.retrievalUnavailable);
  }
  const sellerSource = result === 'draft' ? screen : within(screen.getByRole('listitem'));
  fireEvent.click(sellerSource.getByRole('button', { name: 'Ask the seller' }));
  const choice = screen.getByRole('group', { name: 'Question for the seller' });
  const board = within(choice).getByRole('link', { name: 'Browse Data Requests (new tab)' });
  expect(within(choice).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/register?redirect=%2Flistings%2Falpha', '/login?redirect=%2Flistings%2Falpha', '/requests',
  ]);
  expect(board.getAttribute('target')).toBe('_blank');
  board.addEventListener('click', event => event.preventDefault(), { once: true });
  fireEvent.click(board);
  expect(choice.textContent).toContain(selected);
  expect(conversations.createInquiry).not.toHaveBeenCalled();
  expect(beginListingSellerLogin(f.grant.scope.destination)).toBeUndefined();
  expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();
});

it.each([false, true])('offers the exact sealed turn for a signed-in buyer (%s)', async (signedIn) => {
  const account = signedIn ? 'buyer-a' : null;
  auth(account);
  const f = fixture(account);
  const first = stream();
  f.streamQuestion.mockResolvedValueOnce({ body: first.body })
    .mockResolvedValueOnce({ outcome: 'retrieval_unavailable' });
  conversations.createInquiry.mockResolvedValueOnce({ id: 'new-inquiry' });
  render(widget(f.admission));
  edit('How do I get a full data set');
  ask();
  await settle();
  first.event('answer', backendAnswer('Verified public answer'));
  first.event('done', { outcome: 'answer' });
  await settle();
  const exact = ' Can I request other data sets? 🧪\n  ';
  edit(exact);
  ask();
  await settle();
  edit('  A newer unsent draft  ');
  const turns = within(screen.getByRole('list', { name: 'Private listing Q&A' })).getAllByRole('listitem');
  const label = signedIn ? 'Send to seller' : 'Ask the seller';
  expect(within(turns[0]).getByRole('button', { name: label })).toBeTruthy();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
  fireEvent.click(within(turns[1]).getByRole('button', { name: label }));
  if (signedIn) {
    await settle();
    expect(conversations.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-a', exact, true, expect.any(AbortSignal));
    expect(screen.getByRole('link', { name: 'View full conversation' }).getAttribute('href')).toBe('/dashboard/inquiries/new-inquiry');
  } else {
    const choice = screen.getByRole('group');
    expect(choice.textContent).toContain(exact);
    expect(choice.textContent).not.toContain('How do I get a full data set');
    expect(within(choice).getByRole('link', { name: 'Create a free account' })).toBeTruthy();
    expect(within(choice).getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(conversations.createInquiry).not.toHaveBeenCalled();
  }
  expect(question()).toBe('  A newer unsent draft  ');
  expect(sessionStorage.getItem(f.slot)).not.toContain('Can I request other data sets?');
});

it('restores a selected seller draft through an authorized sealed sign-in and StrictMode remount', () => {
  const f = fixture();
  const view = render(widget(f.admission));
  edit('Independent sealed input');
  const { resourceId: listingId, destination, flowId, visitId, generation } = f.grant.scope;
  const exact = ' How do I get a full data set 🧪\n  ';
  stageListingSellerDraft({ listingId, destination, flowId, visitId, generation }, exact, 'login');
  const attempt = beginListingSellerLogin(destination);
  view.unmount();
  advanceAuthSessionOwner(false, attempt);
  auth('buyer-a');
  completeListingSellerAuth(attempt);
  f.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'bound' });
  render(<StrictMode>{widget(f.restore())}</StrictMode>);
  expect(screen.getByText('Question for the seller').parentElement?.textContent).toContain(exact);
  expect(question()).toBe('Independent sealed input');
  expect(conversations.createInquiry).not.toHaveBeenCalled();
});

it.each(['rate_limited', 'surface_disabled', 'unsupported_language', 'failed', 'interrupted'] as const)(
  'allows an explicit seller send after an admitted %s turn',
  async outcome => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    const answer = stream();
    if (outcome === 'interrupted') f.streamQuestion.mockResolvedValueOnce({ body: answer.body });
    else if (outcome === 'failed') f.streamQuestion.mockRejectedValueOnce(new Error('Synthetic outage'));
    else f.streamQuestion.mockResolvedValueOnce({ outcome });
    conversations.createInquiry.mockResolvedValueOnce({ id: 'new-inquiry' });
    render(widget(f.admission));
    const exact = ' Can I request other data sets? 🧪\n  ';
    edit(exact);
    ask();
    await settle();
    if (outcome === 'interrupted') {
      answer.close();
      await settle();
    }
    edit('A newer independent draft');
    const turn = screen.getByRole('listitem');
    expect(conversations.createInquiry).not.toHaveBeenCalled();
    const action = within(turn).getByRole<HTMLButtonElement>('button', { name: 'Send to seller' });
    expect(action.disabled).toBe(false);
    fireEvent.click(action);
    await settle();
    expect(conversations.createInquiry).toHaveBeenCalledExactlyOnceWith('listing-a', exact, true, expect.any(AbortSignal));
    expect(question()).toBe('A newer independent draft');
  },
);

it.each([null, 'buyer-a'])('shows seller length guidance for a short sealed question (%s)', async account => {
  auth(account);
  const f = fixture(account);
  f.streamQuestion.mockResolvedValueOnce({ outcome: 'no_matches' });
  render(widget(f.admission));
  edit('Short 🧪');
  const label = account ? 'Send to seller' : 'Ask the seller';
  const copy = anonymousAllAIResources('en').listingRecovery;
  expect(screen.getByText(copy.sellerTooShort)).toBeTruthy();
  expect(screen.queryByRole('button', { name: label })).toBeNull();
  ask();
  await settle();
  expect(screen.getByText(copy.sellerTooShort)).toBeTruthy();
  expect(screen.queryByRole('button', { name: label })).toBeNull();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
});

it('shows recoverable 401 feedback and waits for another explicit sealed seller send', async () => {
  auth('buyer-a');
  const f = fixture('buyer-a');
  const config: OwnedRequest = { headers: new AxiosHeaders(), _authRefreshedWithoutReplay: true };
  const response = { status: 401, config } as AxiosResponse;
  conversations.createInquiry.mockReset().mockRejectedValueOnce(new AxiosError('Refreshed', undefined, config, undefined, response))
    .mockResolvedValueOnce({ id: 'renewed-inquiry' });
  render(widget(f.admission));
  edit('An eligible sealed question');
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Send to seller' });
  fireEvent.click(button);
  await settle();
  expect(screen.getByRole('alert').textContent).toBe(anonymousAllAIResources('en').listingRecovery.sellerSendFailed);
  expect(conversations.createInquiry).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle();
  expect(conversations.createInquiry).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('link', { name: 'View full conversation' })).toBeTruthy();
});

it('preserves a partial ticket privacy marker when a non-managed turn times out', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const reply = stream(false);
  f.streamQuestion.mockResolvedValueOnce({ body: reply.body });
  const view = render(widget(f.admission));
  const exact = 'A private question interrupted by timeout';
  edit(exact);
  ask();
  await act(async () => reply.chunk('event: ticket_status_car'));
  await act(async () => vi.advanceTimersByTimeAsync(LISTING_TURN_TIMEOUT_MS));
  expect(f.streamQuestion.mock.calls[0][2].aborted).toBe(true);
  expect(reply.cancel).toHaveBeenCalledOnce();
  expect(f.snapshot().turns[0]).toMatchObject({ question: exact, privateReply: true, result: { kind: 'interrupted' } });
  expect(screen.queryByRole('button', { name: 'Ask the seller' })).toBeNull();
  view.unmount();
  render(widget(f.restore()));
  fireEvent.click(screen.getByRole('button', { name: 'Use this question' }));
  expect(question()).toBe(exact);
  expect(screen.queryByRole('button', { name: 'Ask the seller' })).toBeNull();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
});

it.each(['EOF', 'replacement', 'correction'] as const)('preserves sealed ticket privacy through %s and restore', async ending => {
  const f = fixture();
  const answer = stream(false);
  f.streamQuestion.mockResolvedValueOnce({ body: answer.body });
  const view = render(widget(f.admission));
  const exact = 'An exact sealed private question';
  edit(exact);
  ask();
  await settle();
  await act(async () => {
    answer.event('answer', backendAnswer('Provisional answer'));
    if (ending === 'correction') answer.event('done', { outcome: 'answer' });
  });
  expect(screen.queryByRole('button', { name: 'Ask the seller' })).toBeNull();
  await act(async () => {
    if (ending === 'correction') {
      answer.chunk('event: ticket_status_cards\r\ndata: {\r\n\r\n');
      answer.event('done', { outcome: 'answer_unverified' });
      answer.close();
    } else {
      answer.chunk('event: ticket_status_car');
      if (ending === 'EOF') answer.close();
    }
  });
  view.unmount();
  render(widget(f.restore()));
  expect(f.snapshot().turns[0]).toMatchObject({
    privateReply: true,
    result: ending === 'correction' ? { kind: 'fallback', outcome: 'answer_unverified' } : { kind: 'interrupted' },
  });
  expect(screen.queryByText('Provisional answer')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Ask the seller' })).toBeNull();
  edit(exact);
  expect(screen.queryByRole('button', { name: 'Ask the seller' })).toBeNull();
  edit('An independent public question');
  expect(screen.getByRole('button', { name: 'Ask the seller' })).toBeTruthy();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
});
