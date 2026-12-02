'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cancelPairingAttempt, createPairingAttempt, createPairingCode, getPairingAttempt,
  getPairingAttemptByRequest, pairingRequestError } from '@/api/sellerGateways';
import { subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { useGatewayAllAILocators } from '@/components/allai/AllAIContext';
import { readPairingReceipt, writePairingReceipt, type PairingReceipt } from '@/lib/gateway-access';
import { isGatewayUuid, type PairingAttempt, type PairingCode, type WithRetry } from '@/types/sellerGateway';
import { dateLabel } from './presentation';

const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generatePairingCode(randomBytes?: (bytes: Uint8Array) => Uint8Array): string {
  const bytes = new Uint8Array(12);
  if (!randomBytes && typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('This browser cannot create a secure pairing code. Try another browser.');
  }
  const random = randomBytes ? randomBytes(bytes) : crypto.getRandomValues(bytes);
  if (random.length !== bytes.length) throw new Error('Secure pairing code generation failed');
  return Array.from(random, byte => alphabet[byte & 31]).join('');
}

function groupCode(code: string): string {
  return [code.slice(0, 4), code.slice(4, 8), code.slice(8, 12)].join('-');
}

export const pairingButton = 'min-h-11 rounded bg-indigo-700 px-4 py-2 text-white disabled:opacity-50';

const captureExclusions = {
  'data-replay-exclude': 'true',
  'data-sentry-mask': 'true',
  'data-allai-exclude': 'true',
};

type PairingControl = {
  canCreate: boolean;
  onModeChange: (reason: 'closed' | 'changed') => void;
};

type Notice = { text: string; waitUntil?: number; reading?: boolean };

function failureNotice(error: unknown, fallback: string): Notice {
  const { code, retryAfter, retryAt } = pairingRequestError(error);
  if (code === 'pairing_rate_limited') return {
    text: retryAt
      ? `We have paused pairing requests because there were too many. Retry at ${dateLabel(retryAt)}.`
      : 'We have paused pairing requests because there were too many. Wait a few minutes, then retry.',
    waitUntil: performance.now() + (retryAfter ?? 2) * 1000,
  };
  return {
    text: code === 'pairing_retry' ? 'We could not create a pairing code. Wait a moment, then retry.' : fallback,
    waitUntil: retryAfter ? performance.now() + retryAfter * 1000 : undefined,
  };
}

function checkMode(error: unknown, change: PairingControl['onModeChange']): boolean {
  const { status, code } = pairingRequestError(error);
  if (status === 503 && code === 'pairing_creation_closed') {
    change('closed');
    return true;
  }
  if (status === 410 || code === 'gateway_disabled') {
    change('changed');
    return true;
  }
  return false;
}

function usePairingVisit(clearReveal: () => void) {
  const visit = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    visit.current = controller;
    function leave() {
      controller.abort();
      clearReveal();
    }
    const unsubscribe = subscribeAuthSessionOwner(leave);
    window.addEventListener('pagehide', leave);
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener('pagehide', leave);
    };
  }, [clearReveal]);
  return visit;
}

export function LegacyPairing({ canCreate, onModeChange }: PairingControl) {
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState(false);
  const [expired, setExpired] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const busy = useRef(false);
  const clearReveal = useRef(() => setPairing(null)).current;
  const visit = usePairingVisit(clearReveal);

  useEffect(() => {
    if (!pairing) return;
    const timeout = setTimeout(() => {
      clearReveal();
      setExpired(true);
    }, Math.min(900_000, Math.max(0, Date.parse(pairing.expires_at) - Date.now())));
    return () => clearTimeout(timeout);
  }, [clearReveal, pairing]);

  async function create() {
    const signal = visit.current?.signal;
    if (!canCreate || !signal || signal.aborted || busy.current ||
        (notice?.waitUntil ?? 0) > performance.now()) return;
    busy.current = true;
    setPairing(null);
    setExpired(false);
    setCopyStatus('');
    setNotice(null);
    setPending(true);
    try {
      const result = await createPairingCode(signal);
      if (!signal.aborted) setPairing(result);
    } catch (error) {
      if (!signal.aborted && !checkMode(error, onModeChange)) {
        setNotice(failureNotice(error, 'We could not create a pairing code. Retry when your IT team is ready.'));
      }
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  return <>
    {notice && <p role="alert">{notice.text}</p>}
    {expired && <p role="status">This pairing code expired. Create a new code when your IT team is ready.</p>}
    <button className={pairingButton} type="button" disabled={!canCreate || pending} onClick={create}>
      {notice ? 'Retry' : 'Create pairing code'}
    </button>
    {pairing && <section aria-label="Pairing code" className="rr-block space-y-3 rounded border p-3" {...captureExclusions}>
      <p>Use the installation instructions before {dateLabel(pairing.expires_at)}.</p>
      <a className="text-indigo-700 underline" href={pairing.install_guide_url}>Read the install guide</a>
      <p>Your IT team needs the text below to connect this gateway.</p>
      <details>
        <summary className="cursor-pointer font-medium">Technical details for your IT team</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-gray-100 p-2 text-sm">{pairing.compose_snippet}</pre>
        <button type="button" className="mt-2 min-h-11 rounded border px-4 py-2" onClick={async () => {
          try {
            await navigator.clipboard.writeText(pairing.compose_snippet);
            setCopyStatus('Setup text copied.');
          } catch {
            setCopyStatus('We could not copy the setup text. Select the text above to copy it.');
          }
        }}>Copy</button>
        {copyStatus && <p role="status">{copyStatus}</p>}
      </details>
    </section>}
  </>;
}

const terminalCopy = {
  paired: 'Your gateway connected. Open it below to check its status.',
  expired: 'This pairing code expired.',
  cancelled: 'You cancelled this pairing code.',
  replaced: 'This pairing code was replaced. Check the browser tab where you replaced it.',
  retry: 'We could not create a pairing code. Wait a moment, then retry.',
};

export default function PairingReveal({ owner, closed, canCreate, onModeChange, onPaired, projectedAttempt }: PairingControl & {
  owner: string;
  closed: boolean;
  onPaired: () => void;
  projectedAttempt: PairingAttempt | null;
}) {
  const [resume, setResume] = useState<PairingReceipt | null>(() => readPairingReceipt(owner));
  const [attempt, setAttempt] = useState<PairingAttempt | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [deadline, setDeadline] = useState(0);
  const [nextRead, setNextRead] = useState(0);
  const [tryRead, setTryRead] = useState(0);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = useRef(false);
  const clearReveal = useRef(() => setReveal(null)).current;
  const visit = usePairingVisit(clearReveal);
  const acceptedPaired = useRef<string | null>(null);
  const observedProjection = useRef<string | null>(null);
  const [clock, setClock] = useState(0);

  useLayoutEffect(() => {
    if (closed) clearReveal();
  }, [clearReveal, closed]);

  const waiting = attempt?.state === 'waiting';
  const attemptId = attempt?.attempt_id;
  const requestId = attempt?.request_id;
  useGatewayAllAILocators(attempt?.gateway_id, attemptId);

  function accept(result: WithRetry<PairingAttempt>, expectedRequestId: string, groupedCode?: string) {
    const { data, retryAfter } = result;
    const timestamp = performance.now();
    const remaining = Math.max(0, Date.parse(data.expires_at) - Date.parse(data.server_time));
    setAttempt(data);
    setResume(null);
    setNextRead(timestamp + Math.max(2, retryAfter ?? 0, data.retry_after_seconds ?? 0) * 1000);
    if (data.state === 'waiting') {
      writePairingReceipt(owner, { attempt_id: data.attempt_id, request_id: data.request_id }, expectedRequestId);
      const measuredDeadline = timestamp + remaining;
      const expires = waiting && attemptId === data.attempt_id && deadline
        ? Math.min(deadline, measuredDeadline) : measuredDeadline;
      setDeadline(expires);
      setSeconds(Math.max(0, Math.ceil((expires - timestamp) / 1000)));
      if (expires <= timestamp) clearReveal();
      else if (groupedCode && !closed) setReveal(groupedCode);
    } else {
      writePairingReceipt(owner, null, expectedRequestId);
      clearReveal();
      if (data.state === 'paired' && acceptedPaired.current !== data.attempt_id) {
        acceptedPaired.current = data.attempt_id;
        onPaired();
      }
    }
  }

  const acceptRef = useRef(accept);
  useLayoutEffect(() => { acceptRef.current = accept; });

  useEffect(() => {
    if (resume || pending || waiting || !projectedAttempt || projectedAttempt.state !== 'waiting' ||
        !isGatewayUuid(projectedAttempt.attempt_id) || !isGatewayUuid(projectedAttempt.request_id) ||
        observedProjection.current === projectedAttempt.attempt_id ||
        projectedAttempt.attempt_id === attemptId) return;
    observedProjection.current = projectedAttempt.attempt_id;
    const receipt = { attempt_id: projectedAttempt.attempt_id, request_id: projectedAttempt.request_id };
    writePairingReceipt(owner, receipt);
    setResume(receipt);
  }, [attemptId, owner, pending, projectedAttempt, resume, waiting]);

  useEffect(() => {
    if (!waiting || !deadline) return;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      if (!remaining) clearReveal();
      setSeconds(remaining);
    };
    tick();
    const interval = setInterval(tick, 250);
    const expiry = setTimeout(tick, Math.max(0, deadline - performance.now()));
    return () => { clearInterval(interval); clearTimeout(expiry); };
  }, [clearReveal, deadline, waiting]);

  const waitUntil = notice?.waitUntil ?? 0;
  useEffect(() => {
    if (!waitUntil) return;
    const interval = setTimeout(() => setClock(performance.now()), Math.max(0, waitUntil - performance.now()) + 1);
    return () => clearTimeout(interval);
  }, [waitUntil]);

  useEffect(() => {
    const savedRequestId = resume?.request_id ?? requestId;
    if (pending || !savedRequestId || (!resume && !(waiting && attemptId))) return;
    const expectedRequestId = savedRequestId;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    async function read() {
      if (busy.current) return;
      try {
        let result;
        if (resume) {
          try {
            result = await getPairingAttemptByRequest(resume.request_id, controller.signal);
          } catch (error) {
            if (pairingRequestError(error).status !== 404 || !resume.attempt_id) throw error;
          }
          if (resume.attempt_id && (!result || (result.data.state === 'retry' && result.data.attempt_id !== resume.attempt_id))) {
            result = await getPairingAttempt(resume.attempt_id, controller.signal);
          }
        } else if (attemptId) result = await getPairingAttempt(attemptId, controller.signal);
        if (controller.signal.aborted || busy.current || !result) return;
        setNotice(current => current?.reading ? null : current);
        acceptRef.current(result, expectedRequestId);
      } catch (error) {
        if (controller.signal.aborted || busy.current) return;
        const failure = pairingRequestError(error);
        if (failure.code !== 'pairing_creation_closed' && checkMode(failure, onModeChange)) return;
        if (failure.status === 404) {
          writePairingReceipt(owner, null, expectedRequestId);
          clearReveal();
          setAttempt(null);
          setResume(null);
          setNotice({ text: closed ? 'We could not find a saved pairing request.'
            : 'We could not find a saved pairing request. Create a code when your IT team is ready.' });
          return;
        }
        const backoff = Math.min(30, 2 ** ++failures);
        const notice = failureNotice(error, 'We could not check the pairing request. We will retry shortly.');
        const retryAt = Math.max(notice.waitUntil ?? 0, performance.now() + backoff * 1000);
        setNotice({ ...notice, waitUntil: retryAt, reading: true });
        timer = setTimeout(read, Math.max(0, retryAt - performance.now()));
      }
    }
    timer = setTimeout(read, Math.max(0, nextRead - performance.now()));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [attemptId, clearReveal, closed, nextRead, onModeChange, owner, pending, requestId, resume, tryRead, waiting]);

  function resumeSharedReceipt(receipt: PairingReceipt) {
    clearReveal();
    setNotice(null);
    setNextRead(0);
    setResume(receipt);
  }

  async function create() {
    const signal = visit.current?.signal;
    if (!canCreate || !signal || signal.aborted || resume || busy.current ||
        (notice?.waitUntil ?? 0) > performance.now()) return;
    const previous = waiting && attempt ? { attempt_id: attempt.attempt_id, request_id: attempt.request_id } : null;
    const saved = readPairingReceipt(owner);
    if (saved && saved.request_id !== previous?.request_id) {
      resumeSharedReceipt(saved);
      return;
    }
    let code: string;
    let requestId: string;
    try {
      code = generatePairingCode();
      requestId = crypto.randomUUID();
    } catch {
      setNotice({ text: 'This browser cannot create a secure pairing code. Try another browser.' });
      return;
    }
    const receipt = { request_id: requestId, ...(previous ? { attempt_id: previous.attempt_id } : {}) };
    const competingReceipt = writePairingReceipt(owner, receipt, saved?.request_id ?? null);
    if (competingReceipt) {
      resumeSharedReceipt(competingReceipt);
      return;
    }
    busy.current = true;
    clearReveal();
    setNotice(null);
    setPending(true);
    try {
      const result = await createPairingAttempt({ request_id: requestId, code, replace_attempt_id: previous?.attempt_id ?? null }, signal);
      if (!signal.aborted) acceptRef.current(result, requestId, groupCode(code));
    } catch (error) {
      if (signal.aborted) return;
      const failure = pairingRequestError(error);
      if (checkMode(failure, onModeChange)) { writePairingReceipt(owner, previous, requestId); return; }
      const message = failureNotice(failure, 'We could not confirm whether the code was created. We will check the request before you try again.');
      setNotice({ ...message, reading: failure.status !== 429 && failure.status !== 403 && failure.status !== 422 });
      if (failure.status === 429 || failure.status === 403 || failure.status === 422) {
        writePairingReceipt(owner, previous, requestId);
      } else {
        setNextRead(message.waitUntil ?? performance.now());
        setResume(receipt);
      }
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  async function cancel() {
    const signal = visit.current?.signal;
    if (!signal || signal.aborted || !attemptId || !requestId || resume || busy.current || !waiting) return;
    busy.current = true;
    clearReveal();
    setPending(true);
    setNotice(null);
    try {
      const result = await cancelPairingAttempt(attemptId, signal);
      if (!signal.aborted) acceptRef.current(result, requestId);
    } catch (error) {
      if (!signal.aborted) {
        const failure = pairingRequestError(error);
        if (failure.code !== 'pairing_creation_closed' && checkMode(failure, onModeChange)) return;
        const message = failureNotice(error, 'We could not confirm cancellation. We will check the code before you try again.');
        setNotice({ ...message, reading: true });
        setNextRead(message.waitUntil ?? performance.now() + 2000);
        if (attempt) setResume({ attempt_id: attemptId, request_id: attempt.request_id });
      }
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  const displayReveal = !closed && waiting && seconds > 0 && reveal;
  const coolingDown = waitUntil > Math.max(clock, performance.now());
  const retryRead = notice?.reading && (resume || waiting);
  const canCreateAgain = !closed && (attempt?.state === 'expired' || attempt?.state === 'cancelled');
  return <>
    {notice && <p role="alert">{notice.text}</p>}
    {resume && !notice && <p role="status">Checking your previous pairing request…</p>}
    {waiting && !displayReveal && !resume && <p>{seconds > 0
      ? 'A pairing code is still active.' + (closed ? '' : ' If you no longer have it, replace it.')
      : 'The code has reached its time limit. We are checking whether your gateway connected.'}</p>}
    {attempt && attempt.state !== 'waiting' && !notice && <p role="status">
      {terminalCopy[attempt.state]}{canCreateAgain && ' Create a new code when your IT team is ready.'}
    </p>}
    {attempt?.state === 'paired' && isGatewayUuid(attempt.gateway_id) && <a className="block text-indigo-700 underline"
      href={`/dashboard/gateways/${encodeURIComponent(attempt.gateway_id)}`}>Open gateway</a>}
    {displayReveal && <section aria-label="Pairing code" className="rr-block space-y-2 rounded border bg-indigo-50 p-3" {...captureExclusions}>
      <p>Enter this code in the gateway setup prompt. It appears once here.</p>
      <code className="block break-words text-xl font-bold tracking-wider">{displayReveal}</code>
      <p>Time left {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p>
    </section>}
    <div className="flex flex-wrap gap-2">
      {closed && <button type="button" className={pairingButton} disabled>Create pairing code</button>}
      {retryRead ? <button type="button" className={pairingButton} disabled={pending || coolingDown}
        onClick={() => setTryRead(n => n + 1)}>Retry status check</button> : !closed && <button type="button" className={pairingButton}
        disabled={!canCreate || pending || !!resume || coolingDown || (waiting && seconds === 0)}
        onClick={create}>{waiting ? 'Replace pairing code' : notice || attempt?.state === 'retry' ? 'Retry' : 'Create pairing code'}</button>}
      {waiting && <button type="button" className="min-h-11 rounded border px-4 py-2 disabled:opacity-50"
        disabled={pending || !!resume} onClick={cancel}>Cancel pairing code</button>}
    </div>
  </>;
}
