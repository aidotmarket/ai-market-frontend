// @vitest-environment jsdom

import { StrictMode, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as authApi from '@/api/auth';
import { ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import RegisterForm from '@/app/register/RegisterForm';
import { TermsVersionProvider } from '@/components/legal/VersionedTermsCopy';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import type { CheckpointOptions } from '@/lib/continuity/checkpoint';
import type { ListingAdmission, ListingReturnIntent } from '@/lib/continuity/listing';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import type { ListingReturnAdapter } from './ListingReturnBoundary';
import { SupportPrivateBoundary } from './SupportPrivateBoundary';

const router = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn() }));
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
  }) => <a {...props} onClick={event => {
    event.preventDefault();
    let allowed = true;
    onNavigate?.({ preventDefault: () => { allowed = false; } });
    if (allowed) router.link(props.href);
  }} />,
}));
vi.mock('@/api/conversations', () => writes);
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

type Decision = Awaited<ReturnType<ListingReturnAdapter['reconcile']>>;
type Completion = Extract<Decision, { status: 'completed' }>;
const destination = '/listings/alpha';
const buyer = '8a954578-e959-4675-95fc-d808e07d5a31';
const copy = anonymousAllAIResources('en').listingRecovery;
const first = 'Can the source data be sampled? 🧪';
const selected = 'Which regions does this dataset cover? 🌍';
const independent = 'An independent unsent edit 🦉';
const authURL = '/login?redirect=%2Flistings%2Falpha';
const registrationURL = '/register?redirect=%2Flistings%2Falpha';

function auth(accountId: string | null, verified = true) {
  useAuthStore.setState({
    user: accountId ? { id: accountId, email_verified_at: verified ? '2026-12-16T08:30:00Z' : null } as User : null,
    isAuthenticated: Boolean(accountId), hydrated: true, token: accountId ? 'synthetic-token' : null,
  });
}

function fixture() {
  const scope = {
    kind: 'listing', resourceId: 'listing-a', destination, visitId: 'visit', generation: 'generation', flowId: 'flow',
  } as const;
  const credential = 'a7'.repeat(32);
  const now = 100_000;
  const initial = {
    status: 'active', scope, credential, accountId: null, sessionGeneration: 'anonymous',
    startedAt: now, expiresAt: now + 60_000, minimumRevision: 0,
  } as const;
  let time = now;
  let decision: Decision = { status: 'pending' };
  let authority = true;
  let intent: ListingReturnIntent | undefined;
  let eligiblePath = destination;
  const listeners = new Set<() => void>();
  const invalidation = () => listeners.forEach(listener => listener());
  const storage = {
    getItem: vi.fn((name: string) => sessionStorage.getItem(name)),
    setItem: vi.fn((name: string, value: string) => sessionStorage.setItem(name, value)),
    removeItem: vi.fn((name: string) => sessionStorage.removeItem(name)),
  };
  const options = { scope, authorization: () => initial, now: () => time, storage };
  const streamQuestion = vi.fn<ListingAdmission['streamQuestion']>().mockResolvedValue({ outcome: 'retrieval_unavailable' });
  const start: ListingAdmission = {
    options, credential, key: new Uint8Array(32).fill(17), streamQuestion, authOwner: authSessionOwner(), operation: 'start',
  };
  const adapter = {
    prepare: vi.fn<ListingReturnAdapter['prepare']>(value => { intent = value; return true; }),
    reconcile: vi.fn<ListingReturnAdapter['reconcile']>(async () => decision),
    isCurrent: vi.fn<ListingReturnAdapter['isCurrent']>((result, origin) =>
      authority && result === decision && origin.document === document
      && (origin.pathname === eligiblePath || origin.pathname === destination)),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  function complete(method: Completion['method'] = 'oauth') {
    if (!intent) throw new Error('Missing fixture intent');
    const authorization = vi.fn<CheckpointOptions['authorization']>(() => ({
      ...initial, accountId: buyer, sessionGeneration: 'signed-in', minimumRevision: intent!.revision,
    }));
    const result: Completion = {
      status: 'completed', id: 'auth-attempt', method, accountId: buyer, intent,
      admission: { ...start, operation: 'restore', authOwner: authSessionOwner(), options: { ...options, authorization } },
    };
    decision = result;
    return result;
  }
  return {
    adapter, start, streamQuestion, storage, complete, invalidation,
    at: (path: string) => { eligiblePath = new URL(path, location.origin).pathname; },
    verdict: (value: Decision) => { decision = value; },
    expire: () => { time = initial.expiresAt; },
    deny: () => { authority = false; },
  };
}

function route(href: string) {
  history.replaceState(null, '', href);
}

const edit = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value } });
const question = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).value;
const lifecycle = (name: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new Event(name)); });

function tree(f?: ReturnType<typeof fixture>, listingKey = 'initial') {
  const slug = location.pathname.startsWith('/listings/') ? location.pathname.split('/')[2] : undefined;
  return <StrictMode><SupportPrivateBoundary listingReturnAdapter={f?.adapter}
    listingAdmission={f && !useAuthStore.getState().isAuthenticated ? f.start : undefined}>
    {slug
      ? <ListingInquiry key={listingKey} listingId={slug === 'alpha' ? 'listing-a' : 'listing-b'}
          listingSlug={slug} listingTitle="Fixture listing" showSample={false} />
      : location.pathname === '/register'
        ? <TermsVersionProvider initialVersion="1.2"><RegisterForm /></TermsVersionProvider>
        : <main>{location.pathname}</main>}
  </SupportPrivateBoundary></StrictMode>;
}

async function prepare(f: ReturnType<typeof fixture>, entry: 'login' | 'register' = 'login') {
  const view = render(tree(f));
  for (const text of [first, selected]) {
    edit(text);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' })); });
  }
  edit(independent);
  const historyList = screen.getByRole('list', { name: 'Private listing Q&A' });
  const second = within(historyList).getAllByRole('listitem')[1];
  fireEvent.click(within(second).getByRole('button', { name: copy.askSeller }));
  fireEvent.click(screen.getByRole('link', { name: entry === 'login' ? copy.sellerSignIn : copy.sellerSignUp }));
  expect(router.link).toHaveBeenCalledExactlyOnceWith(`/${entry}?redirect=%2Flistings%2Falpha`);
  expect(f.adapter.prepare).toHaveBeenCalledExactlyOnceWith({
    scope: f.start.options.scope, revision: 7, selection: { kind: 'turn', ordinal: 2 },
  }, entry, { document, pathname: destination });
  return view;
}

async function openRegistration(f: ReturnType<typeof fixture>) {
  const view = await prepare(f, 'register');
  const [href] = router.link.mock.calls[0];
  route(href);
  f.at(href);
  view.rerender(tree(f));
  expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
  return view;
}

function restored(draft = independent) {
  const historyList = screen.getByRole('list', { name: 'Private listing Q&A' });
  expect(within(historyList).getAllByRole('listitem').map(item => item.querySelector('p')?.textContent)).toEqual([first, selected]);
  expect(screen.getByText(copy.sellerDraft).parentElement?.textContent).toContain(selected);
  expect(question()).toBe(draft);
  expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
}

beforeEach(() => {
  route(destination);
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  auth(null);
});

afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('marketplace listing auth return', () => {
  it.each([
    { method: 'oauth', entry: 'login', returned: '/listings', event: 'focus' },
    { method: 'oauth', entry: 'register', returned: '/dashboard', event: 'focus' },
    { method: 'magic-link', entry: 'login', returned: '/dashboard', event: 'pageshow' },
    { method: 'verified-email-sign-in', entry: 'register', returned: destination, event: 'visibilitychange' },
  ] as const)('restores the originating listing through $method from $entry at $returned', async ({ method, entry, returned, event }) => {
    const f = fixture();
    let view = await prepare(f, entry);
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    route(entry === 'register' ? registrationURL : authURL);
    view.rerender(tree(f));

    if (method === 'verified-email-sign-in') {
      // Verification in the other document leaves the origin unsigned in.
      // An unverified account in the origin is still pending.
      await act(async () => f.invalidation());
      await act(async () => auth(buyer, false));
      expect(router.replace).not.toHaveBeenCalled();
    }

    if (method === 'oauth') {
      route('/auth/oauth/google/callback');
      f.at('/auth/oauth/google/callback');
      view.rerender(tree(f));
      await act(async () => auth(buyer));
      f.complete(method);
      await lifecycle('focus');
      expect(router.replace).not.toHaveBeenCalled();
    }

    view.unmount();
    route(returned);
    f.at(returned);
    visibility.mockReturnValue('hidden');
    advanceAuthSessionOwner(false);
    auth(buyer);
    f.complete(method);
    view = render(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    visibility.mockReturnValue('visible');
    await lifecycle(event, event === 'visibilitychange' ? document : window);
    if (returned !== destination) {
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
      await lifecycle('focus');
      view.unmount();
      view = render(tree(f));
      await act(async () => {});
      expect(router.replace).toHaveBeenCalledTimes(1);
      route(destination);
      view.rerender(tree(f));
      await act(async () => {});
    } else {
      expect(router.replace).not.toHaveBeenCalled();
    }
    restored();
    edit('A newer local edit');
    await lifecycle('pagehide');
    expect(question()).toBe('');
    await lifecycle('pageshow');
    restored('A newer local edit');
    view.rerender(tree(f, 'remounted'));
    restored('A newer local edit');
    fireEvent.click(screen.getByRole('button', { name: copy.cancel }));
    await lifecycle('focus');
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
    expect(question()).toBe('A newer local edit');
    expect(f.streamQuestion).toHaveBeenCalledTimes(2);
    expect([...Array(sessionStorage.length)].map((_, i) => sessionStorage.key(i))).toEqual(['ai-market:continuity:flow']);
    expect(sessionStorage.getItem('ai-market:continuity:flow')).not.toContain(independent);
    expect(location.href).not.toContain(selected);
  });

  it('resumes the original mounted registration once after verified sign-in in another tab', async () => {
    const f = fixture();
    const view = await openRegistration(f);
    const email = 'buyer@example.test';
    const formEmail = screen.getByLabelText('Email');
    const register = vi.spyOn(authApi, 'register').mockResolvedValue({ id: buyer, email, email_verified_at: null } as User);
    fireEvent.change(formEmail, { target: { value: email } });
    for (const label of ['Password', 'Confirm password']) {
      fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value: 'synthetic-password' } });
    }
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create account' })));
    expect(register).toHaveBeenCalledOnce();
    expect(screen.getByText(/We sent a verification link/)).toBeTruthy();

    // Verification in another tab still leaves the originating attempt pending.
    await act(async () => f.invalidation());
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => auth(buyer, false));
    // The local session can lag behind the adapter's confirmed sign-in.
    f.complete('verified-email-sign-in');
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await lifecycle('visibilitychange', document);
    await act(async () => auth(buyer));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    expect(location.pathname + location.search).toBe(registrationURL);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    visibility.mockReturnValue('visible');
    await lifecycle('visibilitychange', document);
    expect(location.pathname + location.search).toBe(registrationURL);
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    await lifecycle('focus');
    await act(async () => f.invalidation());
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);

    const [href] = router.replace.mock.calls[0];
    route(href);
    view.rerender(tree(f));
    await act(async () => {});
    restored();
    await lifecycle('focus');
    await lifecycle('pageshow');
    restored();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it.each(['pending', 'interrupted', 'wrong-flow', 'account', 'revision', 'other flow intent', 'unconfirmed origin'] as const)(
    'leaves the original registration mounted for %s', async refusal => {
      const f = fixture();
      await openRegistration(f);
      await act(async () => auth(refusal === 'account' ? 'other-account' : buyer));
      const completion = f.complete('verified-email-sign-in');
      switch (refusal) {
        case 'pending': case 'interrupted': case 'wrong-flow': f.verdict({ status: refusal }); break;
        case 'revision': f.verdict({ ...completion, intent: { ...completion.intent, revision: completion.intent.revision + 1 } }); break;
        case 'other flow intent': f.verdict({ ...completion, intent: { ...completion.intent,
          scope: { ...completion.intent.scope, flowId: 'other-flow' } } }); break;
        case 'unconfirmed origin': f.deny(); break;
      }
      await lifecycle('focus');
      expect(location.pathname + location.search).toBe(registrationURL);
      expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    },
  );

  it('rejects a matching registration URL reached from the widget sign-in choice', async () => {
    const f = fixture();
    const view = await prepare(f, 'login');
    route(registrationURL);
    f.at(registrationURL);
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    f.complete('verified-email-sign-in');
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('rejects a matching registration URL in a document without the registration launch', async () => {
    const f = fixture();
    (await openRegistration(f)).unmount();
    const completion = f.complete('verified-email-sign-in');
    // A separate adapter instance models a document that never prepared registration.
    const other = fixture();
    other.at(registrationURL);
    other.verdict(completion);
    auth(buyer);
    render(tree(other));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('ignores a stale completion across a query-only registration redirect change', async () => {
    const f = fixture();
    const view = await openRegistration(f);
    const formEmail = screen.getByLabelText('Email');
    await act(async () => auth(buyer));
    const completion = f.complete('verified-email-sign-in');
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    route('/register?redirect=%2Flistings%2Fbeta');
    view.rerender(tree(f));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(completion));
    await lifecycle('focus');
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    expect(router.replace).not.toHaveBeenCalled();

    route(registrationURL);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('ignores an older completion when the adapter interrupts the mounted registration', async () => {
    const f = fixture();
    await openRegistration(f);
    await act(async () => auth(buyer));
    const completion = f.complete('verified-email-sign-in');
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    await act(async () => {
      f.verdict({ status: 'interrupted' });
      f.invalidation();
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(completion));
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
  });

  it('ignores completion on the verification route and on a later registration visit', async () => {
    const f = fixture();
    const view = await openRegistration(f);
    route('/auth/verify-email?token=synthetic');
    f.at(location.pathname);
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    f.complete('verified-email-sign-in');
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();

    route(registrationURL);
    f.at(registrationURL);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('reconciles an authorized completion immediately on visible boot', async () => {
    const f = fixture();
    (await prepare(f)).unmount();
    route('/listings');
    f.at('/listings');
    auth(buyer);
    f.complete('magic-link');
    render(tree(f));
    await act(async () => {});
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it('resolves a selected draft by its original draft revision', async () => {
    const f = fixture();
    render(tree(f));
    edit(selected);
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('link', { name: copy.sellerSignIn }));
    expect(f.adapter.prepare.mock.calls[0]?.[0].selection).toEqual({ kind: 'draft', draftRevision: 1 });
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    expect(question()).toBe(selected);
    expect(screen.getByText(copy.sellerDraft).parentElement?.textContent).toContain(selected);
    expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    edit(independent);
    await lifecycle('focus');
    expect(question()).toBe(independent);
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
  });

  it('refuses a completion when the sealed revision changed after the auth launch', async () => {
    const f = fixture();
    const view = await prepare(f);
    edit('Edit after capturing the return intent');
    route('/listings');
    f.at('/listings');
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    route(destination);
    view.rerender(tree(f));
    await act(async () => {});
    expect(question()).toBe('');
  });

  it('withdraws a delivered view on loss of authority and retires it across account switches', async () => {
    const f = fixture();
    const view = await prepare(f);
    await act(async () => auth(buyer));
    const completed = f.complete();
    await lifecycle('focus');
    restored();
    await act(async () => {
      f.verdict({ status: 'pending' });
      f.invalidation();
    });
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    f.verdict(completed);
    await lifecycle('focus');
    restored();
    await act(async () => auth('other-account'));
    expect(question()).toBe('');
    await act(async () => auth(buyer));
    view.rerender(tree(f, 'replacement'));
    await lifecycle('focus');
    expect(question()).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('ignores a superseded response even when the adapter transport resolves after abort', async () => {
    const f = fixture();
    const view = await prepare(f);
    route('/listings');
    f.at('/listings');
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    const response = f.complete();
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    f.adapter.reconcile.mockResolvedValueOnce({ status: 'pending' });
    await lifecycle('pageshow');
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(response));
    expect(router.replace).not.toHaveBeenCalled();

    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    route('/listings/beta');
    view.rerender(tree(f));
    await act(async () => resolve(response));
    expect(router.replace).not.toHaveBeenCalled();
    expect(question()).toBe('');
  });

  it.each(['pending', 'interrupted', 'wrong-flow', 'expired', 'account', 'revision', 'destination', 'unsupported proof',
    'unconfirmed origin', 'invalid selection'] as const)('withholds navigation and private state for %s', async refusal => {
    const f = fixture();
    const view = await prepare(f);
    route('/dashboard');
    f.at('/dashboard');
    view.rerender(tree(f));
    await act(async () => auth(refusal === 'account' ? 'other-account' : buyer));
    const completion = f.complete();
    switch (refusal) {
      case 'pending': case 'interrupted': case 'wrong-flow':
        f.verdict({ status: refusal });
        break;
      case 'expired': f.expire(); break;
      case 'revision': f.verdict({ ...completion, intent: { ...completion.intent, revision: completion.intent.revision + 1 } }); break;
      case 'destination': f.verdict({ ...completion, intent: { ...completion.intent,
        scope: { ...completion.intent.scope, destination: '/listings/beta' } } }); break;
      case 'unsupported proof': f.verdict({ ...completion, method: 'email-verification' as Completion['method'] }); break;
      case 'unconfirmed origin': f.deny(); break;
      case 'invalid selection': f.verdict({ ...completion, intent: { ...completion.intent, selection: { kind: 'turn', ordinal: 99 } } }); break;
    }
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    route(destination);
    view.rerender(tree(f));
    await act(async () => {});
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('retires the delivered completion on an unrelated visit even if the same listing opens again', async () => {
    const f = fixture();
    const view = await prepare(f);
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    restored();
    route('/requests/new');
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(screen.getByText('/requests/new')).toBeTruthy();
    route(destination);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(question()).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('leaves the ordinary listing and login surfaces available without an adapter', () => {
    const view = render(tree());
    edit('Ordinary draft');
    expect(question()).toBe('Ordinary draft');
    route('/login');
    view.rerender(tree());
    expect(screen.getByText('/login')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
