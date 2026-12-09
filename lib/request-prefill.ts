export const REQUEST_FORM_PATH = '/requests/new';
const PREFIX = '#q=';
const BYTE_LIMIT = 192;
const encoder = new TextEncoder();

// Python's str.split() treats these as whitespace. The backend replaces
// ASCII controls first and then collapses whitespace.
function cleanQuery(query: string): string {
  return query.replace(/[\u0000-\u0020\u007f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu, ' ')
    .replace(/^ | $/g, '');
}

export function requestPrefillHref(query: string): string {
  const clean = cleanQuery(new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoder.encode(query)));
  if (!clean) return REQUEST_FORM_PATH;
  let bounded = clean;
  if (encoder.encode(clean).length > BYTE_LIMIT) {
    bounded = '';
    let remaining = BYTE_LIMIT - 3;
    for (const point of clean) {
      remaining -= encoder.encode(point).length;
      if (remaining < 0) break;
      bounded += point;
    }
    bounded += '…';
  }
  return REQUEST_FORM_PATH + PREFIX + encodeURIComponent(bounded);
}

export function readRequestPrefill(path: string, hash: string): string {
  if (path !== REQUEST_FORM_PATH || !hash.startsWith(PREFIX)) return '';
  const encoded = hash.slice(PREFIX.length);
  // One URI component, with no raw separators or extra fragment fields.
  if (encoded.length > BYTE_LIMIT * 3 || !/^(?:[\w.!~*'()-]|%[\da-f]{2})+(?![\s\S])/i.test(encoded)) return '';
  try {
    const decoded = decodeURIComponent(encoded);
    return encoder.encode(decoded).length <= BYTE_LIMIT ? cleanQuery(decoded) : '';
  } catch {
    return '';
  }
}

export function readRequestPrefillTarget(target: string): string {
  if (!target.startsWith(REQUEST_FORM_PATH + PREFIX)) return '';
  return readRequestPrefill(REQUEST_FORM_PATH, target.slice(REQUEST_FORM_PATH.length));
}

const STORAGE_KEY = 'request_prefill';
export const REQUEST_SIGN_IN = '/login?redirect=%2Frequests%2Fnew';

type PendingPrefill = { query: string; step: 'password' | 'registration' | 'oauth' };
let completedFor: string | undefined;
let generation = 0;

function readPending(): PendingPrefill | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (!pending || typeof pending.query !== 'string' || encoder.encode(pending.query).length > BYTE_LIMIT
      || !['password', 'registration', 'oauth'].includes(pending.step)) {
      return null;
    }
    return pending;
  } catch {
    return null;
  }
}

function writePending(pending: PendingPrefill) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch { /* Continue without a prefill when storage is unavailable. */ }
}

export function clearRequestPrefill() {
  generation++;
  completedFor = undefined;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* Storage is optional. */ }
}

export function storeRequestPrefill(query: string) {
  clearRequestPrefill();
  if (query) writePending({ query, step: 'password' });
}

export function isRequestPrefillAuthPage() {
  return typeof window !== 'undefined'
    && ['/login', '/register'].includes(window.location.pathname)
    && new URLSearchParams(window.location.search).get('redirect') === REQUEST_FORM_PATH;
}

export function hasRequestPrefill() {
  return isRequestPrefillAuthPage() && Boolean(readPending());
}

export function startRequestPrefillStep(step: 'registration' | 'oauth') {
  const pending = readPending();
  if (!pending || !isRequestPrefillAuthPage()) return false;
  writePending({ ...pending, step });
  return readPending()?.step === step;
}

export function isRequestPrefillOAuth() {
  return readPending()?.step === 'oauth';
}

export function isRequestPrefillRegistration() {
  return readPending()?.step === 'registration';
}

function onOAuthCallback(path: string) {
  return /^\/auth\/oauth\/(google|github)\/callback$/.test(path);
}

export function abandonRequestPrefillOutsideFlow() {
  const path = window.location.pathname;
  if (path === REQUEST_FORM_PATH || isRequestPrefillAuthPage()) return;
  if (onOAuthCallback(path) && isRequestPrefillOAuth()) return;
  if (path === '/auth/verify-email' && isRequestPrefillRegistration()) return;
  clearRequestPrefill();
}

export function leaveRequestPrefillDocument() {
  // OAuth returns and email verification can cross document boundaries.
  if (!isRequestPrefillOAuth() && !isRequestPrefillRegistration()) clearRequestPrefill();
}

export function requestPrefillCompletion(method: 'password' | 'oauth') {
  const pending = readPending();
  if (!pending) return;
  const onAuthPage = method === 'password'
    ? () => isRequestPrefillAuthPage() && !isRequestPrefillOAuth()
    : () => onOAuthCallback(window.location.pathname) && isRequestPrefillOAuth();
  if (!onAuthPage()) return;

  const started = generation;
  return (accountId: string) => {
    // Password login can route to the editor while the account lookup is pending.
    if (generation === started && (onAuthPage() || window.location.pathname === REQUEST_FORM_PATH)) {
      completedFor = accountId;
    }
  };
}

export function takeRequestPrefill(accountId: string): string {
  // Duplicating a tab can copy a pending query. A successful auth completion
  // is held in this document's memory and cannot be copied with that record.
  const pending = completedFor === accountId ? readPending() : null;
  clearRequestPrefill();
  return pending?.query ?? '';
}
