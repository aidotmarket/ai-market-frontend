// Listing-local sign-in target for the shared refresh's terminal redirect
// (S2199 I3 AC7). Only the Enterprise Wire / Escrow.com control holds a return,
// and only while it awaits its own refresh. The shared redirect uses it only for
// the refused flight's own page-session owner while that exact listing is still
// the current page, and builds the URL with the landed opt-in
// `listingLoginContinuationHref`. Every other caller, a stale owner or route, a
// non-canonical path and the switch being off keep the default bare `/login`.
import { listingLoginContinuationHref } from './request-auth-return';

let held: { path: string; owner: number } | null = null;

/** Hold `/listings/{slug}` for a refresh started under `owner`; returns its release. */
export function holdListingLoginReturn(path: string, owner: number): () => void {
  if (!listingLoginContinuationHref(path)) return () => {};
  const entry = { path, owner };
  held = entry;
  return () => { if (held === entry) held = null; };
}

/** The sign-in URL after a terminal refresh refusal of the flight owned by `owner`. */
export function refreshLoginTarget(owner: number, pathname: string): string {
  const entry = held;
  return (entry && entry.owner === owner && entry.path === pathname && listingLoginContinuationHref(entry.path)) || '/login';
}

/** Full-page navigation to sign-in; an object so tests can observe the assignment. */
export const loginNavigation = {
  assign(target: string): void { window.location.href = target; },
};
