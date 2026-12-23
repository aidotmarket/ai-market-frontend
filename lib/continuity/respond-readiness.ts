'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { getCapabilities, type CapabilityReadiness } from '@/api/capabilities';
import { isAuthSessionOwner } from '@/lib/auth-session-owner';
import { CAPABILITIES_CHANGED_EVENT, SELLER_SETUP_STEPS } from '@/lib/seller-setup-steps';
import { useAuthStore } from '@/store/auth';
import type { RespondAdmission } from './respond';

type Readiness = 'ready' | 'setup' | 'suspended' | 'unavailable' | 'checking';

function quoteReadiness(seller: CapabilityReadiness | undefined): Readiness {
  if (!seller || !Array.isArray(seller.missing_steps)
    || !seller.missing_steps.every(step => SELLER_SETUP_STEPS.some(known => known.id === step))) return 'unavailable';
  const { persisted_status: persisted, effective_status: effective, missing_steps: missing } = seller;
  if (persisted === 'suspended' && effective === 'suspended') return 'suspended';
  if (persisted === 'not_requested' && effective === 'not_requested') return 'setup';
  if (persisted !== 'active' && persisted !== 'provisioning') return 'unavailable';
  if (effective === 'active' && missing.length === 0) return 'ready';
  if (effective !== 'provisioning' || missing.length === 0) return 'unavailable';
  // Match the request endpoint's seller exception for a nonbinding quote.
  return missing.length === 1 && missing[0] === 'stripe_payouts_live' ? 'ready' : 'setup';
}

export function useRespondReadiness(admission: RespondAdmission | null, enabled: boolean, accountId: string | undefined) {
  const token = useAuthStore(state => state.token);
  const [status, setStatus] = useState<Readiness>('checking');
  const currentStatus = useRef<() => Readiness>(() => 'checking');
  const refresh = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    if (!enabled || !admission || !accountId || !token) {
      setStatus(enabled ? 'unavailable' : 'checking');
      return;
    }
    let active = true;
    let sequence = 0;
    let decision: Readiness = 'checking';
    const sameSession = () => {
      const auth = useAuthStore.getState();
      return active && isAuthSessionOwner(admission.authOwner) && auth.hydrated
        && auth.isAuthenticated && auth.user?.id === accountId && auth.token === token;
    };
    currentStatus.current = () => sameSession() && document.visibilityState !== 'hidden' ? decision : 'checking';
    const publish = (next: Readiness) => {
      decision = next;
      setStatus(next);
    };
    const read = async () => {
      const id = ++sequence;
      publish('checking');
      if (document.visibilityState === 'hidden' || !sameSession()) return;
      const current = () => id === sequence && sameSession() && document.visibilityState !== 'hidden';
      try {
        const capabilities = await getCapabilities();
        if (current()) publish(quoteReadiness(capabilities?.seller));
      } catch {
        if (current()) publish('unavailable');
      }
    };
    const hide = () => {
      sequence++;
      publish('checking');
    };
    refresh.current = read;
    const events = ['focus', 'pageshow', CAPABILITIES_CHANGED_EVENT] as const;
    events.forEach(event => window.addEventListener(event, read));
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', read);
    void read();
    return () => {
      active = false;
      refresh.current = () => {};
      events.forEach(event => window.removeEventListener(event, read));
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', read);
    };
  }, [accountId, admission, enabled, token]);

  return { status, current: () => currentStatus.current(), refresh: () => refresh.current() };
}
