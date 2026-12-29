// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authSessionOwner } from '@/lib/auth-session-owner';
import { openCheckpoint, type CheckpointOptions } from '@/lib/continuity/checkpoint';
import { ListingConflictText, ListingContinuity, type ListingAdmission, type ListingConflictTextValue } from '@/lib/continuity/listing';
import { ListingAdmissionInput } from '@/lib/continuity/listing-admission';
import { ANONYMOUS_ALLAI_LOCALES, anonymousAllAIResources, type AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import type { ListingInformationLinks } from './ListingSellerQuestion';
import InquiryWidget from './InquiryWidget';

const conversations = vi.hoisted(() => ({ createInquiry: vi.fn(), getConversation: vi.fn(), replyToConversation: vi.fn() }));
vi.mock('@/api/conversations', () => conversations);

const en = anonymousAllAIResources('en').listingRecovery;
const destination = '/listings/alpha';

function auth(accountId: string | null) {
  useAuthStore.setState({
    user: accountId ? { id: accountId } as User : null, token: accountId ? 'synthetic-token' : null,
    isAuthenticated: Boolean(accountId), hydrated: true,
  });
}

function fixture(remaining = 60_000) {
  const scope = {
    kind: 'listing', resourceId: 'listing-a', destination, visitId: 'visit', generation: 'visit-generation', flowId: 'flow',
  } as const;
  const credential = 'a7'.repeat(32);
  const key = new Uint8Array(32).fill(17);
  const grant = {
    status: 'active', scope, credential, accountId: null, sessionGeneration: 'session-one',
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
  const clock = vi.fn<NonNullable<ListingAdmission['qualifiedClock']>>(deadline => Date.now() >= deadline ? 'expired' : 'active');
  const sampleRemaining = vi.fn(() => remaining);
  const admission: ListingAdmission = {
    options, credential, key, streamQuestion, authOwner: authSessionOwner(), operation: 'start',
    qualifiedClock: clock, qualifiedSampleRemaining: sampleRemaining,
  };
  const restore = (extra: Partial<ListingAdmission> = {}): ListingAdmission =>
    ({ ...admission, operation: 'restore', authOwner: authSessionOwner(), ...extra });
  const snapshot = () => {
    const opened = openCheckpoint(options, 'restore', credential, key);
    if (opened.status !== 'ready') throw new Error(opened.status);
    const read = opened.checkpoint.read();
    opened.checkpoint.release();
    if (read.status !== 'active' || read.snapshot.kind !== 'listing') throw new Error(read.status);
    return read.snapshot;
  };
  return { admission, restore, snapshot, clock, sampleRemaining, storage, scope, slot: 'ai-market:continuity:flow' };
}

type Input = NonNullable<React.ContextType<typeof ListingAdmissionInput>>;
function widget(admission: ListingAdmission | null, extra: {
  links?: ListingInformationLinks; input?: Input | null; held?: ListingConflictTextValue;
} = {}) {
  return (
    <ListingAdmissionInput.Provider value={extra.input ?? null}>
      <ListingContinuity.Provider value={admission}>
        <ListingConflictText.Provider value={extra.held}>
          <InquiryWidget listingId="listing-a" listingSlug="alpha" listingTitle="Synthetic listing" {...extra.links} />
        </ListingConflictText.Provider>
      </ListingContinuity.Provider>
    </ListingAdmissionInput.Provider>
  );
}

function field(copy = en) {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: copy.questionLabel });
}
const edit = (value: string, copy = en) => fireEvent.change(field(copy), { target: { value } });
const copyButtons = (copy = en) => screen.queryAllByRole('button', { name: copy.copyOwnQuestion });
const linkTargets = () => screen.queryAllByRole('link').map(link => link.getAttribute('href'));
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText ? { writeText } : undefined });
}

let visibility: DocumentVisibilityState = 'visible';
function setVisibility(next: DocumentVisibilityState, notify: boolean) {
  visibility = next;
  if (notify) act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

function useLocale(locale: AnonymousAllAILocale) {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale === 'zh-Hans' ? 'zh-CN' : locale === 'es' ? 'es-ES' : 'en-US');
  return anonymousAllAIResources(locale).listingRecovery;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  auth(null);
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  window.history.replaceState(null, '', destination);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { clipboard?: unknown }).clipboard;
  expect(conversations.createInquiry).not.toHaveBeenCalled();
});

/** Ends the private Q&A while the customer's unsent text is in the box. */
function endedWithDraft(text = 'My unsent question about coverage', remaining?: number, copy = en) {
  const f = fixture(remaining);
  const view = render(widget(f.admission));
  edit(text, copy);
  f.clock.mockReturnValue('expired');
  fireEvent.focus(window);
  expect(field(copy).value).toBe(text);
  expect(screen.getByText(copy.qaEndedWithDraft)).toBeTruthy();
  return { f, view, text };
}

function expectEndedWithoutText(copy = en) {
  expect(field(copy).value).toBe('');
  expect(screen.getByText(copy.qaEnded)).toBeTruthy();
  expect(screen.queryByText(copy.qaEndedWithDraft)).toBeNull();
  expect(copyButtons(copy)).toHaveLength(0);
  expect(screen.queryByText(copy.ownQuestionCopied)).toBeNull();
  expect(screen.queryByText(copy.ownQuestionSelected)).toBeNull();
  expect(screen.getByRole('link', { name: copy.publicListingDetails }).getAttribute('href')).toBe('#listing-details');
}

describe('ended with the customer\'s own text visible', () => {
  it('offers exactly one working copy action and copies exactly the visible text without touching storage or time', async () => {
    const { f, text } = endedWithDraft();
    expect(copyButtons()).toHaveLength(1);
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([en.copyOwnQuestion]);
    expect(screen.queryByRole('link')).toBeNull();
    const sampleCalls = f.sampleRemaining.mock.calls.length;
    const storageCalls = [f.storage.getItem, f.storage.setItem, f.storage.removeItem].map(mock => mock.mock.calls.length);
    const clockCalls = f.clock.mock.calls.length;
    const writeText = vi.fn(async (_text: string) => undefined);
    stubClipboard(writeText);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
    expect(screen.getByText(en.ownQuestionCopied).getAttribute('role')).toBe('status');
    // The check reads no checkpoint, asks for no new sample and re-arms nothing.
    expect(f.sampleRemaining.mock.calls.length).toBe(sampleCalls);
    expect([f.storage.getItem, f.storage.setItem, f.storage.removeItem].map(mock => mock.mock.calls.length)).toEqual(storageCalls);
    expect(f.clock.mock.calls.length).toBe(clockCalls);
  });

  it.each(['refused', 'missing'] as const)('selects the visible text with a confirmation when the clipboard is %s', async clipboard => {
    const { text } = endedWithDraft();
    const refused = vi.fn(async (_text: string) => { throw new DOMException('Denied', 'NotAllowedError'); });
    stubClipboard(clipboard === 'refused' ? refused : undefined);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    if (clipboard === 'refused') expect(refused).toHaveBeenCalledExactlyOnceWith(text);
    expect(screen.getByText(en.ownQuestionSelected).getAttribute('role')).toBe('status');
    const box = field();
    expect(document.activeElement).toBe(box);
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(text);
  });

  type Loss = 'route' | 'hidden tab' | 'sample time elapsed' | 'auth owner' | 'admission withdrawn';
  it.each<Loss>(['route', 'hidden tab', 'sample time elapsed', 'auth owner', 'admission withdrawn'])(
    'copies nothing and removes the text when authority is lost between render and click: %s', async loss => {
      const { f, view, text } = endedWithDraft();
      const button = copyButtons()[0];
      const writes = f.storage.setItem.mock.calls.length;
      const writeText = vi.fn(async (_text: string) => undefined);
      stubClipboard(writeText);
      if (loss === 'route') window.history.replaceState(null, '', '/listings/elsewhere');
      if (loss === 'hidden tab') setVisibility('hidden', false);
      if (loss === 'sample time elapsed') {
        const real = performance.now.bind(performance);
        vi.spyOn(performance, 'now').mockImplementation(() => real() + 60_001);
      }
      if (loss === 'auth owner') {
        const { advanceAuthSessionOwner } = await import('@/lib/auth-session-owner');
        advanceAuthSessionOwner(false);
      }
      if (loss === 'admission withdrawn') {
        // The provider withdrew the admission before the click.
        view.rerender(widget(null));
      }
      if (button.isConnected) await act(async () => { fireEvent.click(button); });
      expect(writeText).not.toHaveBeenCalled();
      if (loss === 'hidden tab') setVisibility('visible', true);
      if (loss === 'route') window.history.replaceState(null, '', destination);
      expect(screen.queryByText(text)).toBeNull();
      expect(field().value).toBe('');
      expect(copyButtons()).toHaveLength(0);
      expect(screen.queryByText(en.ownQuestionCopied)).toBeNull();
      if (loss === 'route' || loss === 'hidden tab' || loss === 'sample time elapsed') expectEndedWithoutText();
      // Withdrawal writes nothing back.
      expect(f.storage.setItem).toHaveBeenCalledTimes(writes);
    });

  it('selects nothing and removes the text when authority is lost between the click and the fallback', async () => {
    const { text } = endedWithDraft();
    const refused = vi.fn(async (_text: string) => {
      window.history.replaceState(null, '', '/listings/elsewhere');
      throw new DOMException('Denied', 'NotAllowedError');
    });
    stubClipboard(refused);
    const box = field();
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(refused).toHaveBeenCalledExactlyOnceWith(text);
    expect(document.activeElement).not.toBe(box);
    expect(box.selectionEnd - box.selectionStart).toBe(0);
    window.history.replaceState(null, '', destination);
    expect(screen.queryByText(en.ownQuestionSelected)).toBeNull();
    expectEndedWithoutText();
  });

  it('removes the text and its action when the bounded hold ends while visible, and a copy does not extend it', async () => {
    const { text } = endedWithDraft('Text held only for a short sample', 150);
    const writeText = vi.fn(async (_text: string) => undefined);
    stubClipboard(writeText);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
    await wait(60);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(writeText).toHaveBeenCalledTimes(2);
    await wait(140);
    expectEndedWithoutText();
    expect(screen.queryByText(text)).toBeNull();
  });

  it('shows no text and no copy action while the tab is hidden, and does not bring the text back', async () => {
    const { text } = endedWithDraft();
    setVisibility('hidden', true);
    expect(field().value).toBe('');
    expect(copyButtons()).toHaveLength(0);
    expect(screen.queryByText(text)).toBeNull();
  });

  it('offers one copy action, not two, when a writer conflict is also shown', () => {
    const f = fixture();
    const conflict = { current: () => true, subscribe: () => () => {} };
    render(widget({ ...f.admission, writerConflict: conflict }));
    edit('Conflicted unsent question');
    f.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expect(screen.getByText(en.writerConflict)).toBeTruthy();
    expect(copyButtons()).toHaveLength(1);
  });
});

describe('unavailable with the customer\'s own text visible', () => {
  const text = 'Typed before Q&A stopped in this tab';
  function input(overrides: Partial<Input> = {}, pending = false): Input {
    return {
      canEdit: () => false, edit: vi.fn(), observeResource: vi.fn(),
      entry: { listingId: 'listing-a', destination, question: text, pending },
      entryCurrent: vi.fn(() => true), ...overrides,
    };
  }

  it('offers exactly one working copy action that rechecks the exact entry first', async () => {
    const value = input();
    render(widget(null, { input: value }));
    expect(screen.getByText(en.qaUnavailableWithText)).toBeTruthy();
    expect(field().value).toBe(text);
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([en.copyOwnQuestion]);
    expect(screen.queryByRole('link')).toBeNull();
    const writeText = vi.fn(async (_text: string) => undefined);
    stubClipboard(writeText);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(value.entryCurrent).toHaveBeenCalledWith({ listingId: 'listing-a', destination }, text);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
    expect(screen.getByText(en.ownQuestionCopied)).toBeTruthy();
  });

  it.each(['refused', 'missing'] as const)('selects the entry text when the clipboard is %s', async clipboard => {
    render(widget(null, { input: input() }));
    stubClipboard(clipboard === 'refused' ? async () => { throw new Error('Denied'); } : undefined);
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    const box = field();
    expect(document.activeElement).toBe(box);
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(text);
    expect(screen.getByText(en.ownQuestionSelected)).toBeTruthy();
  });

  function expectUnavailableWithoutText() {
    expect(field().value).toBe('');
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText(en.qaUnavailable)).toBeTruthy();
    expect(copyButtons()).toHaveLength(0);
    expect(screen.queryByText(en.ownQuestionCopied)).toBeNull();
    expect(screen.queryByText(en.ownQuestionSelected)).toBeNull();
    expect(linkTargets()).toEqual(['#listing-details']);
  }

  it.each(['entry withdrawn', 'hidden tab'] as const)(
    'copies nothing and removes the text when authority is lost between render and click: %s', async loss => {
      const value = input();
      render(widget(null, { input: value }));
      const writeText = vi.fn(async (_text: string) => undefined);
      stubClipboard(writeText);
      if (loss === 'entry withdrawn') vi.mocked(value.entryCurrent!).mockReturnValue(false);
      else setVisibility('hidden', false);
      await act(async () => { fireEvent.click(copyButtons()[0]); });
      expect(writeText).not.toHaveBeenCalled();
      if (loss === 'hidden tab') setVisibility('visible', true);
      expectUnavailableWithoutText();
    });

  it('selects nothing and removes the text when the entry is withdrawn between the click and the fallback', async () => {
    const value = input();
    vi.mocked(value.entryCurrent!).mockReturnValueOnce(true).mockReturnValue(false);
    render(widget(null, { input: value }));
    const box = field();
    stubClipboard(async () => { throw new Error('Denied'); });
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(value.entryCurrent).toHaveBeenCalledTimes(2);
    expect(document.activeElement).not.toBe(box);
    expectUnavailableWithoutText();
  });

  it('shows no own text or copy action while opening, or while hidden', () => {
    const view = render(widget(null, { input: input({}, true) }));
    expect(screen.getByText(en.openingQa)).toBeTruthy();
    expect(copyButtons()).toHaveLength(0);
    expect(screen.queryByRole('link')).toBeNull();
    view.unmount();
    setVisibility('hidden', false);
    render(widget(null, { input: input() }));
    expect(field().value).toBe('');
    expect(copyButtons()).toHaveLength(0);
  });
});

describe('withdrawn conflict text', () => {
  it('copies nothing once the held text lost its authority and never shows it again through another state', async () => {
    const own = 'This tab\'s own conflicted text';
    let current = true;
    const held: ListingConflictTextValue = { listingId: 'listing-a', destination, question: own, stillCurrent: () => current };
    const view = render(widget(null, { held }));
    expect(screen.getByText(en.writerConflictReloaded)).toBeTruthy();
    expect(copyButtons()).toHaveLength(1);
    const writeText = vi.fn(async (_text: string) => undefined);
    stubClipboard(writeText);
    current = false;
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(writeText).not.toHaveBeenCalled();
    // The provider withdraws the held text; no ended or unavailable state shows it or offers to copy it.
    view.rerender(widget(null, { held: undefined }));
    expect(screen.queryByText(own)).toBeNull();
    expect(field().value).toBe('');
    expect(copyButtons()).toHaveLength(0);
    expect(screen.getByText(en.qaUnavailable)).toBeTruthy();
    expect(linkTargets()).toEqual(['#listing-details']);
  });

  it('selects nothing when the held text is withdrawn between the click and the fallback', async () => {
    const own = 'Held text withdrawn mid-copy';
    let checks = 0;
    const held: ListingConflictTextValue = { listingId: 'listing-a', destination, question: own, stillCurrent: () => ++checks === 1 };
    render(widget(null, { held }));
    const box = field();
    stubClipboard(async () => { throw new Error('Denied'); });
    await act(async () => { fireEvent.click(copyButtons()[0]); });
    expect(checks).toBe(2);
    expect(document.activeElement).not.toBe(box);
    expect(screen.queryByText(en.ownQuestionSelected)).toBeNull();
  });
});

describe('ended or unavailable with no text', () => {
  const schemas = [undefined, '#listing-schema', '#listing-key-fields'] as const;
  const docs = [undefined, '#technical-documentation', '#listing-documentation'] as const;
  const samples = [undefined, '#listing-sample-files', '#listing-sample-preview'] as const;
  const combinations = schemas.flatMap(schemaHref => docs.flatMap(documentationHref =>
    samples.map(sampleHref => ({ schemaHref, documentationHref, sampleHref }))));

  it.each(combinations.flatMap(links => (['ended', 'unavailable'] as const).map(state => ({ state, ...links }))))(
    '$state: always links the public listing details first (schema $schemaHref, docs $documentationHref, sample $sampleHref)',
    links => {
      const { state, ...sections } = links;
      if (state === 'ended') {
        const f = fixture();
        render(widget(f.admission, { links: sections }));
        f.clock.mockReturnValue('expired');
        fireEvent.focus(window);
        expect(screen.getByText(en.qaEnded)).toBeTruthy();
      } else {
        render(widget(null, { links: sections }));
        expect(screen.getByText(en.qaUnavailable)).toBeTruthy();
      }
      expect(copyButtons()).toHaveLength(0);
      expect(screen.queryAllByRole('button')).toHaveLength(0);
      const details = screen.getByRole('link', { name: en.publicListingDetails });
      expect(details.getAttribute('href')).toBe('#listing-details');
      expect(linkTargets()).toEqual(['#listing-details', sections.schemaHref, sections.documentationHref, sections.sampleHref]
        .filter(Boolean));
    });

  it('follows the details link to an existing target and moves keyboard focus there', () => {
    const target = document.createElement('div');
    target.id = 'listing-details';
    target.tabIndex = -1;
    document.body.prepend(target);
    try {
      render(widget(null));
      const link = screen.getByRole('link', { name: en.publicListingDetails });
      link.focus();
      expect(document.activeElement).toBe(link);
      fireEvent.click(link);
      expect(document.activeElement).toBe(target);
    } finally {
      target.remove();
    }
  });
});

describe('localized in every supported locale', () => {
  it.each(ANONYMOUS_ALLAI_LOCALES)('%s: ended and unavailable states, their actions and the field', async locale => {
    const copy = useLocale(locale);
    const { view, text } = endedWithDraft('Pregunta / 问题 / question text', undefined, copy);
    expect(field(copy).getAttribute('placeholder')).toBe(copy.questionPlaceholder);
    expect(screen.getByRole('heading', { name: copy.askQuestionTitle })).toBeTruthy();
    expect(copyButtons(copy)).toHaveLength(1);
    stubClipboard(undefined);
    await act(async () => { fireEvent.click(copyButtons(copy)[0]); });
    expect(screen.getByText(copy.ownQuestionSelected)).toBeTruthy();
    view.unmount();

    const empty = fixture();
    const second = render(widget(empty.admission));
    expect(screen.getByRole('button', { name: copy.askAllAI })).toBeTruthy();
    empty.clock.mockReturnValue('expired');
    fireEvent.focus(window);
    expectEndedWithoutText(copy);
    second.unmount();

    render(widget(null, { input: {
      canEdit: () => false, edit: vi.fn(), observeResource: vi.fn(), entryCurrent: () => true,
      entry: { listingId: 'listing-a', destination, question: text, pending: false },
    } }));
    expect(screen.getByText(copy.qaUnavailableWithText)).toBeTruthy();
    expect(copyButtons(copy)).toHaveLength(1);
    for (const value of Object.values(copy)) expect(value.trim()).not.toBe('');
  });

  it('keeps every customer-visible string in this component distinct per locale where the languages differ', () => {
    const keys = ['askQuestionTitle', 'privateQaLabel', 'questionLabel', 'questionPlaceholder', 'askAllAI', 'checkingPublicInformation',
      'turnInterrupted', 'useThisQuestion', 'openingQa', 'changeNotSaved', 'retrySavingResult', 'keepInterrupted',
      'publicListingDetails', 'signInNotStarted'] as const;
    for (const key of keys) {
      const values = ANONYMOUS_ALLAI_LOCALES.map(locale => anonymousAllAIResources(locale).listingRecovery[key]);
      expect(new Set(values).size, key).toBe(3);
    }
  });
});

describe('sign-in did not start', () => {
  const choice = 'A question I wanted to send to the seller';

  /** Re-delivers the admission after a refused or exhausted departure, with the same seller choice offered again. */
  function returnedToEditor(options: { notStarted: boolean; navigateReturn?: boolean; locale?: AnonymousAllAILocale }) {
    const copy = useLocale(options.locale ?? 'en');
    const f = fixture();
    const view = render(widget(f.admission));
    edit(choice, copy);
    const { revision, draftRevision } = f.snapshot();
    let cleared = false;
    const anonymousReturn = {
      selection: () => ({ scope: f.scope, revision, selection: { kind: 'draft', draftRevision } as const }),
      dismiss: vi.fn(),
      notStarted: vi.fn(() => options.notStarted && !cleared),
      clearNotice: vi.fn(() => { cleared = true; }),
    };
    const navigateReturn = vi.fn(() => false);
    const restored = () => f.restore({
      requirePreparedReturn: true, anonymousReturn, ...(options.navigateReturn !== false && { navigateReturn }),
    });
    view.rerender(widget(restored()));
    return { f, view, copy, anonymousReturn, navigateReturn, restored };
  }

  it.each(ANONYMOUS_ALLAI_LOCALES)('%s: says so beside the sign-in choice it refers to', locale => {
    const { copy } = returnedToEditor({ notStarted: true, locale });
    const group = screen.getByRole('group', { name: copy.sellerDraft });
    const notice = within(group).getByText(copy.signInNotStarted);
    expect(notice.getAttribute('role')).toBe('status');
    expect(within(group).getByText(choice)).toBeTruthy();
    expect(within(group).getByRole('button', { name: copy.sellerSignIn })).toBeTruthy();
    // The notice says "choose an option below": both entry buttons follow it in the same group.
    const buttons = within(group).getAllByRole('button').map(button => button.textContent);
    expect(buttons.indexOf(copy.sellerSignUp)).toBeGreaterThanOrEqual(0);
    expect(notice.compareDocumentPosition(within(group).getByRole('button', { name: copy.sellerSignUp }))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice.compareDocumentPosition(within(group).getByRole('button', { name: copy.sellerSignIn }))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(field(copy).value).toBe(choice);
  });

  it('clears on the next edit and stays cleared after a remount', () => {
    const { view, anonymousReturn, restored } = returnedToEditor({ notStarted: true });
    expect(screen.getByText(en.signInNotStarted)).toBeTruthy();
    edit(`${choice}, edited`);
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
    expect(anonymousReturn.clearNotice).toHaveBeenCalled();
    view.rerender(widget(restored()));
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
  });

  it('clears on the next sign-in attempt', () => {
    const { navigateReturn, anonymousReturn } = returnedToEditor({ notStarted: true });
    fireEvent.click(screen.getByRole('button', { name: en.sellerSignIn }));
    expect(navigateReturn).toHaveBeenCalledTimes(1);
    expect(anonymousReturn.clearNotice).toHaveBeenCalled();
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
  });

  it('clears when the customer cancels the choice it refers to', () => {
    returnedToEditor({ notStarted: true });
    fireEvent.click(within(screen.getByRole('group', { name: en.sellerDraft })).getByRole('button', { name: en.cancel }));
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
  });

  it('is not shown after the customer canceled the departure themselves', () => {
    returnedToEditor({ notStarted: false });
    expect(screen.getByRole('group', { name: en.sellerDraft })).toBeTruthy();
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
  });

  it('is not shown when sign-in is unavailable here, because choosing sign in again would not be possible', () => {
    returnedToEditor({ notStarted: true, navigateReturn: false });
    expect(screen.getByText(en.sellerAuthUnavailable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.sellerSignIn })).toBeNull();
    expect(screen.queryByText(en.signInNotStarted)).toBeNull();
  });
});
