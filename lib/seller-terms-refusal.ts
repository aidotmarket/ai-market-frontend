// A seller's first publication of a listing needs the current Terms (backend S2208).
// The backend answers 403 TERMS_ACCEPTANCE_REQUIRED or 503 TERMS_CHECK_UNAVAILABLE;
// in both cases nothing was published and the saved draft is unchanged.

export type SellerTermsRefusal = 'acceptance_required' | 'check_unavailable';

/** Fixed acceptance page. The link is never taken from the response. */
export const SELLER_TERMS_ACCEPT_PATH = '/legal/terms/accept?context=seller';

/** Seller Workspace keeps its step in memory; this address reopens the publish step. */
export const WORKSPACE_VIEW_PARAM = 'view';
export const WORKSPACE_PUBLISH_RETURN = `/dashboard/seller-workspace?${WORKSPACE_VIEW_PARAM}=publish`;

export const SELLER_TERMS_COPY = {
  acceptanceRequired: 'Accept the current Terms to publish this listing. Your draft is saved.',
  checkUnavailable: "We couldn't check your Terms acceptance. Your draft is saved. Try again.",
  // The listing editor publishes the saved draft; unsaved form edits are not part of it.
  acceptanceRequiredUnsaved: 'Accept the current Terms to publish this listing. Your draft is saved, but your latest changes are not. Save them before you review the Terms.',
  checkUnavailableUnsaved: "We couldn't check your Terms acceptance. Your draft is saved, but your latest changes are not. Try again.",
  // Gateway draft creation is refused before anything is written.
  draftAcceptanceRequired: 'Accept the current Terms to create this draft. Nothing is saved yet. What you entered here stays on this page for when you come back.',
  draftCheckUnavailable: "We couldn't check your Terms acceptance. Nothing is saved yet. Try again.",
  // Restored gateway selections cover only the files loaded on return.
  draftFilesNotRestored: 'Some of the files you selected need to be selected again.',
  link: 'Review and accept Terms',
  retry: 'Try again',
} as const;

/** Keep unsaved screen input across the acceptance round trip in this tab only. */
export function stashForTermsReturn(key: string, value: unknown): void {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable: the input is re-entered */ }
}

/** Remove stashed input that is no longer needed or no longer matches the screen. */
export function discardTermsReturnStash(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* storage unavailable: nothing was kept */ }
}

/** Read and remove input stashed before the acceptance round trip. */
export function takeTermsReturnStash(key: string): unknown {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return undefined;
    sessionStorage.removeItem(key);
    return JSON.parse(raw);
  } catch { return undefined; }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** Recognise only the exact status and code pairs; any other 403 or 503 is not a Terms refusal. */
export function sellerTermsRefusal(error: unknown): SellerTermsRefusal | null {
  const response = record(record(error)?.response);
  const code = record(record(response?.data)?.detail)?.code;
  if (response?.status === 403 && code === 'TERMS_ACCEPTANCE_REQUIRED') return 'acceptance_required';
  if (response?.status === 503 && code === 'TERMS_CHECK_UNAVAILABLE') return 'check_unavailable';
  return null;
}

// The acceptance page returns through validateRedirect, which admits /dashboard and /listings paths.
const RETURN_PREFIX = /^\/(?:dashboard|listings)(?:[/?#]|$)/;
const UNSAFE = /[\\\s\u0000-\u001f\u007f-\u009f]|%(?:2f|5c|0[0-9a-f]|1[0-9a-f])/i;

/** A same-site return path the acceptance page will honour, or null. */
export function sellerTermsReturnPath(path: string | null | undefined): string | null {
  if (typeof path !== 'string' || path.startsWith('//') || path.includes('://') || UNSAFE.test(path)) return null;
  return RETURN_PREFIX.test(path) ? path : null;
}

/** The acceptance link, returning to returnPath when it is admissible. */
export function sellerTermsAcceptHref(returnPath: string | null | undefined): string {
  const safe = sellerTermsReturnPath(returnPath);
  return safe ? `${SELLER_TERMS_ACCEPT_PATH}&redirect=${encodeURIComponent(safe)}` : SELLER_TERMS_ACCEPT_PATH;
}

/** The current screen's path and query, for a return after acceptance. */
export function currentSellerTermsReturnPath(): string | null {
  if (typeof window === 'undefined') return null;
  return sellerTermsReturnPath(`${window.location.pathname}${window.location.search}`);
}
