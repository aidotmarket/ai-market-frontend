// Listing-local sign-in return for the shared refresh's terminal redirect
// (S2199 I3 AC7). Only the Enterprise Wire / Escrow.com control holds a return,
// and only while it awaits its own refresh. The shared redirect uses it only
// for the same page-session owner and while that exact listing path is still
// the current page. It carries only the validated listing path: no query, hash,
// attempt, key or credential. Every other caller, a stale owner or route and
// the switch being off keep the default bare `/login`.
import { enterpriseSettlementRequestsEnabled } from './enterprise-settlement';
import { validateListingRedirect } from './redirect';

let held: { path: string; owner: number } | null = null;

/** Hold `/listings/{slug}` as the return for a refresh started under `owner`; returns its release. */
export function holdListingLoginReturn(path: string, owner: number): () => void {
  if (!enterpriseSettlementRequestsEnabled() || /[?#]/.test(path) || validateListingRedirect(path) !== path) return () => {};
  const entry = { path, owner };
  held = entry;
  return () => { if (held === entry) held = null; };
}

/** The sign-in URL for a terminal refresh refusal of the flight owned by `owner`. */
export function loginRedirectTarget(owner: number, pathname: string): string {
  const entry = held;
  return entry && enterpriseSettlementRequestsEnabled() && entry.owner === owner && entry.path === pathname
    ? `/login?redirect=${encodeURIComponent(entry.path)}` : '/login';
}

/** Full-page navigation to sign-in; an object so tests can observe the assignment. */
export const loginNavigation = {
  assign(target: string): void { window.location.href = target; },
};
