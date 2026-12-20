// Page-local lifecycle ownership. Token rotation deliberately does not advance it.
// This fences JavaScript work, not browser processing of HttpOnly Set-Cookie.
let generation = 0;
let ownerChannel: BroadcastChannel | null = null;
let signalAvailable = false;
let signalUsers = 0;
const restoredPage = (event: PageTransitionEvent) => { if (event.persisted) advanceOwner('restore', false); };
type OwnerChange = 'session' | 'restore';
const listeners = new Set<(change: OwnerChange, attempt?: symbol) => void>();
const signalLossListeners = new Set<() => void>();
const logoutListeners = new Set<() => void>();
function loseOwnerSignal() {
  signalAvailable = false;
  invalidateAccountEstablishment();
  signalLossListeners.forEach(listener => listener());
}

// Session-level account establishment (S2199 I3 AC7). Which account this page
// session has positively established under the current owner generation,
// across component lifetimes. The first generation's account comes from
// ordinary hydration (no owner change has happened in this page session yet).
// Later ones only from a successful login or refresh that reloaded the account
// (`store/auth.ts`). Any owner change (including BFCache restore and a cross-tab
// signal), loss of the cross-tab signal, or the last signal user leaving drops it.
// Client-only: the server render never writes it.
let established: { owner: number; account?: string } | null = { owner: 0 };
let establishmentVersion = 0;
// A generation that began with another tab's explicit logout: nothing can be
// established under it, so a refresh racing the server revocation cannot bring
// the logged-out account back. The next owner change (a sign-in) lifts it.
let loggedOutElsewhere: number | null = null;
const establishmentListeners = new Set<() => void>();
function setEstablishment(next: { owner: number; account?: string } | null) {
  if (typeof window === 'undefined') return;
  established = next;
  establishmentVersion += 1;
  establishmentListeners.forEach(listener => listener());
}
function invalidateAccountEstablishment() {
  if (established) setEstablishment(null);
}

export function subscribeAuthSessionEstablishment(listener: () => void): () => void {
  establishmentListeners.add(listener);
  return () => { establishmentListeners.delete(listener); };
}
export const authSessionEstablishmentVersion = (): number => establishmentVersion;

/** Record `account` as established under `owner`; refused for a superseded or logged-out-elsewhere generation. */
export function establishAuthSessionAccount(owner: number, account: string): boolean {
  if (typeof window === 'undefined' || owner !== generation || owner === loggedOutElsewhere || !account) return false;
  setEstablishment({ owner, account });
  return true;
}

/** True only while `account` is the established account of the current generation `owner`. */
export function isAuthSessionAccountEstablished(owner: number, account: string | null | undefined): boolean {
  return !!account && owner === generation && established?.owner === owner
    && (established.account ?? account) === account;
}

/**
 * Explicit logout, in this tab or another participating tab. Carries nothing:
 * listeners clear their own private browser state independently of the
 * server revocation or of a concurrent refresh.
 */
export function subscribeAuthSessionLogout(listener: () => void): () => void {
  logoutListeners.add(listener);
  return () => { logoutListeners.delete(listener); };
}

export function subscribeAuthSessionOwner(listener: (change: OwnerChange, attempt?: symbol) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const authSessionOwner = (): number => generation;
function advanceOwner(change: OwnerChange, broadcast: boolean, attempt?: symbol, logout = false): number {
  ++generation;
  invalidateAccountEstablishment();
  // Only a received logout fences the generation; the logging-out tab has
  // already cleared its own identity synchronously.
  if (logout && !broadcast && typeof window !== 'undefined') loggedOutElsewhere = generation;
  if (broadcast) {
    // The same `owner_changed` message; an explicit logout adds only its reason.
    try { ownerChannel?.postMessage(logout ? { type: 'owner_changed', reason: 'logout' } : { type: 'owner_changed' }); }
    catch { loseOwnerSignal(); }
  }
  if (logout) logoutListeners.forEach(listener => listener());
  listeners.forEach(listener => listener(change, attempt));
  return generation;
}
export const advanceAuthSessionOwner = (broadcast = true, attempt?: symbol): number =>
  advanceOwner('session', broadcast, attempt);
/** An explicit logout: an ordinary session owner change that also announces the logout. */
export const advanceAuthSessionOwnerForLogout = (): number => advanceOwner('session', true, undefined, true);
export const isAuthSessionOwner = (owner: number): boolean => owner === generation;
export const authSessionOwnerSignalAvailable = (): boolean => signalAvailable;

// These claims can bind in-memory work to a credential. Admission is server-owned.
export function accessTokenSessionClaims(token: string | null | undefined): {
  sub?: unknown; session_id?: unknown;
} | null {
  try {
    const encoded = token?.split('.')[1];
    if (!encoded) return null;
    const claims = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

export function assertAuthSessionOwner(owner: number): void {
  if (!isAuthSessionOwner(owner)) {
    throw new Error('Authentication operation superseded');
  }
}

// Only an invalidation signal crosses tabs. No identity, draft, receipt or token.
export function installAuthSessionOwnerSignals(onSignalLoss?: () => void): () => void {
  if (onSignalLoss) signalLossListeners.add(onSignalLoss);
  if (++signalUsers === 1) {
    if (typeof window !== 'undefined') window.addEventListener('pageshow', restoredPage);
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        ownerChannel = new BroadcastChannel('ai-market-auth-owner');
        ownerChannel.onmessage = event => {
          // Received changes are never rebroadcast.
          if (event.data?.type === 'owner_changed') advanceOwner('session', false, undefined, event.data.reason === 'logout');
        };
        ownerChannel.onmessageerror = loseOwnerSignal;
        signalAvailable = true;
      } catch { signalAvailable = false; }
    }
  }
  return () => {
    if (onSignalLoss) signalLossListeners.delete(onSignalLoss);
    if (--signalUsers !== 0) return;
    ownerChannel?.close(); ownerChannel = null;
    signalAvailable = false;
    // Unobserved from here on: a later cross-tab change would go unseen.
    invalidateAccountEstablishment();
    if (typeof window !== 'undefined') window.removeEventListener('pageshow', restoredPage);
  };
}
