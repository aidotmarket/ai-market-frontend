// @vitest-environment jsdom

import { StrictMode, useLayoutEffect } from 'react';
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
  const readAvailability = vi.fn<ListingContactAdapter['readAvailability']>(target =>
    changes.get(target.kind === 'draft' ? target.draft.question.id : `turn:${target.ordinal}`) ?? 'ready',
  );
  const setAvailability = (questionId: string, value: ReturnType<typeof readAvailability>) => {
    changes.set(questionId, value);
    version += 1;
    listeners.forEach(listener => listener());
  };
  const send = vi.fn<Extract<ListingContactAdapter, { accountId: string }>['send']>().mockResolvedValue(undefined);
  const startAuth = vi.fn<Extract<ListingContactAdapter, { accountId: null }>['startAuth']>(
    (_choice, target) => setAvailability(target.kind === 'draft' ? target.draft.question.id : `turn:${target.ordinal}`, 'pending'),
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
  return { model, scope, ready, reader, adapter, send, startAuth, setAvailability, readAvailability };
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
  it.each(['no_matches', 'answer_unverified'] as const)('offers exact seller contact for %s and preserves later edits', async outcome => {
    const f = fixture();
    f.streamQuestion.mockResolvedValueOnce({ outcome });
    render(widget(f.admission, f.model));
    await settle();
    expect(screen.getByRole('button', { name: copy.contact })).toBeTruthy();
    edit(exact);
    click('Ask allAI');
    await settle();
    expect(screen.getByText(copy.noVerifiedAnswer)).toBeTruthy();
    expect(screen.queryByText('Contact support')).toBeNull();
    edit(other);
    selectTurn(0);
    expect(panelQuestion()).toBe(exact);
    expect(questionInput().value).toBe(other);
    click(copy.send);
    const [target, attempt] = f.send.mock.calls[0];
    expect(target).toEqual({ kind: 'turn', ordinal: 1, text: exact });
    expect(status()).toBe(copy.pending);
    await report(f, { attempt, turnOrdinal: 1, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    click(copy.contact);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it('keeps seller contact after a verified answer and promotes the original receipt to its turn', async () => {
    const f = fixture();
    const encoder = new TextEncoder();
    f.streamQuestion.mockResolvedValueOnce({ body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: answer\ndata: {"text":"Synthetic answer"}\n\nevent: done\ndata: {"outcome":"answer"}\n\n'));
        controller.close();
      },
    }) });
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const [, attempt] = f.send.mock.calls[0];
    click('Ask allAI');
    await settle();
    expect(screen.getByText('Synthetic answer')).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.contact })).toBeTruthy();
    expect(f.model.read({ kind: 'turn', ordinal: 1 })).toEqual({ outcome: 'pending', canIssue: false });
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    await report(f, { attempt, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pending', 'receipt owner'], ['unknown', 'receipt owner'], ['pending', 'adapter'], ['unknown', 'adapter'],
  ] as const)('retains a restored %s draft through %s withdrawal, edits and remount', async (outcome, dependency) => {
    const f = fixture();
    const original = render(widget(f.admission, null));
    edit(exact);
    original.unmount();

    const replacement = binding(buyer);
    const attempt = { question: { id: 'draft:1', draftRevision: 1 }, number: 1, commandId: 'original-issue' };
    replacement.reader.mockResolvedValue(replacement.ready({ attempt, outcome }));
    const refresh = vi.spyOn(replacement.model, 'refresh');
    const restored = f.restore(replacement.adapter);
    const view = render(widget(restored, replacement.model));
    await settle();
    expect(refresh).toHaveBeenCalledWith({ scope: replacement.scope, question: attempt.question, text: exact });
    click(copy.contact);
    expect(status()).toBe(copy[outcome]);
    expect(sendButton()).toBeNull();

    replacement.readAvailability.mockClear();
    view.rerender(dependency === 'receipt owner' ? widget(restored, null)
      : widget({ ...restored, sellerContact: undefined }, replacement.model));
    edit(other);
    expect(questionInput().value).toBe(other);
    expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
    expect(replacement.adapter.readAvailability).not.toHaveBeenCalled();
    view.unmount();

    render(widget(restored, replacement.model));
    await settle();
    click(copy.viewContactStatus);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy[outcome]);
    expect(sendButton()).toBeNull();
    await report(replacement, { attempt, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    expect(panelQuestion()).toBe(exact);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    click(copy.contact);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    expect(sendButton()?.disabled).toBe(false);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    expect(f.streamQuestion).not.toHaveBeenCalled();
    expect(replacement.send).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('associates a late initial readback with the draft supplied to the replacement owner', async () => {
    const f = fixture();
    const initial = render(widget(f.admission, null));
    edit(exact);
    initial.unmount();

    const replacement = binding(buyer);
    const attempt = { question: { id: 'draft:1', draftRevision: 1 }, number: 1, commandId: 'original-issue' };
    let reply!: (result: ReturnType<typeof replacement.ready>) => void;
    replacement.reader.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
    const restored = f.restore(replacement.adapter);
    const view = render(widget(restored, replacement.model));
    view.rerender(widget(restored, null));
    edit(other);
    view.unmount();

    const pending = replacement.ready({ attempt, outcome: 'pending' });
    replacement.reader.mockResolvedValue(pending);
    render(widget(restored, replacement.model));
    await act(async () => reply(pending));
    click(copy.viewContactStatus);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    expect(questionInput().value).toBe(other);
    expect(replacement.send).not.toHaveBeenCalled();
  });

  const withdrawalCases = [
    ['adapter', 'same mount'], ['receipt owner', 'same mount'],
    ['adapter', 'before Ask'], ['adapter then owner', 'before Ask'], ['owner then adapter', 'before Ask'],
    ['adapter', 'after Ask'], ['receipt owner', 'after Ask'],
    ['adapter then owner', 'after Ask'], ['owner then adapter', 'after Ask'],
  ] as const;

  it.each((['pending', 'unknown'] as const).flatMap(outcome =>
    withdrawalCases.map(([withdrawal, remount]) => [outcome, withdrawal, remount] as const)))(
    'promotes a %s draft through %s withdrawal with remount timing %s', async (outcome, withdrawal, remount) => {
      const f = fixture();
      if (outcome === 'unknown') f.send.mockRejectedValueOnce(new Error('Synthetic lost acknowledgement'));
      const reserve = vi.spyOn(f.model, 'reserve');
      let view = render(widget(f.admission, f.model));
      await settle();
      edit(exact);
      click(copy.contact);
      click(copy.send);
      await settle();
      const [, attempt] = f.send.mock.calls[0];
      expect(status()).toBe(copy[outcome]);

      const restored = f.restore();
      const withdrawn = { ...restored, sellerContact: undefined };
      const ownerFirst = withdrawal === 'receipt owner' || withdrawal === 'owner then adapter';
      view.rerender(ownerFirst ? widget(restored, null) : widget(withdrawn, f.model));
      expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
      if (withdrawal === 'adapter then owner' || withdrawal === 'owner then adapter') {
        view.rerender(widget(withdrawn, null));
      }
      if (remount === 'before Ask') {
        view.unmount();
        view = render(widget(withdrawn, f.model));
      }
      expect(screen.queryByRole('region', { name: copy.question })).toBeNull();
      expect(questionInput().value).toBe(exact);
      click('Ask allAI');
      await settle();
      expect(f.streamQuestion).toHaveBeenCalledTimes(1);
      expect(questionInput().readOnly).toBe(false);
      edit(other);
      f.reader.mockResolvedValue(f.ready({ attempt, outcome }));
      if (remount === 'after Ask') {
        view.unmount();
        view = render(widget(restored, f.model));
      } else {
        view.rerender(widget(restored, f.model));
      }
      await settle();
      selectTurn(0);
      expect(panelQuestion()).toBe(exact);
      const staleSend = sendButton();
      if (staleSend) fireEvent.click(staleSend);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(status()).toBe(copy[outcome]);
      expect(sendButton()).toBeNull();
      expect(screen.queryByRole('button', { name: copy.viewContactStatus })).toBeNull();
      await report(f, { attempt, outcome: 'delivered' });
      expect(status()).toBe(copy.delivered);
      expect(sendButton()).toBeNull();
      expect(questionInput().value).toBe(other);
      click(copy.contact);
      expect(panelQuestion()).toBe(other);
      expect(status()).toBeUndefined();
      expect(sendButton()?.disabled).toBe(false);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(1);
    });

  it('links identical questions by their original draft revision', async () => {
    const f = fixture();
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click('Ask allAI');
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const [, attempt] = f.send.mock.calls[0];
    expect(attempt.question).toEqual({ id: 'draft:3', draftRevision: 3 });

    view.unmount();
    const remounted = render(widget({ ...f.restore(), sellerContact: undefined }, f.model));
    click('Ask allAI');
    await settle();
    f.reader.mockResolvedValue(f.ready({ attempt, outcome: 'delivered' }));
    remounted.rerender(widget(f.restore(), f.model));
    await settle();
    selectTurn(0);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBeUndefined();
    expect(sendButton()?.disabled).toBe(false);
    selectTurn(1);
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.delivered);
    expect(sendButton()).toBeNull();
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it.each(['replacement owner', 'mismatched seller'] as const)(
    'blocks an ambiguous history send after remount with a %s until readback links the receipt', async mismatch => {
      const f = fixture();
      const view = render(widget(f.admission, f.model));
      await settle();
      edit(exact);
      click(copy.contact);
      click(copy.send);
      const [, attempt] = f.send.mock.calls[0];
      view.unmount();

      const restored = mismatch === 'replacement owner' ? binding(buyer) : f;
      const reserve = vi.spyOn(restored.model, 'reserve');
      await report(restored, { attempt, outcome: 'delivered' });
      const incomplete = mismatch === 'replacement owner'
        ? { ...f.restore(), sellerContact: undefined }
        : f.restore({ ...f.adapter, scope: { ...f.scope, sellerId: 'different-seller' } });
      const remounted = render(widget(incomplete, restored.model));
      expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
      click('Ask allAI');
      await settle();
      edit(exact);
      click('Ask allAI');
      await settle();
      edit(other);

      remounted.rerender(widget(f.restore(restored.adapter), restored.model));
      await settle();
      selectTurn(0);
      expect(panelQuestion()).toBe(exact);
      const ambiguousSend = sendButton();
      if (ambiguousSend) fireEvent.click(ambiguousSend);
      expect(reserve).not.toHaveBeenCalled();
      expect(status()).toBe(copy.unavailable);
      expect(sendButton()?.disabled ?? true).toBe(true);
      selectTurn(1);
      expect(panelQuestion()).toBe(exact);
      expect(status()).toBeUndefined();
      expect(sendButton()?.disabled).toBe(false);
      selectTurn(0);
      await report(restored, { attempt, turnOrdinal: 1, outcome: 'delivered' });
      expect(status()).toBe(copy.delivered);
      expect(sendButton()).toBeNull();
      expect(questionInput().value).toBe(other);
      expect(f.send).toHaveBeenCalledTimes(1);
      if (restored !== f) expect(restored.send).not.toHaveBeenCalled();
    });

  it('shows a signed-in waiting status when there is no receipt', async () => {
    const f = fixture();
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    act(() => f.setAvailability('draft:1', 'pending'));
    click(copy.contact);
    expect(status()).toBe('Seller contact is getting ready.');
    expect(sendButton()?.disabled).toBe(true);
    expect(f.send).not.toHaveBeenCalled();
  });

  it('shows unavailability when the owner rejects the command reservation', async () => {
    const f = fixture();
    const occupied = { question: { id: 'draft:9', draftRevision: 9 }, number: 1, commandId: 'synthetic-command-1' };
    f.reader.mockResolvedValue(f.ready({ attempt: occupied, outcome: 'delivered' }));
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    expect(status()).toBe(copy.unavailable);
    expect(f.send).not.toHaveBeenCalled();
    click(copy.send);
    expect(status()).toBe(copy.pending);
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it.each(['held', 'failed'] as const)('shows authoritative %s after a rejected reservation', async outcome => {
    const f = fixture();
    const occupied = { question: { id: 'draft:9', draftRevision: 9 }, number: 1, commandId: 'synthetic-command-1' };
    f.reader.mockResolvedValue(f.ready({ attempt: occupied, outcome: 'delivered' }));
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    expect(status()).toBe(copy.unavailable);
    const attempt = { question: { id: 'draft:1', draftRevision: 1 }, number: 1, commandId: 'original-issue' };
    await report(f, { attempt, outcome });
    expect(status()).toBe(copy[outcome]);
    expect(sendButton()?.disabled).toBe(false);
    expect(panelQuestion()).toBe(exact);
    expect(f.send).not.toHaveBeenCalled();
  });

  it.each(['google', 'email-signup', 'sign-in'] as const)('starts %s only on explicit consent and disarms on remount', async kind => {
    const f = fixture(null);
    const view = render(<StrictMode>{widget(f.admission, f.model)}</StrictMode>);
    edit(exact);
    click(copy.contact);
    expect(panelQuestion()).toBe(exact);
    expect(screen.getByText(copy.authConsent)).toBeTruthy();
    click(copy.signInToggle);
    expect(f.startAuth).not.toHaveBeenCalled();
    if (kind === 'sign-in') {
      click(copy.signIn);
    } else {
      click(copy.signUpToggle);
      if (kind === 'google') click(copy.google);
      else {
        const email = within(panel()).getByRole('textbox', { name: copy.email });
        fireEvent.change(email, { target: { value: 'buyer@example.test' } });
        click(copy.emailSignup);
      }
    }
    const [choice, target, signal] = f.startAuth.mock.calls[0];
    expect(choice).toEqual(kind === 'email-signup' ? { kind, email: 'buyer@example.test' } : { kind });
    expect(target).toMatchObject({ kind: 'draft', draft: { text: exact } });
    expect(status()).toBe(copy.authPending);
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    const signedIn = binding(buyer);
    f.switchBuyer(signedIn);
    render(widget(f.restore(signedIn.adapter), signedIn.model));
    await settle();
    expect(questionInput().value).toBe(exact);
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    expect(signedIn.send).not.toHaveBeenCalled();
  });

  it('reflects confirmed completion in the original widget without another submit', async () => {
    const f = fixture(null);
    const view = render(widget(f.admission, f.model));
    edit(exact);
    click(copy.contact);
    click(copy.google);
    const [, target] = f.startAuth.mock.calls[0];
    if (target.kind !== 'draft') throw new Error('Expected the direct draft');
    const signedIn = binding(buyer);
    const attempt = { question: target.draft.question, number: 1, commandId: 'authenticated-issue' };
    signedIn.reader.mockResolvedValue(signedIn.ready({ attempt, outcome: 'pending' }));
    act(() => {
      f.switchBuyer(signedIn);
      view.rerender(widget(f.restore(signedIn.adapter), signedIn.model));
    });
    await settle();
    expect(panelQuestion()).toBe(exact);
    expect(status()).toBe(copy.pending);
    expect(sendButton()).toBeNull();
    await report(signedIn, { attempt, outcome: 'delivered' });
    expect(status()).toBe(copy.delivered);
    expect(sendButton()).toBeNull();
    expect(f.startAuth).toHaveBeenCalledTimes(1);
    expect(signedIn.send).not.toHaveBeenCalled();
  });

  it('blocks adapter calls for a mismatched receipt owner, destination or session generation', async () => {
    const f = fixture();
    const view = render(widget(f.admission, null));
    edit(exact);
    view.rerender(widget(f.admission, binding(buyer).model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    const wrongDestination = { ...f.adapter, scope: { ...f.scope, destination: '/listings/beta' } };
    view.rerender(widget(f.restore(wrongDestination), f.model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    const wrongSession = { ...f.adapter, scope: { ...f.scope, sessionGeneration: 'old-session' } };
    view.rerender(widget(f.restore(wrongSession), f.model));
    expect(screen.queryByRole('button', { name: copy.contact })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    expect(f.reader).not.toHaveBeenCalled();
    expect(f.readAvailability).not.toHaveBeenCalled();
  });

  it.each(['held', 'failed', 'unknown'] as const)('shows exact %s status and leaves the draft editable', async outcome => {
    const f = fixture();
    if (outcome === 'unknown') f.send.mockRejectedValueOnce(new Error('Synthetic lost acknowledgement'));
    const reserve = vi.spyOn(f.model, 'reserve');
    render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const [, attempt] = f.send.mock.calls[0];
    expect(reserve).toHaveBeenCalledWith({ kind: 'draft', question: attempt.question }, attempt.commandId,
      { scope: f.scope, question: attempt.question, text: exact });
    if (outcome === 'unknown') await settle();
    else await report(f, { attempt, outcome });
    expect(status()).toBe(copy[outcome]);
    expect(questionInput().value).toBe(exact);
    if (outcome === 'unknown') expect(sendButton()).toBeNull();
    else expect(sendButton()?.disabled).toBe(false);
    edit(other);
    expect(panelQuestion()).toBe(other);
    expect(status()).toBeUndefined();
    expect(f.send).toHaveBeenCalledTimes(1);
  });

  it('uses the adapter availability and never treats unreadable receipts as delivery', async () => {
    const f = fixture();
    f.reader.mockResolvedValue({ status: 'unavailable' });
    render(widget(f.admission, f.model));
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
    expect(f.send).not.toHaveBeenCalled();
  });

  it.each(['listing', 'visitor'] as const)('withholds old text on every commit and adapter read after %s replacement', async change => {
    const f = fixture();
    const view = render(widget(f.admission, f.model));
    await settle();
    edit(exact);
    click(copy.contact);
    click(copy.send);
    const [, attempt] = f.send.mock.calls[0];
    edit(other);

    const draftValues: string[] = [];
    function InspectCommit() {
      useLayoutEffect(() => {
        draftValues.push(questionInput().value);
        expect(screen.queryByText(exact)).toBeNull();
        expect(screen.queryByText(copy.pending)).toBeNull();
      });
      return null;
    }
    const scope = change === 'listing'
      ? { ...listingScope, resourceId: 'listing-b', destination: '/listings/beta', flowId: 'flow-b' }
      : { ...listingScope, visitId: 'visit-b', flowId: 'flow-b' };
    let next!: ReturnType<typeof fixture>;
    act(() => {
      next = fixture(buyer, scope);
      // A sibling layout effect observes the intermediate DOM before further layout updates flush.
      view.rerender(<>{widget(next.admission, next.model, scope.resourceId, change === 'listing' ? 'beta' : 'alpha')}<InspectCommit /></>);
    });
    expect(draftValues).toEqual(['']);
    await report(f, { attempt, outcome: 'delivered' });
    expect(screen.queryByText(copy.delivered)).toBeNull();
    expect(next.adapter.readAvailability).not.toHaveBeenCalled();
    expect(questionInput().value).toBe('');
    expect(next.send).not.toHaveBeenCalled();
  });
});
