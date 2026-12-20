// Listing-local sign-in target for the shared refresh's terminal redirect
// (S2199 I3 AC7). Only the Enterprise Wire / Escrow.com control holds a return,
// and only while its own refresh or its private ownership/order lookups (which
// can start the shared refresh on a 401) are outstanding. Holds are independent,
// so releasing one never drops another. The shared redirect uses one only for
// the refused flight's own page-session owner while that exact listing is still
// the current page, and builds the URL with the landed opt-in
// `listingLoginContinuationHref`. A hold is scoped by owner and pathname, not by
// caller: another shared-refresh caller refused on that same page and owner while
// it is outstanding gets the same listing-local URL (bounded: the same listing's
// sign-in, no attempt data, never a submission). Outside a hold, a stale owner or
// route, a non-canonical path and the switch being off keep bare `/login`.
import { listingLoginContinuationHref } from './request-auth-return';

const held = new Set<{ path: string; owner: number }>();

/** Hold `/listings/{slug}` for work started under `owner`; returns its release. */
export function holdListingLoginReturn(path: string, owner: number): () => void {
  if (!listingLoginContinuationHref(path)) return () => {};
  const entry = { path, owner };
  held.add(entry);
  return () => { held.delete(entry); };
}

/** The sign-in URL after a terminal refresh refusal of the flight owned by `owner`. */
export function refreshLoginTarget(owner: number, pathname: string): string {
  for (const entry of held) {
    if (entry.owner === owner && entry.path === pathname) return listingLoginContinuationHref(entry.path) || '/login';
  }
  return '/login';
}

/** Full-page navigation to sign-in; an object so tests can observe the assignment. */
export const loginNavigation = {
  assign(target: string): void { window.location.href = target; },
};
