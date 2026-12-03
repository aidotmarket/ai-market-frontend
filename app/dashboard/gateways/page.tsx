'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import VectoraizImport from '@/components/seller-workspace/VectoraizImport';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { loadGatewayAccess, type GatewayAccess } from '@/lib/gateway-access';
import SellerSetupPanel from '@/components/gateways/SellerSetupPanel';
import OnboardingPreparation from '@/components/gateways/OnboardingPreparation';
import PairingReveal, { LegacyPairing, pairingButton } from '@/components/gateways/PairingReveal';
import { getGatewayRelease, getPairingCapabilities } from '@/api/sellerGateways';
import { dateLabel, gatewayListSummary } from '@/components/gateways/presentation';
import { useGatewayAllAILocators } from '@/components/allai/AllAIContext';
import type { GatewayOnboarding, GatewayRelease, PairingCapabilities } from '@/types/sellerGateway';

export default function GatewaysPage() {
  const owner = useAuthStore(authSessionIdentity);
  const hydrated = useAuthStore(state => state.hydrated);
  const generation = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  if (!hydrated) return <p role="status">Checking your sign-in…</p>;
  if (!owner) return <p>Please sign in to continue. <Link href="/login?redirect=%2Fdashboard%2Fgateways">Sign in</Link></p>;
  return <GatewayDashboard key={`${owner}:${generation}`} owner={owner} />;
}

function GatewayDashboard({ owner }: { owner: string }) {
  const [access, setAccess] = useState<GatewayAccess | null>(null);
  const [accessRead, setAccessRead] = useState(0);
  const [capabilities, setCapabilities] = useState<PairingCapabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState(false);
  const [capabilityPending, setCapabilityPending] = useState(true);
  const [modeChange, setModeChange] = useState<'closed' | 'changed' | null>(null);
  const [release, setRelease] = useState<GatewayRelease | null>(null);
  const [releaseError, setReleaseError] = useState(false);
  const [releaseRead, setReleaseRead] = useState(0);
  const [projection, setProjection] = useState<GatewayOnboarding | null>(null);
  const capabilityRequest = useRef<AbortController | null>(null);

  const refreshAccess = useCallback(() => setAccessRead(n => n + 1), []);
  useEffect(() => {
    let current = true;
    void loadGatewayAccess().then(result => { if (current) setAccess(result); });
    return () => { current = false; };
  }, [accessRead]);

  const refreshCapabilities = useCallback(async (keepPause = false) => {
    capabilityRequest.current?.abort();
    const controller = new AbortController();
    capabilityRequest.current = controller;
    setCapabilityPending(true);
    setCapabilityError(false);
    try {
      const result = await getPairingCapabilities(controller.signal);
      if (controller.signal.aborted) return;
      setCapabilities(result);
      if (!keepPause) setModeChange(null);
      if (!result.onboarding_enabled) setProjection(null);
    } catch {
      if (!controller.signal.aborted) setCapabilityError(true);
    } finally {
      if (!controller.signal.aborted) setCapabilityPending(false);
    }
  }, []);

  useEffect(() => {
    void refreshCapabilities();
    return () => capabilityRequest.current?.abort();
  }, [refreshCapabilities]);

  const onModeChange = useCallback((reason: 'closed' | 'changed') => {
    setModeChange(reason);
    if (reason === 'closed') void refreshCapabilities(true);
  }, [refreshCapabilities]);

  const needsRelease = capabilities?.onboarding_enabled || capabilities?.pairing_mode === 'new';
  useEffect(() => {
    setRelease(null);
    if (!needsRelease) return;
    const controller = new AbortController();
    setReleaseError(false);
    void getGatewayRelease(controller.signal).then(result => {
      if (!controller.signal.aborted) setRelease(result);
    }).catch(() => { if (!controller.signal.aborted) setReleaseError(true); });
    return () => controller.abort();
  }, [needsRelease, releaseRead]);

  const closed = modeChange === 'closed' || capabilities?.pairing_mode === 'closed';
  const pairingReady = !closed && !modeChange && !capabilityPending && !capabilityError && !!capabilities;
  const canCreate = access?.state === 'ready';
  const showAttempt = closed || capabilities?.pairing_mode === 'new';
  const releaseReady = !!release && !releaseError;
  const onboardingEnabled = !!capabilities?.onboarding_enabled && !capabilityError;
  useGatewayAllAILocators(undefined, undefined, undefined, onboardingEnabled && !showAttempt);

  return <section className="min-w-0 space-y-6">
    <header>
      <h1 className="text-2xl font-semibold">Gateways</h1>
      <p className="mt-1">Connect a gateway to sell access to files you host. Check your connections here.</p>
    </header>
    {access?.state === 'setup' && <SellerSetupPanel missingSteps={access.missingSteps} />}
    {capabilities?.onboarding_enabled && <OnboardingPreparation release={release} onProjection={setProjection} />}
    {needsRelease && (releaseError ? <section className="space-y-2 rounded border bg-white p-4">
      <p role="alert">We could not load the current installation guide. Retry to get the release your IT team needs.</p>
      <button type="button" className={pairingButton} onClick={() => setReleaseRead(n => n + 1)}>Retry</button>
    </section> : !release && <p role="status">Checking the current gateway release…</p>)}
    <section aria-labelledby="pair-gateway" className="space-y-3 rounded border bg-white p-4">
      <h2 id="pair-gateway" className="text-lg font-semibold">Connect a gateway</h2>
      {closed && <p role="status">New gateway connections are paused. Try again later.</p>}
      {capabilityError && <p role="alert">We could not check which pairing option is available for your account. Retry before creating a pairing code.</p>}
      {modeChange === 'changed' && !capabilityError && <p role="alert">The pairing option for your account changed. Refresh your pairing options to continue.</p>}
      {!pairingReady && <>
        {capabilityPending && !closed && <p role="status">Checking your pairing options…</p>}
        {!showAttempt && <button type="button" className={pairingButton} disabled>Create pairing code</button>}
        {(closed || modeChange || capabilityError) && <button type="button" className="block min-h-11 text-indigo-700 underline disabled:opacity-50"
          disabled={capabilityPending} onClick={() => void refreshCapabilities()}>{modeChange === 'changed' && !capabilityError ? 'Refresh pairing options' : 'Retry'}</button>}
      </>}
      {pairingReady && capabilities.pairing_mode === 'legacy' && <LegacyPairing canCreate={canCreate} onModeChange={onModeChange} />}
      {pairingReady && capabilities.pairing_mode === 'new' && <>
        {release && !capabilities.onboarding_enabled && <a className="block text-indigo-700 underline" href={release.install_guide_url}>Read the install guide</a>}
        {canCreate && <p>Create a code when your IT team is ready to enter it.</p>}
      </>}
      {showAttempt && <PairingReveal owner={owner} closed={closed} canCreate={pairingReady && canCreate && releaseReady}
        onModeChange={onModeChange} onPaired={refreshAccess} projectedAttempt={projection?.attempt ?? null}
        onboardingEnabled={onboardingEnabled} />}
      {access?.state === 'setup' && <p>Finish your seller account steps above before creating a pairing code.</p>}
    </section>
    {canCreate && <VectoraizImport mode="gateway" />}
    <section aria-labelledby="your-gateways" className="min-w-0 space-y-3">
      <h2 id="your-gateways" className="text-lg font-semibold">Your gateways</h2>
      {!access ? <p role="status">Loading your gateways…</p> : access.state === 'error' ? <>
        <p role="alert">We could not load your gateways. Retry to see your existing connections.</p>
        <button type="button" className={pairingButton} onClick={refreshAccess}>Retry</button>
      </> : access.state === 'unavailable' ? <>
        <p>We could not open gateways for this account. Check your seller dashboard or retry.</p>
        <Link className="text-indigo-700 underline" href="/dashboard">Open seller dashboard</Link>
        <button type="button" className="block min-h-11 text-indigo-700 underline" onClick={refreshAccess}>Retry</button>
      </> : access.state === 'setup' ? <p>Finish your <a className="text-indigo-700 underline" href="#gateway-seller-setup">seller setup</a> to view your gateways.</p> : access.state === 'ready' && (access.gateways.length === 0 ? <p>You have no gateways yet. <a className="text-indigo-700 underline" href="#pair-gateway">Review pairing options</a> to connect one.</p> :
        <ul className="space-y-3">
          {access.gateways.map(gateway => <li key={gateway.gateway_id} className="rounded border bg-white p-4">
            <Link className="break-words font-semibold text-indigo-700 underline" href={`/dashboard/gateways/${encodeURIComponent(gateway.gateway_id)}`}>{gateway.name}</Link>
            <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <div><dt>Connection</dt><dd>{gatewayListSummary(gateway)}</dd></div>
              <div><dt>Last connected</dt><dd>{dateLabel(gateway.last_seen_at)}</dd></div>
              <div><dt>Listings</dt><dd>{gateway.listing_count}</dd></div>
              <div><dt>Open orders</dt><dd>{gateway.open_order_count}</dd></div>
              <div><dt>Can publish</dt><dd>{gateway.can_publish ? 'Yes' : 'No'}</dd></div>
            </dl>
          </li>)}
        </ul>)}
    </section>
  </section>;
}
