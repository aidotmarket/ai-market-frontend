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

function returnKey(method: Method, email?: string): string | undefined {
  if (method === 'oauth') return KEY;
  const account = email && normalizeEmail(email);
  return account ? `${KEY}:${account}` : undefined;
}

export function saveRequestAuthReturn(method: Method, path?: string | null, email?: string): void {
  try {
    const key = returnKey(method, email);
    if (!key) return;
    const target = safeRequestPath(path);
    if (target) storage(method).setItem(key, JSON.stringify({ path: target, deadline: Date.now() + TTL }));
    else storage(method).removeItem(key);
  } catch { /* Unavailable browser storage must not block sign-in. */ }
}

export function consumeRequestAuthReturn(method: Method, fallback: string, email?: string): string {
  try {
    const key = returnKey(method, email);
    if (!key) return fallback;
    const saved = JSON.parse(storage(method).getItem(key) || 'null');
    storage(method).removeItem(key);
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
  method?: 'oauth' | 'magic' | 'register';
  email?: string;
  accountId?: string;
  nonce?: string;
  issuedAt?: number;
};

const INTENT_KEY = 'request_prefill_intent';
const INTENT_PREFIX = INTENT_KEY + ':';
const TAB_REF_KEY = 'request_prefill_tab_ref';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;
// The editor is reached by client navigation. Keeping the handoff in memory
// also prevents tab duplication between auth completion and the editor mount.
let ready: { accountId: string; target: string; deadline: number; owner: number } | undefined;

function readIntent(ref: string): Intent | undefined {
  if (!UUID.test(ref)) return;
  const key = INTENT_PREFIX + ref;
  const raw = localStorage.getItem(key);
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as Intent | null;
    const now = Date.now();
    if (value?.ref === ref && Number.isFinite(value.deadline)
      && value.deadline > now && value.deadline <= now + TTL
      && typeof value.target === 'string' && readRequestPrefillTarget(value.target)
      && (value.email === undefined || typeof value.email === 'string')) return value;
  } catch { /* Discard malformed records. */ }
  localStorage.removeItem(key);
}

function activeIntents(): Intent[] {
  // Snapshot keys before validation removes expired or malformed records.
  const refs = Object.keys(localStorage)
    .filter(key => key.startsWith(INTENT_PREFIX))
    .map(key => key.slice(INTENT_PREFIX.length));
  return refs.map(readIntent).filter(intent => intent !== undefined);
}

async function withIntentLock<T>(action: () => T): Promise<T | undefined> {
  try {
    // Without a cross-tab lock, leave the ordinary auth flow available.
    return await navigator.locks?.request(INTENT_KEY, action);
  } catch { /* Storage and locking are optional for sign-in. */ }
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
    if (!navigator.locks || !readRequestPrefillTarget(target)) return;
    const previousRef = sessionStorage.getItem(TAB_REF_KEY);
    const ref = crypto.randomUUID();
    sessionStorage.setItem(TAB_REF_KEY, ref);
    // Each new UUID has a single writer. All updates to existing records use the lock.
    localStorage.setItem(INTENT_PREFIX + ref, JSON.stringify({ ref, target, deadline: Date.now() + TTL }));
    void withIntentLock(() => {
      // Retire old slots from the previous storage format without restoring them.
      sessionStorage.removeItem(INTENT_KEY);
      sessionStorage.removeItem('request_prefill_ready');
      localStorage.removeItem('request_prefill_magic');
      localStorage.removeItem('request_prefill_registration');
      for (const intent of activeIntents()) {
        if (intent.ref === previousRef && intent.method !== 'magic' && intent.method !== 'register') {
          localStorage.removeItem(INTENT_PREFIX + intent.ref);
        }
      }
    });
    return ref;
  } catch { /* Continue to sign-in without prefill. */ }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function tabCanUse(intent: Intent): boolean {
  return intent.ref === sessionStorage.getItem(TAB_REF_KEY) || intent.method === 'register';
}

export async function discardRequestIntent(ref?: string, nonce?: string): Promise<void> {
  if (!ref || !UUID.test(ref)) return;
  await withIntentLock(() => {
    if (nonce) {
      const intent = readIntent(ref);
      if (intent?.method !== 'oauth' || intent.nonce !== nonce) return;
    }
    localStorage.removeItem(INTENT_PREFIX + ref);
  });
}

export async function prepareRequestIntent(
  ref: string | undefined,
  method: 'oauth' | 'magic' | 'register',
  details: { email?: string; accountId?: string; nonce?: string; issuedAt?: number },
): Promise<void> {
  if (!ref) return;
  await withIntentLock(() => {
    const intent = readIntent(ref);
    if (!intent || !tabCanUse(intent)) return;
    const email = details.email && normalizeEmail(details.email);
    if ((email && intent.email && email !== intent.email)
      || (intent.accountId && details.accountId && intent.accountId !== details.accountId)) return;
    const issuedAt = method === 'magic' ? details.issuedAt : undefined;
    if (method === 'magic' && (!email || issuedAt === undefined)) return;
    if (method === 'oauth' && !email) return;
    const previousMagic = issuedAt === undefined ? [] : activeIntents().filter(pending =>
      pending.method === 'magic' && pending.email === email);
    if (issuedAt !== undefined && previousMagic.some(pending => (pending.issuedAt ?? 0) > issuedAt)) return;
    const updated: Intent = {
      ...intent,
      method: method === 'oauth' && (intent.method === 'magic' || intent.method === 'register')
        ? intent.method : method,
      email: intent.email || email || undefined,
      accountId: intent.accountId ?? details.accountId,
      nonce: details.nonce,
      issuedAt: method === 'oauth' ? intent.issuedAt : issuedAt,
    };
    localStorage.setItem(INTENT_PREFIX + ref, JSON.stringify(updated));
    if (method === 'oauth') sessionStorage.setItem(TAB_REF_KEY, ref);
    // The server replaces unused magic links for the same email.
    for (const pending of previousMagic) {
      if (pending.ref !== ref) localStorage.removeItem(INTENT_PREFIX + pending.ref);
    }
  });
}

export async function oauthRequestEmail(ref: string, email?: string): Promise<string | undefined> {
  const enteredEmail = email && normalizeEmail(email);
  if (enteredEmail) return enteredEmail;
  return withIntentLock(() => {
    const intent = readIntent(ref);
    if (intent && tabCanUse(intent)) return intent.email;
  });
}

export function oauthRequestIntent(nonce: string): string | undefined {
  try {
    const ref = sessionStorage.getItem(TAB_REF_KEY);
    if (ref) {
      // This lookup is read-only. The callback rechecks the nonce under the lock.
      const saved = JSON.parse(localStorage.getItem(INTENT_PREFIX + ref) || 'null') as Intent | null;
      if (saved?.email && saved.nonce === nonce) return ref;
    }
  } catch { /* Storage is optional. */ }
}

export async function verifiedRegistrationIntent(token: string): Promise<string | undefined> {
  // Call only after /auth/verify-email accepts the signed account token.
  const accountId = token.split(':', 1)[0];
  return withIntentLock(() => activeIntents().find(intent =>
    intent.method === 'register' && intent.accountId === accountId)?.ref);
}

function matchesAccount(intent: Intent, account: Account): boolean {
  return (!intent.email || intent.email === normalizeEmail(account.email))
    && (!intent.accountId || intent.accountId === account.id);
}

function restoreIntent(intent: Intent, account: Account, owner: number): void {
  // Deletion retires the UUID for all copies. No operation can recreate that UUID.
  localStorage.removeItem(INTENT_PREFIX + intent.ref);
  ready = { accountId: account.id, target: intent.target, deadline: intent.deadline, owner };
}

export async function finishRequestIntent(
  ref: string | undefined,
  method: 'password' | 'oauth',
  account: Account | null,
  returnPath: string,
  attempt?: string,
): Promise<string> {
  if (!ref || !account || !attempt || returnPath !== REQUEST_FORM_PATH) return returnPath;
  const owner = authSessionOwner();
  await withIntentLock(() => {
    const intent = readIntent(ref);
    if (!intent || !tabCanUse(intent) || !isAuthSessionOwner(owner) || !matchesAccount(intent, account)) return;
    if (method === 'oauth' ? !intent.email || intent.nonce !== attempt
      : normalizeEmail(attempt) !== normalizeEmail(account.email)) return;
    restoreIntent(intent, account, owner);
  });
  return returnPath;
}

export async function finishMagicRequestIntent(account: Account, landedAt: number): Promise<boolean> {
  const owner = authSessionOwner();
  return (await withIntentLock(() => {
    if (!isAuthSessionOwner(owner)) return false;
    // The backend exposes the account only after verification, including any 2FA.
    // The email token itself is opaque. Ignore requests made after this link landed.
    const intent = activeIntents().find(intent => intent.method === 'magic' && intent.email
      && intent.issuedAt !== undefined && intent.issuedAt <= landedAt && matchesAccount(intent, account));
    if (!intent) return false;
    restoreIntent(intent, account, owner);
    return true;
  })) ?? false;
}

export function takeRequestPrefill(accountId: string): string {
  const intent = ready;
  ready = undefined;
  if (!intent || intent.accountId !== accountId || intent.deadline <= Date.now() || !isAuthSessionOwner(intent.owner)) return '';
  return readRequestPrefillTarget(intent.target);
}

export function clearRequestPrefill(): void {
  ready = undefined;
  try {
    const ref = sessionStorage.getItem(TAB_REF_KEY);
    sessionStorage.removeItem(TAB_REF_KEY);
    void discardRequestIntent(ref ?? undefined);
  } catch { /* Storage is optional. */ }
}
