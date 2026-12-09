import { authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { REQUEST_FORM_PATH, readRequestPrefillTarget } from '@/lib/request-prefill';
import { PENDING_ACTION_CONTINUATION, validateRedirect } from '@/lib/redirect';

import { CHECKOUT_HANDOFF_PATH } from '@/lib/checkout-domain';

type Method = 'oauth' | 'email';
const KEY = 'request_auth_return';
const TTL = 30 * 60_000;

function safeRequestPath(path?: string | null): string {
  if (path && (PENDING_ACTION_CONTINUATION.test(path) || CHECKOUT_HANDOFF_PATH.test(path))) return path;
  const validated = validateRedirect(path, '');
  if (!validated || !path?.startsWith('/') || /[\u0000-\u001f\u007f-\u009f]/u.test(validated)) return '';
  if (validated === REQUEST_FORM_PATH) return REQUEST_FORM_PATH;
  // Validate a decoded copy, but keep encoded query delimiters and values intact.
  const decodedUrl = new URL(validated, 'https://ai.market');
  const url = new URL(path, 'https://ai.market');
  return url.origin === 'https://ai.market' && /^\/requests(?:\/|$)/.test(url.pathname)
    && /^\/requests(?:\/|$)/.test(decodedUrl.pathname)
    ? `${url.pathname}${url.search}${url.hash}` : '';
}

// Email links may open in a new tab. Confirmation tokens still require the owner session.
const storage = (method: Method) => method === 'email' ? localStorage : sessionStorage;

export function saveRequestAuthReturn(method: Method, path?: string | null): void {
  try {
    const target = safeRequestPath(path);
    if (target) storage(method).setItem(KEY, JSON.stringify({ path: target, deadline: Date.now() + TTL }));
    else storage(method).removeItem(KEY);
  } catch { /* Unavailable browser storage must not block sign-in. */ }
}

export function consumeRequestAuthReturn(method: Method, fallback: string): string {
  try {
    const saved = JSON.parse(storage(method).getItem(KEY) || 'null');
    storage(method).removeItem(KEY);
    if (saved && Number.isFinite(saved.deadline) && saved.deadline > Date.now()
      && saved.deadline <= Date.now() + TTL) return safeRequestPath(saved.path) || fallback;
  } catch { /* Invalid or unavailable storage uses the existing continuation. */ }
  return fallback;
}

type Account = { id: string; email: string };
type Intent = {
  ref: string;
  target: string;
  deadline: number;
  email?: string;
  accountId?: string;
  nonce?: string;
};

const INTENT_KEY = 'request_prefill_intent';
const TAB_REF_KEY = 'request_prefill_tab_ref';
const MAGIC_KEY = 'request_prefill_magic';
const REGISTRATION_KEY = 'request_prefill_registration';
const READY_KEY = 'request_prefill_ready';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;

function readIntent(store: Storage, key: string): Intent | undefined {
  const value = JSON.parse(store.getItem(key) || 'null') as Intent | null;
  if (value && UUID.test(value.ref) && Number.isFinite(value.deadline)
    && value.deadline > Date.now() && value.deadline <= Date.now() + TTL
    && typeof value.target === 'string' && readRequestPrefillTarget(value.target)) return value;
  store.removeItem(key);
}

export function requestIntentRef(redirect?: string | null, ref?: string | null): string | undefined {
  return redirect === REQUEST_FORM_PATH && ref && UUID.test(ref) ? ref : undefined;
}

export function requestAuthHref(page: '/login' | '/register', ref?: string): string {
  const params = new URLSearchParams({ redirect: REQUEST_FORM_PATH });
  if (ref) params.set('request_intent', ref);
  return `${page}?${params}`;
}

export function beginRequestIntent(target: string): string | undefined {
  try {
    discardRequestIntent(sessionStorage.getItem(TAB_REF_KEY) ?? undefined);
    const ref = crypto.randomUUID();
    sessionStorage.setItem(TAB_REF_KEY, ref);
    sessionStorage.setItem(INTENT_KEY, JSON.stringify({ ref, target, deadline: Date.now() + TTL }));
    return ref;
  } catch { /* Continue to sign-in without prefill. */ }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function findIntent(ref: string): { intent: Intent; store: Storage; key: string } | undefined {
  const tabIntent = readIntent(sessionStorage, INTENT_KEY);
  if (tabIntent?.ref === ref) return { intent: tabIntent, store: sessionStorage, key: INTENT_KEY };
  for (const key of [REGISTRATION_KEY, MAGIC_KEY]) {
    const shared = readIntent(localStorage, key);
    if (shared?.ref === ref) return { intent: shared, store: localStorage, key };
  }
}

export function discardRequestIntent(ref?: string): void {
  if (!ref) return;
  try {
    const found = findIntent(ref);
    if (found) found.store.removeItem(found.key);
  } catch { /* Storage is optional. */ }
}

export function prepareRequestIntent(
  ref: string | undefined,
  method: 'oauth' | 'magic' | 'register',
  details: { email?: string; accountId?: string; nonce?: string },
): void {
  if (!ref) return;
  try {
    const found = findIntent(ref);
    if (!found) return;
    const { intent, store, key } = found;
    if (intent.accountId && details.accountId && intent.accountId !== details.accountId) {
      store.removeItem(key);
      return;
    }
    const updated: Intent = {
      ...intent,
      email: intent.email && intent.accountId ? intent.email
        : details.email ? normalizeEmail(details.email) : undefined,
      accountId: details.accountId ?? intent.accountId,
      nonce: details.nonce,
    };
    const destination = method === 'oauth' ? sessionStorage : localStorage;
    const destinationKey = method === 'oauth' ? INTENT_KEY : method === 'magic' ? MAGIC_KEY : REGISTRATION_KEY;
    if (store !== destination || key !== destinationKey) store.removeItem(key);
    destination.setItem(destinationKey, JSON.stringify(updated));
  } catch { /* Sign-in is independent of request prefill. */ }
}

export function oauthRequestIntent(nonce: string): string | undefined {
  try {
    const intent = readIntent(sessionStorage, INTENT_KEY);
    if (intent?.nonce === nonce) return intent.ref;
  } catch { /* Storage is optional. */ }
}

export function magicRequestIntent(): string | undefined {
  try {
    return readIntent(localStorage, MAGIC_KEY)?.ref;
  } catch { /* Storage is optional. */ }
}

export function verifiedRegistrationIntent(token: string): string | undefined {
  // Call only after /auth/verify-email accepts the signed account token.
  const accountId = token.split(':', 1)[0];
  try {
    const intent = readIntent(localStorage, REGISTRATION_KEY);
    if (intent?.accountId && intent.accountId === accountId) return intent.ref;
  } catch { /* Storage is optional. */ }
}

export async function finishRequestIntent(
  ref: string | undefined,
  method: 'password' | 'oauth' | 'magic',
  account: Account | null,
  returnPath: string,
  attempt?: string,
): Promise<string> {
  if (!ref) return returnPath;
  const owner = authSessionOwner();
  const consume = () => {
    const found = findIntent(ref);
    if (!found) return;
    const { intent, store, key } = found;
    if (method === 'oauth' ? !attempt || intent.nonce !== attempt
      : method === 'magic' ? key !== MAGIC_KEY
        : Boolean(intent.nonce)) return;
    store.removeItem(key);
    if (returnPath !== REQUEST_FORM_PATH || !isAuthSessionOwner(owner) || !account
      || (intent.email && intent.email !== normalizeEmail(account.email))
      || (intent.accountId && intent.accountId !== account.id)
      || (method === 'password' && (!attempt || normalizeEmail(attempt) !== normalizeEmail(account.email)))) return;
    sessionStorage.setItem(READY_KEY, JSON.stringify({ ...intent, accountId: account.id }));
  };
  try {
    // Shared email continuations can be opened in more than one tab.
    if (navigator.locks) await navigator.locks.request(INTENT_KEY, consume);
    else consume();
  } catch { /* Land on the ordinary form if storage is unavailable. */ }
  return returnPath;
}

export function takeRequestPrefill(accountId: string): string {
  try {
    const intent = readIntent(sessionStorage, READY_KEY);
    sessionStorage.removeItem(READY_KEY);
    if (intent?.accountId === accountId) return readRequestPrefillTarget(intent.target);
  } catch { /* A missing prefill starts a blank form. */ }
  return '';
}

export function clearRequestPrefill(): void {
  try {
    discardRequestIntent(sessionStorage.getItem(TAB_REF_KEY) ?? undefined);
    sessionStorage.removeItem(TAB_REF_KEY);
    sessionStorage.removeItem(READY_KEY);
  } catch { /* Storage is optional. */ }
}
