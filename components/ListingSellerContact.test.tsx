// @vitest-environment jsdom

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import {
  ListingContinuity, type ListingAdmission, type ListingSellerContactAdapter, type ListingSellerContactOutcome,
  type ListingSellerContactState,
} from '@/lib/continuity/listing';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import InquiryWidget from './InquiryWidget';

const conversations = vi.hoisted(() => ({ createInquiry: vi.fn(), getConversation: vi.fn(), replyToConversation: vi.fn() }));
vi.mock('@/api/conversations', () => conversations);

function auth(accountId: string | null) {
  useAuthStore.setState({
    user: accountId ? { id: accountId } as User : null,
    token: accountId ? 'synthetic-token' : null,
    isAuthenticated: accountId !== null,
    hydrated: true,
  });
}

function fixture(accountId: string | null = null, listingId = 'listing-a', slug = 'alpha', visitId = 'visit-a') {
  const scope = {
    kind: 'listing', resourceId: listingId, destination: `/listings/${slug}`,
    visitId, generation: visitId, flowId: `${listingId}-${visitId}`,
  } as const;
  const credential = '7a'.repeat(32);
  const grant = {
    status: 'active', scope, credential, accountId, sessionGeneration: 'session-one',
    startedAt: Date.now(), expiresAt: Date.now() + 60_000, minimumRevision: 0,
  } as const;
  const options = { scope, authorization: vi.fn<ListingAdmission['options']['authorization']>(() => grant), storage: sessionStorage };
  const streamQuestion = vi.fn<ListingAdmission['streamQuestion']>();
  let state: ListingSellerContactState = { availability: 'ready' };
  const listeners = new Set<() => void>();
  const start = vi.fn<ListingSellerContactAdapter['start']>();
  const sellerContact: ListingSellerContactAdapter = {
    start,
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const admission: ListingAdmission = {
    options, sellerContact, streamQuestion, credential, operation: 'start',
    key: new Uint8Array(32).fill(13), authOwner: authSessionOwner(),
  };
  function publish(next: ListingSellerContactState) {
    act(() => {
      state = next;
      listeners.forEach(listener => listener());
    });
  }
  function report(outcome: ListingSellerContactOutcome, reportedAccount = accountId) {
    const [choice] = start.mock.lastCall!;
    publish({ availability: 'ready', report: { target: choice.target, authOwner: authSessionOwner(), accountId: reportedAccount, outcome } });
  }
  const widget = (value: ListingAdmission | null = admission) => (
    <StrictMode>
      <ListingContinuity.Provider value={value}>
        <InquiryWidget listingId={listingId} listingSlug={slug} listingTitle="Synthetic listing" />
      </ListingContinuity.Provider>
    </StrictMode>
  );
  return { admission, grant, options, start, streamQuestion, publish, report, widget };
}

function deferredStart() {
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((_resolve, onReject) => { reject = onReject; });
  return { promise, reject };
}

const input = () => screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement;
const edit = (value: string) => fireEvent.change(input(), { target: { value } });
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Contact seller' }));
const panel = () => within(screen.getByRole('region', { name: 'Contact seller' }));
const chosen = () => panel().getByLabelText('Question for the seller').textContent;
const send = () => fireEvent.click(panel().getByRole('button', { name: 'Send to seller' }));
const settledChoice = async (label: string) => { await act(async () => fireEvent.click(screen.getByRole('button', { name: label }))); };
const enterEmail = () => fireEvent.change(panel().getByRole('textbox', { name: 'Email address' }), { target: { value: 'buyer@example.invalid' } });
const exact = '  Can you confirm the 年份 and coverage?\nFor the archived version too?  ';

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  auth(null);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});

afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  expect(conversations.createInquiry).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('listing seller contact', () => {
  it('accepts a new exact question before any allAI turn and explicitly continues with Google', () => {
    const f = fixture();
    render(f.widget());
    open();
    expect(panel().getByText('Enter your question above.')).toBeTruthy();
    expect(f.start).not.toHaveBeenCalled();
    edit(exact);
    expect(chosen()).toBe(exact);
    const google = panel().getByRole('button', { name: 'Continue with Google' });
    fireEvent.click(google);
    fireEvent.click(google);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.lastCall?.[0]).toMatchObject({
      target: { question: exact, draftRevision: 1, scope: f.options.scope },
      method: { kind: 'google', mode: 'signup' }, accountId: null, request_seller: true,
    });
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(panel().queryByText('Sent to seller')).toBeNull();
  });

  it.each(['no_matches', 'answer_unverified'] as const)('offers %s to the seller without overwriting an independent draft', async outcome => {
    const f = fixture();
    f.streamQuestion.mockResolvedValue({ outcome });
    render(f.widget());
    edit(exact);
    await settledChoice('Ask allAI');
    edit('Independent unsent draft');
    expect(screen.queryByText('Contact support')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pass this question to the seller' }));
    expect(chosen()).toBe(exact);
    expect(input().value).toBe('Independent unsent draft');
    expect(f.start).not.toHaveBeenCalled();
    enterEmail();
    await settledChoice('Create a free account and send to seller');
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.lastCall?.[0]).toMatchObject({
      target: { question: exact, turnOrdinal: 1, draftRevision: 3 },
      method: { kind: 'email', mode: 'signup', email: 'buyer@example.invalid' },
    });
    expect(input().value).toBe('Independent unsent draft');
  });

  it('offers the original question after a verified answer to a signed-in buyer', async () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(
          'event: answer\ndata: {"text":"Synthetic verified answer."}\n\nevent: done\ndata: {"outcome":"answer"}\n\n',
        ));
        controller.close();
      },
    });
    f.streamQuestion.mockResolvedValue({ body });
    render(f.widget());
    edit(exact);
    await settledChoice('Ask allAI');
    expect(screen.getByText('Synthetic verified answer.')).toBeTruthy();
    open();
    expect(chosen()).toBe(exact);
    expect(f.start).not.toHaveBeenCalled();
    expect(panel().queryByRole('button', { name: 'Continue with Google' })).toBeNull();
    send();
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.lastCall?.[0]).toMatchObject({
      target: { question: exact, turnOrdinal: 1 }, method: { kind: 'signed-in' }, accountId: 'buyer-a',
    });
  });

  it.each([
    ['google', 'signin', false], ['email', 'signin', false],
    ['google', 'signup', false], ['email', 'signup', false], ['google', 'signup', true],
  ] as const)('uses one explicit %s %s action through auth return (pagehide: %s)', async (kind, mode, pagehide) => {
    const f = fixture();
    const view = render(f.widget());
    edit(exact);
    open();
    if (mode === 'signin') await settledChoice('Already have an account? Sign in');
    expect(f.start).not.toHaveBeenCalled();
    if (kind === 'email') enterEmail();
    await settledChoice(kind === 'google' ? 'Continue with Google'
      : mode === 'signin' ? 'Sign in by email and send to seller' : 'Create a free account and send to seller');
    expect(f.start.mock.lastCall?.[0].method).toMatchObject({ kind, mode });
    const signal = f.start.mock.lastCall?.[1];
    f.report('pending');
    expect(panel().getByRole('status').textContent).toBe('Waiting for seller thread delivery confirmation.');

    act(() => {
      advanceAuthSessionOwner(false);
      auth('buyer-a');
    });
    view.rerender(f.widget(null));
    f.options.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'bound' });
    const bound = { ...f.admission, operation: 'restore', authOwner: authSessionOwner() } as const;
    if (pagehide) {
      expect(signal?.aborted).toBe(false);
      fireEvent(window, new Event('pagehide'));
      view.rerender(f.widget(bound));
      expect(signal?.aborted).toBe(true);
      expect(input().value).toBe(exact);
      expect(chosen()).toBe(exact);
      expect(panel().queryByText('Sent to seller')).toBeNull();
      expect(f.start).toHaveBeenCalledTimes(1);
      return;
    }

    f.report('pending', 'buyer-a');
    view.rerender(f.widget(bound));
    expect(signal?.aborted).toBe(false);
    expect(chosen()).toBe(exact);
    expect(panel().queryByText('Sent to seller')).toBeNull();
    expect((panel().getByRole('button', { name: 'Send to seller' }) as HTMLButtonElement).disabled).toBe(true);
    f.report('delivered', 'buyer-a');
    expect(panel().getByRole('status').textContent).toBe('Sent to seller');

    view.unmount();
    render(f.widget(bound));
    expect(panel().getByRole('status').textContent).toBe('Sent to seller');
    expect(chosen()).toBe(exact);
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('restores a passive sign-in without starting a send', () => {
    const f = fixture();
    const view = render(f.widget());
    edit(exact);
    open();
    fireEvent.click(panel().getByRole('button', { name: 'Already have an account? Sign in' }));
    act(() => {
      advanceAuthSessionOwner(false);
      auth('buyer-a');
    });
    f.options.authorization.mockReturnValue({ ...f.grant, accountId: 'buyer-a', sessionGeneration: 'bound' });
    view.rerender(f.widget({ ...f.admission, operation: 'restore', authOwner: authSessionOwner() }));
    expect(chosen()).toBe(exact);
    expect(f.start).not.toHaveBeenCalled();
  });

  it.each([
    ['pending', 'Waiting for seller thread delivery confirmation.', true],
    ['held', 'Your question is on hold.', false],
    ['unavailable', 'Seller contact is currently unavailable.', false],
    ['interrupted', 'Sending was interrupted. You can try again.', false],
    ['unknown', 'Delivery to the seller is unconfirmed.', true],
    ['failed', 'Your question could not be sent. You can edit it and try again.', false],
  ] as const)('reports %s honestly and keeps the question editable', (outcome, message, locked) => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    render(f.widget());
    edit(exact);
    open();
    send();
    f.report(outcome);
    expect(panel().getByRole('status').textContent).toBe(message);
    expect((panel().getByRole('button', { name: 'Send to seller' }) as HTMLButtonElement).disabled).toBe(locked);
    expect(panel().queryByText('Sent to seller')).toBeNull();
    expect(input().value).toBe(exact);
    edit('Changed question');
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    // A late result for the old draft cannot paint over the edited target.
    f.report('delivered');
    expect(panel().queryByText('Sent to seller')).toBeNull();
    expect(chosen()).toBe('Changed question');
    send();
    expect(f.start).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['pending', 'Waiting for seller thread delivery confirmation.'],
    ['unknown', 'Delivery to the seller is unconfirmed.'],
    ['delivered', 'Sent to seller'],
    ['rejected start', 'Delivery to the seller is unconfirmed.'],
  ] as const)('retains %s for a historical question when an independent draft is edited', async (outcome, message) => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    f.streamQuestion.mockResolvedValue({ outcome: 'no_matches' });
    if (outcome === 'rejected start') f.start.mockRejectedValueOnce(new Error('Synthetic acknowledgement loss'));
    render(f.widget());
    edit(exact);
    await settledChoice('Ask allAI');
    edit('Independent unsent draft');
    fireEvent.click(screen.getByRole('button', { name: 'Pass this question to the seller' }));
    await settledChoice('Send to seller');
    if (outcome !== 'rejected start') f.report(outcome);
    expect(panel().getByRole('status').textContent).toBe(message);

    edit('Edited independent draft');
    expect(input().value).toBe('Edited independent draft');
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    expect(chosen()).toBe(exact);
    expect(panel().getByRole('status').textContent).toBe(message);
    if (outcome !== 'delivered') {
      expect((panel().getByRole('button', { name: 'Send to seller' }) as HTMLButtonElement).disabled).toBe(true);
      send();
      f.report('delivered');
      expect(panel().getByRole('status').textContent).toBe('Sent to seller');
    }
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('disarms on question selection, listing, visit and document changes', async () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    f.streamQuestion.mockResolvedValue({ outcome: 'no_matches' });
    const view = render(f.widget());
    edit(exact);
    await settledChoice('Ask allAI');
    edit('Another question');
    open();
    send();
    const first = f.start.mock.lastCall?.[1];
    fireEvent.click(screen.getByRole('button', { name: 'Pass this question to the seller' }));
    expect(first?.aborted).toBe(true);
    f.report('delivered');
    expect(panel().queryByText('Sent to seller')).toBeNull();
    send();
    const second = f.start.mock.lastCall?.[1];

    const otherVisit = fixture('buyer-a', 'listing-a', 'alpha', 'visit-b');
    view.rerender(otherVisit.widget());
    expect(second?.aborted).toBe(true);
    edit('New visit question');
    open();
    otherVisit.publish(f.admission.sellerContact!.getSnapshot());
    expect(panel().queryByText('Sent to seller')).toBeNull();
    send();
    const third = otherVisit.start.mock.lastCall?.[1];

    const otherListing = fixture('buyer-a', 'listing-b', 'beta', 'visit-b');
    view.rerender(otherListing.widget());
    expect(third?.aborted).toBe(true);
    edit('New listing question');
    open();
    otherListing.publish(f.admission.sellerContact!.getSnapshot());
    expect(panel().queryByText('Sent to seller')).toBeNull();
    send();
    fireEvent(window, new Event('pagehide'));
    expect(otherListing.start.mock.lastCall?.[1].aborted).toBe(true);
    expect(screen.queryByRole('region', { name: 'Contact seller' })).toBeNull();
  });

  it.each(['listing', 'visit', 'owner', 'revision'] as const)('rejects a stale %s receipt for identical text', mismatch => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    render(f.widget());
    edit(exact);
    open();
    const scope = {
      ...f.options.scope,
      ...(mismatch === 'listing' ? { resourceId: 'listing-b' } : {}),
      ...(mismatch === 'visit' ? { visitId: 'other-visit' } : {}),
    };
    f.publish({
      availability: 'ready',
      report: {
        outcome: 'delivered', accountId: 'buyer-a', authOwner: authSessionOwner() + Number(mismatch === 'owner'),
        target: { scope, question: exact, draftRevision: mismatch === 'revision' ? 0 : 1 },
      },
    });
    expect(panel().queryByText('Sent to seller')).toBeNull();
    expect(chosen()).toBe(exact);
    expect(f.start).not.toHaveBeenCalled();
  });

  it('shows an unconfirmed outcome if the adapter rejects while starting', async () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    f.start.mockRejectedValueOnce(new Error('Synthetic acknowledgement loss'));
    render(f.widget());
    edit(exact);
    open();
    await act(async () => {
      send();
      send();
    });
    expect(panel().getByRole('status').textContent).toBe('Delivery to the seller is unconfirmed.');
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    f.report('delivered');
    expect(panel().getByRole('status').textContent).toBe('Sent to seller');
  });

  it.each(['before', 'after'] as const)('keeps an unresolved historical send when switching %s rejection', async when => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    f.streamQuestion.mockResolvedValue({ outcome: 'no_matches' });
    const { promise, reject } = deferredStart();
    f.start.mockReturnValueOnce(promise);
    render(f.widget());
    edit(exact);
    await settledChoice('Ask allAI');
    edit('Independent unsent draft');
    const selectHistorical = () => fireEvent.click(screen.getByRole('button', { name: 'Pass this question to the seller' }));
    selectHistorical();
    send();
    const settle = async () => { await act(async () => reject(new Error('Synthetic acknowledgement loss'))); };
    if (when === 'before') open();
    await settle();
    if (when === 'after') {
      expect(panel().getByRole('status').textContent).toBe('Delivery to the seller is unconfirmed.');
      expect(panel().getByRole<HTMLButtonElement>('button', { name: 'Send to seller' }).disabled).toBe(true);
      open();
    }
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    expect(chosen()).toBe('Independent unsent draft');
    expect(panel().queryByText('Delivery to the seller is unconfirmed.')).toBeNull();
    expect(panel().getByRole<HTMLButtonElement>('button', { name: 'Send to seller' }).disabled).toBe(false);
    edit('Edited independent draft');

    selectHistorical();
    expect(chosen()).toBe(exact);
    send();
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(panel().getByRole('status').textContent).toBe('Delivery to the seller is unconfirmed.');
    expect(panel().getByRole<HTMLButtonElement>('button', { name: 'Send to seller' }).disabled).toBe(true);

    open();
    f.report('delivered');
    expect(chosen()).toBe('Edited independent draft');
    expect(panel().queryByText('Sent to seller')).toBeNull();
    selectHistorical();
    expect(panel().getByRole('status').textContent).toBe('Sent to seller');
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  it('reconciles independent historical sends against their own reports', async () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    f.streamQuestion.mockResolvedValue({ outcome: 'no_matches' });
    const first = deferredStart();
    f.start.mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('Synthetic acknowledgement loss'));
    render(f.widget());
    for (const question of [exact, 'Another historical question']) {
      edit(question);
      await settledChoice('Ask allAI');
    }
    edit('Independent unsent draft');
    const selectHistorical = (index: number) => fireEvent.click(
      screen.getAllByRole('button', { name: 'Pass this question to the seller' })[index],
    );
    selectHistorical(0);
    send();
    const firstTarget = f.start.mock.lastCall![0].target;
    selectHistorical(1);
    expect(chosen()).toBe('Another historical question');
    await settledChoice('Send to seller');
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.start.mock.lastCall?.[0].target.turnOrdinal).toBe(2);
    f.report('unknown');
    selectHistorical(0);
    expect(panel().getByRole('status').textContent).toBe('Delivery to the seller is unconfirmed.');
    send();
    expect(f.start).toHaveBeenCalledTimes(2);
    selectHistorical(1);
    await act(async () => first.reject(new Error('Synthetic acknowledgement loss')));
    f.publish({
      availability: 'ready',
      report: { target: firstTarget, accountId: 'buyer-a', authOwner: authSessionOwner(), outcome: 'delivered' },
    });
    expect(panel().getByRole('status').textContent).toBe('Delivery to the seller is unconfirmed.');
    expect(panel().getByRole<HTMLButtonElement>('button', { name: 'Send to seller' }).disabled).toBe(true);
    f.report('held');
    expect(panel().getByRole('status').textContent).toBe('Your question is on hold.');
    expect(panel().getByRole<HTMLButtonElement>('button', { name: 'Send to seller' }).disabled).toBe(false);

    selectHistorical(0);
    expect(chosen()).toBe(exact);
    expect(panel().getByRole('status').textContent).toBe('Sent to seller');
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(input().value).toBe('Independent unsent draft');
    expect(f.start).toHaveBeenCalledTimes(2);
  });

  it('withholds stale receipt truth and disarms when the signed-in buyer changes', () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    render(f.widget());
    edit(exact);
    open();
    send();
    const report = { target: f.start.mock.lastCall![0].target, accountId: 'buyer-a', authOwner: authSessionOwner(), outcome: 'delivered' } as const;
    act(() => {
      advanceAuthSessionOwner(false);
      auth('buyer-b');
    });
    f.publish({ availability: 'ready', report });
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    expect(screen.queryByText('Sent to seller')).toBeNull();
    expect(input().value).toBe('');
  });

  it('rolls back contact when disabled or removed and leaves the admitted draft and Ask allAI available', () => {
    auth('buyer-a');
    const f = fixture('buyer-a');
    const view = render(f.widget());
    edit(exact);
    open();
    send();
    f.report('pending');
    f.publish({ availability: 'disabled' });
    expect(f.start.mock.lastCall?.[1].aborted).toBe(true);
    expect(panel().getByRole('status').textContent).toBe('Seller contact is disabled.');
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(input().value).toBe(exact);
    expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    view.rerender(f.widget({ ...f.admission, sellerContact: undefined, operation: 'restore' }));
    expect(panel().getByRole('status').textContent).toBe('Seller contact is currently unavailable.');
    expect(panel().queryByRole('button', { name: 'Send to seller' })).toBeNull();
    expect(input().value).toBe(exact);
    expect(f.start).toHaveBeenCalledTimes(1);
  });
});
