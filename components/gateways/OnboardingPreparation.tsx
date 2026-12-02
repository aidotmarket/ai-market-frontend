'use client';

import { useEffect, useRef, useState } from 'react';
import { getGatewayOnboarding, pairingRequestError, saveGatewayPreparation, startGatewayOnboarding } from '@/api/sellerGateways';
import type { GatewayConnection, GatewayOnboarding, GatewayPlatform, GatewayPreparation, GatewayRelease } from '@/types/sellerGateway';

const platforms = {
  linux_server: 'Linux server',
  linux_cloud: 'Linux cloud server',
  windows_wsl2: 'Windows with WSL 2',
};
const connections = {
  own_https: 'Your own HTTPS connection',
  cloudflare_named: 'Named Cloudflare tunnel',
};
const primary = 'min-h-11 rounded bg-indigo-700 px-4 py-2 text-white disabled:opacity-50';

export default function OnboardingPreparation({ release, onProjection }: {
  release: GatewayRelease | null;
  onProjection: (projection: GatewayOnboarding | null) => void;
}) {
  const [projection, setProjection] = useState<GatewayOnboarding | null>(null);
  const [readError, setReadError] = useState(false);
  const [readAgain, setReadAgain] = useState(0);
  const [pending, setPending] = useState<'start' | 'save' | null>(null);
  const [actionError, setActionError] = useState<'start' | 'save' | 'copy' | null>(null);
  const request = useRef<AbortController | null>(null);
  const startId = useRef<string | null>(null);
  const nextRead = useRef(0);
  const [platform, setPlatform] = useState<GatewayPlatform | ''>('');
  const [connection, setConnection] = useState<GatewayConnection>('own_https');
  const [provider, setProvider] = useState(false);
  const [traffic, setTraffic] = useState(false);
  const [terms, setTerms] = useState(false);
  const [availability, setAvailability] = useState(false);
  const [licence, setLicence] = useState(false);
  const [saved, setSaved] = useState<GatewayPreparation | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let running = false;
    async function read() {
      if (controller.signal.aborted || running) return;
      if (performance.now() < nextRead.current) {
        clearTimeout(timer);
        timer = setTimeout(read, nextRead.current - performance.now());
        return;
      }
      running = true;
      clearTimeout(timer);
      let delay = 5;
      try {
        const { data, retryAfter } = await getGatewayOnboarding(controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        setProjection(data);
        onProjection(data);
        setReadError(false);
        nextRead.current = performance.now() + Math.max(retryAfter ?? 0, data.retry_after_seconds ?? 0) * 1000;
        delay = data.ready_to_list ? 30 : 5;
      } catch (error) {
        if (controller.signal.aborted) return;
        setReadError(true);
        delay = Math.min(30, 2 ** ++failures);
        nextRead.current = performance.now() + Math.max(delay, pairingRequestError(error).retryAfter ?? 0) * 1000;
      } finally {
        running = false;
      }
      timer = setTimeout(read, Math.max(delay * 1000, nextRead.current - performance.now()));
    }
    void read();
    window.addEventListener('focus', read);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', read);
    };
  }, [onProjection, pending, readAgain]);

  const windows = platform === 'windows_wsl2';
  const needsTerms = provider || connection === 'cloudflare_named';
  const canSave = !!platform && !!release && traffic && (!needsTerms || terms) && (!windows || (availability && licence));

  async function begin() {
    if (request.current || projection?.onboarding_started_at) return;
    const controller = new AbortController();
    request.current = controller;
    setPending('start');
    setActionError(null);
    try {
      startId.current ??= crypto.randomUUID();
      const { started_at } = await startGatewayOnboarding(startId.current, controller.signal);
      if (!controller.signal.aborted) {
        setProjection(current => current ? { ...current, onboarding_started_at: started_at } : current);
      }
    } catch {
      if (!controller.signal.aborted) setActionError('start');
    } finally {
      if (!controller.signal.aborted) { request.current = null; setPending(null); }
    }
  }

  async function save() {
    if (!canSave || !platform || !release || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending('save');
    setActionError(null);
    const input: GatewayPreparation = {
      kit_version: release.kit_version,
      platform,
      door_choice: connection,
      provider_in_front: provider,
      traffic_disclosure_ack: true,
      ...(needsTerms ? { plan_terms_ack: true } : {}),
      ...(windows ? { windows_availability_ack: true, docker_licence_ack: true } : {}),
    };
    try {
      const data = await saveGatewayPreparation(input, controller.signal);
      if (controller.signal.aborted) return;
      setProjection(data);
      onProjection(data);
      setSaved(input);
    } catch {
      if (!controller.signal.aborted) setActionError('save');
    } finally {
      if (!controller.signal.aborted) { request.current = null; setPending(null); }
    }
  }

  function edit() {
    setSaved(null);
    setCopied(false);
    setActionError(null);
  }

  const handoff = saved && saved.kit_version === release?.kit_version
    ? [
      `Platform: ${platforms[saved.platform]}`,
      `Connection: ${connections[saved.door_choice]}${saved.provider_in_front && saved.door_choice === 'own_https' ? ' with a provider in front' : ''}`,
      `Release: ${saved.kit_version}`,
      'Checklist: Setup choices saved. Follow the install guide before pairing.',
    ].join('\n')
    : null;

  return <section aria-labelledby="prepare-gateway" className="space-y-4 rounded border bg-white p-4">
    <h2 id="prepare-gateway" className="text-lg font-semibold">Prepare your gateway</h2>
    <div aria-label="Before you choose" className="space-y-2 rounded bg-indigo-50 p-3 text-sm">
      <p>Your files stay on your own infrastructure. Buyers receive copies when they purchase access.</p>
      <p>ai.market receives limited approved metadata, such as the column names you approve for sharing.</p>
      <p>Your own HTTPS connection is the default choice.</p>
      <p>If you put a proxy or tunnel provider in front of your gateway, it ends the encrypted connection and can see the data that passes through it. Your plan terms must allow data delivery.</p>
      <p>Automatic 4 KB connection checks run every two minutes. Full checks use about 200 KB at setup, reconnect, address change and recovery.</p>
    </div>

    {readError ? <div className="space-y-2">
      <p role="alert">We could not check your setup. Retry to see where you left off.</p>
      <button type="button" className={primary} onClick={() => setReadAgain(n => n + 1)}>Retry</button>
    </div> : !projection ? <p role="status">Checking your setup…</p> : !projection.onboarding_started_at ? <>
      {actionError === 'start' && <p role="alert">We could not confirm that setup started. Retry to continue.</p>}
      <button type="button" className={primary} disabled={pending !== null} onClick={begin}>
        {actionError === 'start' ? 'Retry' : 'Start setup'}
      </button>
    </> : <>
      {!saved && projection.journey_acknowledged && <p>Your setup choices were saved before. Review your choices below to save them again or prepare a summary for your IT team.</p>}
      <fieldset disabled={pending !== null} className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="gateway-platform" className="block font-medium">1. Choose a platform</label>
          <select id="gateway-platform" className="max-w-full rounded border p-2" value={platform} onChange={event => {
            edit();
            setPlatform(event.target.value as GatewayPlatform | '');
            setAvailability(false);
            setLicence(false);
          }}>
            <option value="">Select a platform</option>
            {Object.entries(platforms).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          {windows && <div className="space-y-2">
            <p>Set the gateway to start when someone signs in to Windows. Keep the computer awake while buyers need access. After a restart or sign-out, sign back in and check that the gateway is running.</p>
            <p>Use Docker to run the gateway. Check that your Docker licence covers this use.</p>
            <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={availability} onChange={event => { edit(); setAvailability(event.target.checked); }} />Confirm the Windows sign-in and sleep settings</label>
            <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={licence} onChange={event => { edit(); setLicence(event.target.checked); }} />Confirm your Docker licence covers this use</label>
          </div>}
        </div>

        <div className="space-y-2">
          <label htmlFor="gateway-connection" className="block font-medium">2. Choose a connection</label>
          <select id="gateway-connection" className="max-w-full rounded border p-2" value={connection} onChange={event => {
            edit();
            setConnection(event.target.value as GatewayConnection);
            setProvider(false);
            setTraffic(false);
            setTerms(false);
          }}>
            {Object.entries(connections).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          {connection === 'own_https' ? <>
            <p>Use a permanent web address you control. If a provider handles encryption for you, use a certificate it supplies or one your IT team installs.</p>
            <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={provider} onChange={event => {
              edit();
              setProvider(event.target.checked);
              setTraffic(false);
              setTerms(false);
            }} />A proxy or tunnel provider sits in front of this connection</label>
          </> : <p>Set up a named tunnel and permanent web address in your Cloudflare account. Temporary tunnels do not work for buyer downloads.</p>}
          <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={traffic} onChange={event => { edit(); setTraffic(event.target.checked); }} />Confirm you read how data is transferred</label>
          {needsTerms && <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={terms} onChange={event => { edit(); setTerms(event.target.checked); }} />Confirm your provider plan allows data delivery</label>}
        </div>
      </fieldset>

      <h3 className="font-medium">3. Save and install</h3>
      {actionError === 'save' && <p role="alert">We could not confirm your choices were saved. Retry before installing.</p>}
      {!handoff ? <>
        <p>Save your choices and confirmations to open the install guide.</p>
        <button type="button" className={primary} onClick={save} disabled={!canSave || pending !== null}>
          {actionError === 'save' ? 'Retry' : 'Save setup choices'}
        </button>
      </> : <>
        <p role="status">Your setup choices are saved.</p>
        <a className="block text-indigo-700 underline" href={release?.install_guide_url}>Read the install guide</a>
        <p>Send this setup summary to your IT team.</p>
        <pre className="whitespace-pre-wrap break-words rounded bg-gray-100 p-3 font-sans text-sm">{handoff}</pre>
        {actionError === 'copy' && <p role="alert">We could not copy the summary. Select the text above to copy it, or retry.</p>}
        <button type="button" className={primary} onClick={async () => {
          try {
            await navigator.clipboard.writeText(handoff);
            setCopied(true);
            setActionError(null);
          } catch { setActionError('copy'); }
        }}>{actionError === 'copy' ? 'Retry' : 'Copy setup summary'}</button>
        {copied && <span role="status"> Summary copied.</span>}
      </>}
    </>}
  </section>;
}
