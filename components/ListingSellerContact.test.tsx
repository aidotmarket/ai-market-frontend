// @vitest-environment jsdom

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import { ListingContinuity, type ListingAdmission } from '@/lib/continuity/listing';
import type { ListingContactAdapter } from '@/lib/continuity/listing-contact';
import {
  createListingReceiptProvider, ListingReceiptContinuity,
  type ListingDeliveryReceipt, type ListingReceiptModel, type ListingReceiptReader, type ListingReceiptScope,
} from '@/lib/continuity/listing-receipts';
import { listingContactResources } from '@/lib/i18n/listing-contact';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import InquiryWidget from './InquiryWidget';

const listingScope = {
  kind: 'listing', resourceId: 'listing-a', destination: '/listings/alpha',
  visitId: 'synthetic-visit', generation: 'visit-generation', flowId: 'synthetic-flow',
} as const;
const buyer = 'synthetic-buyer';
const copy = listingContactResources.en;
const exact = '  Does it include February? 🧪\n ';
const other = 'Does it include March?';
const settle = () => act(async () => {});

function auth(accountId: string | null) {
  useAuthStore.setState({
    user: accountId ? { id: accountId } as User : null, token: accountId ? 'synthetic-token' : null,
    isAuthenticated: accountId !== null, hydrated: true,
  });
}

function binding(accountId: string | null, listing: ListingAdmission['options']['scope'] = listingScope) {
  const scope: ListingReceiptScope = {
    ...listing, accountId: accountId ?? 'synthetic-preauth-scope',
    sessionGeneration: accountId ? 'bound' : 'anonymous', sellerId: 'synthetic-seller',
  };
  const ready = (...receipts: ListingDeliveryReceipt[]) => ({ status: 'ready', scope, receipts }) as const;
  const reader = vi.fn<ListingReceiptReader>().mockResolvedValue(ready());
  const model = createListingReceiptProvider(reader).bind(scope)!;
  const listeners = new Set<() => void>();
  const changes = new Map<string, ReturnType<ListingContactAdapter['readAvailability']>>();
  let version = 0;
  const readAvailability: ListingContactAdapter['readAvailability'] = (target) => changes.get(target.question.id) ?? 'ready';
  const setAvailability = (questionId: string, value: ReturnType<typeof readAvailability>) => {
    changes.set(questionId, value);
    version += 1;
    listeners.forEach(listener => listener());
  };
  const send = vi.fn<Extract<ListingContactAdapter, { accountId: string }>['send']>().mockResolvedValue(undefined);
  const startAuth = vi.fn<Extract<ListingContactAdapter, { accountId: null }>['startAuth']>(
    (_choice, target) => setAvailability(target.question.id, 'pending'),
  );
  let command = 0;
  const base = {
    scope,
    receipts: model,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getVersion: () => version,
    readAvailability,
  };
  const adapter: ListingContactAdapter = accountId === null
    ? { ...base, accountId, startAuth }
    : { ...base, accountId, send, nextCommandId: () => `synthetic-command-${++command}` };
  return { model, scope, ready, reader, adapter, send, startAuth, setAvailability };
}

function fixture(accountId: string | null = buyer, scope: ListingAdmission['options']['scope'] = listingScope) {
  auth(accountId);
  const contact = binding(accountId, scope);
  const credential = 'a7'.repeat(32);
  const grant = {
    status: 'active', scope, credential, accountId, sessionGeneration: contact.scope.sessionGeneration,
    startedAt: Date.now(), expiresAt: Date.now() + 60_000, minimumRevision: 0,
  } as const;
  const authorization = vi.fn<ListingAdmission['options']['authorization']>().mockReturnValue(grant);
  const streamQuestion = vi.fn<ListingAdmission['streamQuestion']>().mockResolvedValue({ outcome: 'no_matches' });
  const options = { scope, authorization, storage: sessionStorage };
  const admission: ListingAdmission = {
    options, credential, key: new Uint8Array(32).fill(17), streamQuestion,
    operation: 'start', authOwner: authSessionOwner(), sellerContact: contact.adapter,
  };
  const restore = (sellerContact = contact.adapter): ListingAdmission => ({
    ...admission, operation: 'restore', authOwner: authSessionOwner(), sellerContact,
  });
  const switchBuyer = (bound: ReturnType<typeof binding>) => {
    advanceAuthSessionOwner(false);
    auth(bound.scope.accountId);
    authorization.mockReturnValue({ ...grant, accountId: bound.scope.accountId, sessionGeneration: bound.scope.sessionGeneration });
  };
  return { ...contact, admission, restore, switchBuyer, streamQuestion };
}

function widget(admission: ListingAdmission, model: ListingReceiptModel | null, listingId: string = listingScope.resourceId, listingSlug = 'alpha') {
  return (
    <ListingContinuity.Provider value={admission}>
      <ListingReceiptContinuity.Provider value={model}>
        <InquiryWidget listingId={listingId} listingSlug={listingSlug} listingTitle="Synthetic listing" />
      </ListingReceiptContinuity.Provider>
    </ListingContinuity.Provider>
  );
}

const panel = () => screen.getByRole('region', { name: copy.question });
const questionInput = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
const edit = (value: string) => fireEvent.change(questionInput(), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const selectTurn = (index: number) => fireEvent.click(screen.getAllByRole('button', { name: copy.contactAboutTurn })[index]);
const status = () => within(panel()).queryByRole('status')?.textContent;
const sendButton = () => within(panel()).queryByRole<HTMLButtonElement>('button', { name: copy.send });
const panelQuestion = () => panel().querySelector('h4 + p')?.textContent;

async function report(f: ReturnType<typeof binding>, ...receipts: ListingDeliveryReceipt[]) {
  f.reader.mockResolvedValue(f.ready(...receipts));
  await act(() => f.model.refresh());
}

beforeEach(() => {
  sessionStorage.clear();
  advanceAuthSessionOwner(false);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});
afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('inline listing seller contact', () => {
  it('requires both admission and its compatible receipt model, while Ask allAI remains available', async () => {
    const f = fixture();
    const view = render(widget(f.admission, null));
    edit(exact);
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    view.rerender(widget(f.admission, binding(buyer).model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    const stale = { ...f.adapter, scope: { ...f.adapter.scope, visitId: 'stale-visit' } };
    view.rerender(widget({ ...f.admission, sellerContact: stale }, f.model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    view.rerender(widget({ ...f.admission, sellerContact: undefined }, f.model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    expect(f.reader).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('offers contact before any answer and after a verified answer', async () => {
    const f = fixture();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(
          'event: answer\ndata: {"text":"Verified public answer"}\n\nevent: done\ndata: {"outcome":"answer"}\n\n',
        ));
        controller.close();
      },
    });
    f.streamQuestion.mockResolvedValueOnce({ body });
    render(widget(f.admission, f.model));
    click(copy.contact);
    expect(panelQuestion()).toBe(copy.enterQuestion);
    expect(sendButton()).toBeNull();
    edit(exact);
    expect(panelQuestion()).toBe(exact);
    expect(within(panel()).getByText(copy.mediation)).toBeTruthy();
    click('Ask allAI');
    await settle();
    expect(screen.getByText('Verified public answer')).toBeTruthy();
    expect(f.send).not.toHaveBeenCalled();
    click(copy.contact);
    expect(panelQuestion()).toBe(exact);
    const control = sendButton()!;
    act(() => {
      fireEvent.click(control);
      fireEvent.click(control);
    });
    expect(f.send).toHaveBeenCalledExactlyOnceWith(
      { text: exact, question: { id: 'draft:1', draftRevision: 1 }, selection: { kind: 'turn', ordinal: 1 } },
      { question: { id: 'draft:1', draftRevision: 1 }, commandId: 'synthetic-command-1', number: 1 },
    );
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    expect(screen.queryByText(copy.delivered)).toBeNull();
  });

  it.each(['no_matches', 'answer_unverified'] as const)('offers exact history contact after %s without changing the new draft', async (outcome) => {
    const f = fixture();
    f.streamQuestion.mockResolvedValueOnce({ outcome });
    render(widget(f.admission, f.model));
    edit(exact);
    click('Ask allAI');
    edit(other);
    await settle();
    expect(screen.getByText(copy.noVerifiedAnswer)).toBeTruthy();
    expect(screen.queryByText('Contact support')).toBeNull();
    selectTurn(0);
    expect(panelQuestion()).toBe(exact);
    expect(questionInput().value).toBe(other);
    expect(f.send).not.toHaveBeenCalled();
    click(copy.send);
    expect(f.send.mock.calls[0][0].text).toBe(exact);
    expect(questionInput().value).toBe(other);
  });

  it.each(['google', 'email-signup', 'sign-in'] as const)('passes one explicit %s choice to the provider', async (choice) => {
    const f = fixture(null);
    const tree = (admission: ListingAdmission, model: ListingReceiptModel) => <StrictMode>{widget(admission, model)}</StrictMode>;
    const view = render(tree(f.admission, f.model));
    edit(exact);
    click(copy.contact);
    expect(panelQuestion()).toBe(exact);
    expect(within(panel()).getByText(copy.authConsent)).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.google })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: copy.email })).toBeTruthy();
    click(copy.signInToggle);
    expect(f.startAuth).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: copy.email })).toBeNull();
    if (choice !== 'sign-in') click(copy.signUpToggle);
    if (choice === 'email-signup') {
      fireEvent.change(screen.getByRole('textbox', { name: copy.email }), { target: { value: 'buyer@example.invalid' } });
      click(copy.emailSignup);
    } else click(choice === 'google' ? copy.google : copy.signIn);
    const [method, target, signal] = f.startAuth.mock.calls[0];
    expect(method).toEqual(choice === 'email-signup' ? { kind: choice, email: 'buyer@example.invalid' } : { kind: choice });
    expect(target.text).toBe(exact);
    expect(signal.aborted).toBe(false);
    expect(status()).toBe(copy.authPending);
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    expect(f.send).not.toHaveBeenCalled();

    // The test provider simulates same-attempt completion and verified thread
    // delivery without a second UI action. No auth or delivery service is used.
    const bound = binding(buyer);
    await bound.model.refresh();
    const attempt = bound.model.reserve(target, 'authorized-synthetic-command')!;
    expect(attempt.question).toEqual(target.question);
    bound.reader.mockResolvedValue(bound.ready({ attempt, outcome: 'delivered' }));
    act(() => {
      f.switchBuyer(bound);
      view.rerender(tree(f.restore(bound.adapter), bound.model));
    });
    await settle();
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.delivered);
    expect(sendButton()).toBeNull();
    expect(signal.aborted).toBe(true);
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    expect(bound.send).not.toHaveBeenCalled();
  });

  it('drops pre-auth intent on edit and remount and never starts auth or sends on passive sign-in', async () => {
    const f = fixture(null);
    const view = render(widget(f.admission, f.model));
    edit(exact);
    click(copy.contact);
    click(copy.google);
    const signal = f.startAuth.mock.calls[0][2];
    edit(other);
    expect(signal.aborted).toBe(true);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    view.unmount();
    const remount = render(widget(f.restore(), f.model));
    click(copy.contact);
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    const bound = binding(buyer);
    act(() => {
      f.switchBuyer(bound);
      remount.rerender(widget(f.restore(bound.adapter), bound.model));
    });
    await settle();
    expect(panelQuestion()).toBe(other);
    expect(sendButton()?.disabled).toBe(false);
    expect(bound.send).not.toHaveBeenCalled();
    expect(f.startAuth).toHaveBeenCalledTimes(1);
  });

  it('keeps the original reservation through Ask allAI, loss of acknowledgement, edits and history switches', async () => {
    const f = fixture();
    let loseAck!: (error: Error) => void;
    f.send.mockReturnValueOnce(new Promise((_, reject) => { loseAck = reject; }));
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const attempt = f.send.mock.calls[0][1];
    expect(f.model.read({ kind: 'draft', question: attempt.question }).outcome).toBe('pending');
    click('Ask allAI');
    await settle();
    expect(f.model.read({ kind: 'turn', ordinal: 1 })).toEqual({ outcome: 'pending', canIssue: false });
    expect(panelQuestion()).toBe(exact);
    expect(sendButton()).toBeNull();
    await act(async () => loseAck(new Error('synthetic lost acknowledgement')));
    expect(status()).toBe(copy.unknown);
    await report(f);
    expect(status()).toBe(copy.unknown);

    edit(other);
    click(copy.contact);
    expect(status()).toBeUndefined();
    click(copy.send);
    selectTurn(0);
    expect(status()).toBe(copy.unknown);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    const [second] = f.send.mock.calls.slice(1);
    expect(second[0].text).toBe(other);
    click('Use this question');
    expect(questionInput().value).toBe(exact);
    expect(sendButton()).toBeNull();
    click('Ask allAI');
    await settle();
    selectTurn(1);
    expect(status()).toBe(copy.unknown);
    expect(sendButton()).toBeNull();
    edit('An explicit correction');
    click(copy.contact);
    expect(status()).toBeUndefined();
    expect(sendButton()?.disabled).toBe(false);
    expect(f.send).toHaveBeenCalledTimes(2);
  });

  it('reopens an unresolved direct question across edits and remount without sending again', async () => {
    const f = fixture();
    const readAvailability = vi.spyOn(f.adapter, 'readAvailability');
    let loseAck!: (error: Error) => void;
    f.send.mockReturnValueOnce(new Promise((_, reject) => { loseAck = reject; }));
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const [original, attempt] = f.send.mock.calls[0];
    expect(original.text).toBe(exact);
    expect(original.question).toEqual({ id: 'draft:1', draftRevision: 1 });
    expect(attempt.question).toEqual(original.question);
    expect(status()).toBe(copy.pending);

    edit(other);
    expect(panelQuestion()).toBe(other);
    click(copy.viewContactStatus);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    click(copy.contact);
    click(copy.send);
    const [second, secondAttempt] = f.send.mock.calls[1];
    expect(second.text).toBe(other);
    expect(second.question).not.toEqual(original.question);
    await report(f, { attempt: secondAttempt, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    await act(async () => loseAck(new Error('synthetic lost acknowledgement')));
    view.unmount();

    render(widget(f.restore(), f.model));
    await settle();
    click(copy.viewContactStatus);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.unknown);
    expect(readAvailability).toHaveBeenLastCalledWith(original);
    expect(sendButton()).toBeNull();
    await report(f, { attempt: secondAttempt, outcome: 'delivered' }, { attempt, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    expect(panelQuestion()).toBe(exact);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    click(copy.contact);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBe(copy.delivered);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(f.send.mock.calls.map(([, issued]) => issued)).toEqual([attempt, secondAttempt]);
  });

  it.each([
    ['pending', 'receipt model'], ['unknown', 'receipt model'],
    ['pending', 'adapter'], ['unknown', 'adapter'],
  ] as const)('recovers a direct question with a %s outcome after withdrawal of the %s, an edit and remount', async (outcome, dependency) => {
    const f = fixture();
    const readAvailability = vi.spyOn(f.adapter, 'readAvailability');
    if (outcome === 'unknown') f.send.mockRejectedValueOnce(new Error('Synthetic lost acknowledgement'));
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    await settle();
    const [original, attempt] = f.send.mock.calls[0];
    expect(status()).toBe(copy[outcome]);
    expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();

    readAvailability.mockClear();
    view.rerender(dependency === 'receipt model' ? widget(f.admission, null)
      : widget({ ...f.restore(), sellerContact: undefined }, f.model));
    edit(other);
    expect(questionInput().value).toBe(other);
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();
    expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
    expect(readAvailability).not.toHaveBeenCalled();

    view.rerender(widget(f.restore(), f.model));
    await settle();
    click(copy.viewContactStatus);
    expect(status()).toBe(copy[outcome]);
    expect(panelQuestion()).toBe(exact);
    expect(sendButton()).toBeNull();
    view.unmount();

    await report(f, { attempt, outcome: 'delivered' });
    render(widget(f.restore(), f.model));
    await settle();
    click(copy.viewContactStatus);
    expect(readAvailability).toHaveBeenLastCalledWith(original);
    expect(status()).toBe(copy.delivered);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it('shows a direct receipt only on its allAI turn after promotion while contact is inactive', async () => {
    const f = fixture();
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    view.rerender(widget(f.admission, null));
    click('Ask allAI');
    await settle();
    view.unmount();

    render(widget(f.restore(), f.model));
    await settle();
    expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();
    selectTurn(0);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.streamQuestion).toHaveBeenCalledTimes(1);
  });

  it('restores a pending history lock on a replacement model and reflects late delivery across remount', async () => {
    const f = fixture();
    f.streamQuestion.mockReturnValueOnce(new Promise(() => {}));
    let view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const attempt = f.send.mock.calls[0][1];
    click('Ask allAI');
    edit(other);
    view.unmount();

    const replacement = binding(buyer);
    replacement.reader.mockResolvedValue(replacement.ready({ attempt, turnOrdinal: 1, outcome: 'pending' }));
    view = render(widget(f.restore(replacement.adapter), replacement.model));
    await settle();
    expect(screen.getByText('allAI did not finish answering this question.')).toBeTruthy();
    selectTurn(0);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    click(copy.contact);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    selectTurn(0);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    view.unmount();

    await report(replacement, { attempt, outcome: 'delivered' });
    render(widget(f.restore(replacement.adapter), replacement.model));
    await settle();
    selectTurn(0);
    expect(status()).toBe(copy.delivered);
    expect(sendButton()).toBeNull();
    expect(replacement.send).not.toHaveBeenCalled();
    expect(questionInput().value).toBe(other);
  });

  it.each(['held', 'failed'] as const)('retains the editable question after a definitive %s result', async (outcome) => {
    const f = fixture();
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const attempt = f.send.mock.calls[0][1];
    expect(status()).toBe(copy.pending);
    await report(f, { attempt, outcome });
    expect(status()).toBe(copy[outcome]);
    expect(questionInput().value).toBe(exact);
    expect(sendButton()?.disabled).toBe(false);
    edit(other);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it('reflects unreadable receipt state, interruption and disabled rollback without dropping the draft', async () => {
    const f = fixture();
    f.reader.mockResolvedValue({ status: 'unavailable' });
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    expect(status()).toBe(copy.unavailable);
    expect(sendButton()?.disabled).toBe(true);
    await report(f);
    act(() => f.setAvailability('draft:1', 'interrupted'));
    expect(status()).toBe(copy.interrupted);
    expect(sendButton()?.disabled).toBe(false);
    act(() => f.setAvailability('draft:1', 'disabled'));
    expect(status()).toBe(copy.disabled);
    expect(sendButton()).toBeNull();
    view.rerender(widget(f.admission, null));
    expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
    expect(questionInput().value).toBe(exact);
    expect(f.send).not.toHaveBeenCalled();
  });

  it('withholds old results on a listing or visiting buyer change', async () => {
    const f = fixture();
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const attempt = f.send.mock.calls[0][1];
    edit(other);
    expect(screen.getByRole('button', { name: copy.viewContactStatus })).toBeTruthy();
    view.rerender(widget(f.admission, f.model, 'another-listing'));
    await report(f, { attempt, outcome: 'delivered' });
    expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();
    expect(screen.queryByText(copy.delivered)).toBeNull();
    expect(screen.queryByText(exact)).toBeNull();
    view.rerender(widget(f.restore(), f.model));
    const otherBuyer = binding('another-buyer');
    act(() => {
      f.switchBuyer(otherBuyer);
      view.rerender(widget(f.restore(otherBuyer.adapter), otherBuyer.model));
    });
    expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();
    expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
    expect(screen.queryByText(copy.delivered)).toBeNull();
    expect(questionInput().value).toBe('');
    expect(otherBuyer.send).not.toHaveBeenCalled();
  });

  it.each([
    ['listing', 'draft'], ['listing', 'history'], ['buyer', 'draft'], ['buyer', 'history'],
  ] as const)('keeps the previous %s binding’s %s out of every replacement adapter read', async (replaced, selection) => {
    const f = fixture();
    const previousRead = vi.spyOn(f.adapter, 'readAvailability');
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    if (selection === 'history') {
      click('Ask allAI');
      await settle();
      selectTurn(0);
    } else {
      click(copy.contact);
    }
    expect(panelQuestion()).toBe(exact);
    const previousTarget = previousRead.mock.lastCall![0];

    const listing = replaced === 'listing'
      ? { ...listingScope, resourceId: 'listing-b', destination: '/listings/beta', flowId: 'listing-b-flow' }
      : { ...listingScope, generation: 'replacement-visit', flowId: 'buyer-b-flow' };
    const slug = replaced === 'listing' ? 'beta' : 'alpha';
    function replaceBinding() {
      if (replaced === 'buyer') advanceAuthSessionOwner(false);
      const next = fixture(replaced === 'buyer' ? 'replacement-buyer' : buyer, listing);
      const readAvailability = vi.spyOn(next.adapter, 'readAvailability');
      view.rerender(widget(next.admission, next.model, listing.resourceId, slug));
      return { next, readAvailability };
    }
    let replacement!: ReturnType<typeof replaceBinding>;
    act(() => {
      replacement = replaceBinding();
    });
    await settle();
    expect(replacement.readAvailability).not.toHaveBeenCalled();
    expect(questionInput().value).toBe('');
    edit('Synthetic first edit');
    edit(other);
    click(copy.contact);
    expect(panelQuestion()).toBe(other);
    expect(replacement.readAvailability).toHaveBeenCalled();
    for (const [target] of replacement.readAvailability.mock.calls) {
      expect(target.text).toBe(other);
      expect(target.question).not.toEqual(previousTarget.question);
    }
    expect(replacement.next.send).not.toHaveBeenCalled();
  });
});
