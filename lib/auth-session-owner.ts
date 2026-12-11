// Page-local lifecycle ownership. Token rotation deliberately does not advance it.
// This fences JavaScript work, not browser processing of HttpOnly Set-Cookie.
let generation = 0;
let ownerChannel: BroadcastChannel | null = null;
let signalAvailable = false;
let signalUsers = 0;
const restoredPage = (event: PageTransitionEvent) => { if (event.persisted) advanceOwner('restore', false); };
type OwnerChange = 'session' | 'restore' | 'logout';
const listeners = new Set<(change: OwnerChange) => void>();
const signalLossListeners = new Set<() => void>();
export const INTERNATIONAL_PAYOUT_REQUEST_PREFIX = 'international-payout-request:';

function clearSavedPayoutRequests() {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(INTERNATIONAL_PAYOUT_REQUEST_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Session storage can be unavailable.
  }
}

function loseOwnerSignal() {
  signalAvailable = false;
  signalLossListeners.forEach(listener => listener());
}

export function subscribeAuthSessionOwner(listener: (change: OwnerChange) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const authSessionOwner = (): number => generation;
function advanceOwner(change: OwnerChange, broadcast: boolean): number {
  ++generation;
  if (change === 'logout') clearSavedPayoutRequests();
  if (broadcast) {
    try { ownerChannel?.postMessage(change === 'logout' ? { type: 'owner_changed', logout: true } : { type: 'owner_changed' }); }
    catch { loseOwnerSignal(); }
  }
  listeners.forEach(listener => listener(change));
  return generation;
}
export const advanceAuthSessionOwner = (broadcast = true): number => advanceOwner('session', broadcast);
export const advanceAuthSessionOwnerOnLogout = (): number => advanceOwner('logout', true);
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
          if (event.data?.type === 'owner_changed') advanceOwner(event.data.logout === true ? 'logout' : 'session', false);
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
    if (typeof window !== 'undefined') window.removeEventListener('pageshow', restoredPage);
  };
}
