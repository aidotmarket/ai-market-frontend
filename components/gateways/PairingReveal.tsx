'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cancelPairingAttempt, createPairingAttempt, createPairingCode, getPairingAttempt,
  getPairingAttemptByRequest, pairingRequestError } from '@/api/sellerGateways';
import { subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { useGatewayAllAILocators } from '@/components/allai/AllAIContext';
import { readPairingReceipt, withPairingRequestLock, withPairingReceipt, writePairingReceipt, type PairingReceipt } from '@/lib/gateway-access';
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

const claimWindow = 30_000;
const claimError = 'This browser could not share the pairing request across tabs. Allow site storage and retry, or use another browser.';

function isPendingReceipt(receipt: PairingReceipt | null): boolean {
  return (receipt?.pending_until ?? 0) > Date.now();
}

function receiptForAttempt(attempt: PairingAttempt): PairingReceipt | null {
  return attempt.state === 'waiting' ? { attempt_id: attempt.attempt_id, request_id: attempt.request_id } : null;
}

const terminalCopy = {
  paired: 'Your gateway connected. Open it below to check its status.',
  expired: 'This pairing code expired.',
  cancelled: 'You cancelled this pairing code.',
  replaced: 'This pairing code was replaced. Check the browser tab where you replaced it.',
  retry: 'We could not create a pairing code. Wait a moment, then retry.',
};

export default function PairingReveal({ owner, closed, canCreate, onModeChange, onPaired, projectedAttempt, onboardingEnabled = false }: PairingControl & {
  owner: string;
  closed: boolean;
  onPaired: () => void;
  projectedAttempt: PairingAttempt | null;
  onboardingEnabled?: boolean;
}) {
  const [resume, setResume] = useState<PairingReceipt | null>();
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
  const failedCancellation = useRef<string | null>(null);
  const [clock, setClock] = useState(0);

  useLayoutEffect(() => {
    if (closed) clearReveal();
  }, [clearReveal, closed]);

  const waiting = attempt?.state === 'waiting';
  const attemptId = attempt?.attempt_id;
  const requestId = attempt?.request_id;
  useGatewayAllAILocators(attempt?.gateway_id, attemptId, undefined, onboardingEnabled);

  function accept(result: WithRetry<PairingAttempt>, groupedCode?: string) {
    const { data, retryAfter } = result;
    const timestamp = performance.now();
    const remaining = Math.max(0, Date.parse(data.expires_at) - Date.parse(data.server_time));
    setAttempt(data);
    setResume(null);
    setNextRead(timestamp + Math.max(2, retryAfter ?? 0, data.retry_after_seconds ?? 0) * 1000);
    if (data.state === 'waiting') {
      const measuredDeadline = timestamp + remaining;
      const expires = waiting && attemptId === data.attempt_id && deadline
        ? Math.min(deadline, measuredDeadline) : measuredDeadline;
      setDeadline(expires);
      setSeconds(Math.max(0, Math.ceil((expires - timestamp) / 1000)));
      if (expires <= timestamp) clearReveal();
      else if (groupedCode && !closed) setReveal(groupedCode);
    } else {
      clearReveal();
      if (data.state === 'paired' && acceptedPaired.current !== data.attempt_id) {
        acceptedPaired.current = data.attempt_id;
        onPaired();
      }
    }
  }

  const acceptRef = useRef(accept);
  useLayoutEffect(() => { acceptRef.current = accept; });

  const acceptPaired = useCallback((result: WithRetry<PairingAttempt>, expectedRequestId: string, ownsCreateLock = false) => {
    setNotice(null);
    acceptRef.current(result);
    // The server confirmed pairing. Receipt cleanup is best effort.
    void withPairingReceipt(owner, async (current, save) => {
      if (current?.request_id !== expectedRequestId) return;
      if (!ownsCreateLock && current.pending_until && result.data.request_id !== expectedRequestId) {
        // A fallback read can find the previous attempt while its replacement still owns the claim.
        await withPairingRequestLock(owner, expectedRequestId, 'create', () => { save(null); });
      } else {
        save(null);
      }
    }).catch(() => { /* Keep the paired state even if storage coordination fails. */ });
  }, [owner]);

  const initialRead = resume === undefined ? tryRead : null;
  useEffect(() => {
    if (initialRead === null) return;
    let active = true;
    void readPairingReceipt(owner).then(receipt => {
      if (!active) return;
      if (receipt === undefined) setNotice({ text: claimError, reading: true });
      else {
        setNotice(null);
        setResume(receipt);
      }
    });
    return () => { active = false; };
  }, [initialRead, owner]);

  useEffect(() => {
    if (resume !== null || pending || waiting || !projectedAttempt || projectedAttempt.state !== 'waiting' ||
        !isGatewayUuid(projectedAttempt.attempt_id) || !isGatewayUuid(projectedAttempt.request_id) ||
        observedProjection.current === projectedAttempt.attempt_id ||
        projectedAttempt.attempt_id === attemptId) return;
    const signal = visit.current?.signal;
    observedProjection.current = projectedAttempt.attempt_id;
    const receipt = receiptForAttempt(projectedAttempt);
    void withPairingReceipt(owner, (current, save) => {
      if (!signal || signal.aborted || busy.current) return;
      if (current === undefined) {
        setNotice({ text: claimError, reading: true });
        setResume(receipt);
        return;
      }
      if (!current) save(receipt);
      setResume(current ?? receipt);
    });
  }, [attemptId, owner, pending, projectedAttempt, resume, visit, waiting]);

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

  const resumeSharedReceipt = useCallback((receipt: PairingReceipt | null) => {
    clearReveal();
    setAttempt(null);
    setNotice(null);
    setNextRead(0);
    setResume(receipt);
  }, [clearReveal]);

  useEffect(() => {
    const expectedRequestId = resume?.request_id ?? requestId;
    if (pending || !expectedRequestId || (!resume && !(waiting && attemptId))) return;
    const controller = new AbortController();
    const stopped = () => controller.signal.aborted || busy.current;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    function clearMissingReceipt() {
      clearReveal();
      setAttempt(null);
      setResume(null);
      setNotice({ text: closed ? 'We could not find a saved pairing request.'
        : 'We could not find a saved pairing request. Create a code when your IT team is ready.' });
    }

    function coordinationError() {
      if (stopped()) return;
      clearReveal();
      setNotice({ text: claimError, reading: true });
    }

    function retryKnownAttempt(result: WithRetry<PairingAttempt> | null) {
      if (!resume && attemptId) {
        const delay = Math.max(2, result?.retryAfter ?? 0, result?.data.retry_after_seconds ?? 0);
        timer = setTimeout(read, delay * 1000);
      }
    }

    const read = async () => {
      if (stopped()) return;
      const saved = await readPairingReceipt(owner);
      if (stopped()) return;
      if (saved === undefined) {
        coordinationError();
        if (resume || !attemptId) return;
      }
      if (saved && saved.request_id !== expectedRequestId) {
        resumeSharedReceipt(saved);
        return;
      }
      if (!saved && resume?.pending_until) {
        clearMissingReceipt();
        return;
      }
      const receipt = saved ?? resume ?? null;
      const wasPending = isPendingReceipt(receipt);
      if (receipt?.reveal_suppressed || receipt?.cancelling) clearReveal();

      // The POST may have completed or a replacement may have claimed storage while the GET was outstanding.
      function settle(result: WithRetry<PairingAttempt> | null) {
        if (saved === undefined) {
          retryKnownAttempt(result);
          return;
        }
        return withPairingReceipt(owner, async (current, save) => {
          if (stopped()) return;
          if (current === undefined) {
            coordinationError();
            retryKnownAttempt(result);
            return;
          }
          if (current && current.request_id !== expectedRequestId) {
            resumeSharedReceipt(current);
            return;
          }
          const changed = current && (current.attempt_id !== saved?.attempt_id ||
            current.pending_until !== saved?.pending_until || current.cancelling !== saved?.cancelling ||
            current.reveal_suppressed !== saved?.reveal_suppressed);
          const confirmed = result?.data.state === 'waiting' && result.data.request_id === expectedRequestId;
          if (!current && (saved || resume?.pending_until) && (!result || confirmed)) {
            clearMissingReceipt();
            return;
          }
          if (changed || (current && !confirmed && (wasPending || isPendingReceipt(current)))) {
            timer = setTimeout(read, changed || !isPendingReceipt(current ?? receipt) ? 0 : 1000);
            return;
          }
          const next = result ? receiptForAttempt(result.data) : null;
          const reconcileCancellation = current?.cancelling && current.cancelling === failedCancellation.current;
          if (next && current?.cancelling && !reconcileCancellation) next.cancelling = current.cancelling;

          function finish() {
            if (stopped()) return;
            if (current && !save(next) && (!next || current.pending_until || reconcileCancellation)) {
              coordinationError();
              return;
            }
            if (reconcileCancellation) failedCancellation.current = null;
            if (result) {
              setNotice(previous => previous?.reading ? null : previous);
              acceptRef.current(result);
            } else {
              clearMissingReceipt();
            }
          }

          if (current?.pending_until && result?.data.request_id !== expectedRequestId) {
            // Probe without waiting while holding the receipt lock. The creator may need the receipt lock to finish.
            try {
              if (!await withPairingRequestLock(owner, current.request_id, 'create', finish) && !stopped()) {
                timer = setTimeout(read, 1000);
              }
            } catch {
              coordinationError();
            }
          } else {
            finish();
          }
        });
      }

      try {
        let result;
        if (resume) {
          try {
            result = await getPairingAttemptByRequest(resume.request_id, controller.signal);
          } catch (error) {
            if (pairingRequestError(error).status !== 404 || wasPending || !receipt?.attempt_id) throw error;
          }
          if (!wasPending && receipt?.attempt_id && (!result ||
              (result.data.state === 'retry' && result.data.attempt_id !== receipt.attempt_id))) {
            result = await getPairingAttempt(receipt.attempt_id, controller.signal);
          }
        } else if (attemptId) result = await getPairingAttempt(attemptId, controller.signal);
        if (result && !stopped()) {
          if (result.data.state === 'paired') acceptPaired(result, expectedRequestId);
          else await settle(result);
        }
      } catch (error) {
        if (stopped()) return;
        const failure = pairingRequestError(error);
        if (failure.code !== 'pairing_creation_closed' && checkMode(failure, onModeChange)) return;
        if (failure.status === 404) {
          await settle(null);
          return;
        }
        const backoff = Math.min(30, 2 ** ++failures);
        const notice = failureNotice(error, 'We could not check the pairing request. We will retry shortly.');
        const retryAt = Math.max(notice.waitUntil ?? 0, performance.now() + backoff * 1000);
        setNotice({ ...notice, waitUntil: retryAt, reading: true });
        timer = setTimeout(read, Math.max(0, retryAt - performance.now()));
      }
    };
    timer = setTimeout(read, Math.max(0, nextRead - performance.now()));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [acceptPaired, attemptId, clearReveal, closed, nextRead, onModeChange, owner, pending, requestId, resume, resumeSharedReceipt, tryRead, waiting]);

  async function recoverSharedReceipt(signal: AbortSignal) {
    const current = await readPairingReceipt(owner);
    if (signal.aborted) return;
    if (current === undefined) {
      setNotice({ text: claimError, reading: true });
      if (!waiting) setResume(undefined);
    } else {
      resumeSharedReceipt(current);
    }
  }

  async function create() {
    const signal = visit.current?.signal;
    if (!canCreate || !signal || signal.aborted || resume !== null || busy.current ||
        (notice?.waitUntil ?? 0) > performance.now()) return;
    busy.current = true;
    setPending(true);
    try {
      const requestId = crypto.randomUUID();
      if (!await withPairingRequestLock(owner, requestId, 'create', () => createWithClaim(requestId, signal)) && !signal.aborted) {
        setNotice({ text: claimError });
      }
    } catch {
      if (!signal.aborted) setNotice({ text: claimError });
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }

    async function createWithClaim(requestId: string, signal: AbortSignal) {
      const previous = attempt ? receiptForAttempt(attempt) : null;
      const claim = await withPairingReceipt(owner, (saved, save) => {
        if (signal.aborted) return null;
        if (saved === undefined) {
          setNotice({ text: claimError });
          return null;
        }
        if (saved && (saved.request_id !== previous?.request_id || isPendingReceipt(saved))) {
          return { receipt: saved };
        }
        if (previous && saved?.reveal_suppressed) previous.reveal_suppressed = true;
        const code = generatePairingCode();
        const receipt = {
          request_id: requestId, attempt_id: previous?.attempt_id, pending_until: Date.now() + claimWindow,
        };
        if (!save(receipt)) {
          setNotice({ text: claimError });
          return null;
        }
        return { receipt, code };
      }).catch(() => {
        if (!signal.aborted) setNotice({ text: 'This browser cannot create a secure pairing code. Try another browser.' });
        return null;
      });
      if (!claim || signal.aborted) return;
      const { receipt, code } = claim;
      if (!code) {
        resumeSharedReceipt(receipt);
        return;
      }
      clearReveal();
      setNotice(null);
      let renewing = true;
      // Another tab can resolve the request before the creator receives its POST response.
      const heartbeat = setInterval(() => {
        void withPairingReceipt(owner, (current, save) => renewing && !signal.aborted &&
          current?.request_id === requestId && !!current.pending_until &&
          save({ ...current, pending_until: Date.now() + claimWindow }))
          .then(kept => { if (!kept) stopRenewing(); });
      }, claimWindow / 3);
      function stopRenewing() {
        renewing = false;
        clearInterval(heartbeat);
      }
      signal.addEventListener('abort', stopRenewing, { once: true });
      try {
        const result = await createPairingAttempt({ request_id: requestId, code, replace_attempt_id: previous?.attempt_id ?? null }, signal);
        stopRenewing();
        if (signal.aborted) return;
        if (result.data.state === 'paired') {
          acceptPaired(result, requestId, true);
          return;
        }
        const confirmed = receiptForAttempt(result.data);
        const revealed = await withPairingReceipt(owner, (current, save) => {
          if (signal.aborted || current?.request_id !== requestId || current.cancelling || current.reveal_suppressed ||
              (confirmed && confirmed.request_id !== requestId) || !save(confirmed)) return false;
          acceptRef.current(result, groupCode(code));
          return true;
        });
        if (!revealed && !signal.aborted) await recoverSharedReceipt(signal);
      } catch (error) {
        stopRenewing();
        if (signal.aborted) return;
        const failure = pairingRequestError(error);
        const rejected = failure.status === 429 || failure.status === 403 || failure.status === 422;
        const modeChanged = failure.status === 410 || failure.code === 'gateway_disabled' ||
          (failure.status === 503 && failure.code === 'pairing_creation_closed');
        if ((rejected || modeChanged) && !await writePairingReceipt(owner, previous, requestId) && !modeChanged) {
          await recoverSharedReceipt(signal);
          return;
        }
        if (signal.aborted || (modeChanged && checkMode(failure, onModeChange))) return;
        const message = failureNotice(failure, 'We could not confirm whether the code was created. We will check the request before you try again.');
        setNotice({ ...message, reading: !rejected });
        if (!rejected) {
          setNextRead(message.waitUntil ?? performance.now());
          setResume(receipt);
        }
      } finally {
        stopRenewing();
        signal.removeEventListener('abort', stopRenewing);
      }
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
      const locked = await withPairingRequestLock(owner, requestId, 'cancel', () =>
        cancelWithIntent(attemptId, requestId, signal));
      if (!locked && !signal.aborted) await recoverSharedReceipt(signal);
    } catch {
      if (!signal.aborted) setNotice({ text: claimError });
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  async function cancelWithIntent(attemptId: string, requestId: string, signal: AbortSignal) {
    const intent = crypto.randomUUID();
    const recorded = await withPairingReceipt(owner, (current, save) =>
      !signal.aborted && current?.request_id === requestId &&
      save({ ...current, cancelling: intent, reveal_suppressed: true }));
    if (signal.aborted) return;
    if (!recorded) {
      setNotice({ text: claimError });
      return;
    }
    try {
      const result = await cancelPairingAttempt(attemptId, signal);
      if (signal.aborted) return;
      if (result.data.state === 'paired') {
        acceptPaired(result, requestId);
        return;
      }
      await writePairingReceipt(owner, receiptForAttempt(result.data), requestId, intent);
      if (signal.aborted) return;
      acceptRef.current(result);
    } catch (error) {
      if (!signal.aborted) {
        const failure = pairingRequestError(error);
        failedCancellation.current = intent;
        if (failure.code !== 'pairing_creation_closed' && checkMode(failure, onModeChange)) return;
        const message = failureNotice(error, 'We could not confirm cancellation. We will check the code before you try again.');
        setNotice({ ...message, reading: true });
        setNextRead(message.waitUntil ?? performance.now() + 2000);
        setResume({ attempt_id: attemptId, request_id: requestId });
      }
    }
  }

  const displayReveal = !closed && waiting && seconds > 0 && reveal;
  const coolingDown = waitUntil > Math.max(clock, performance.now());
  const retryRead = notice?.reading && (resume === undefined || resume || waiting);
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
        disabled={!canCreate || pending || resume !== null || coolingDown || (waiting && seconds === 0)}
        onClick={create}>{waiting ? 'Replace pairing code' : notice || attempt?.state === 'retry' ? 'Retry' : 'Create pairing code'}</button>}
      {waiting && <button type="button" className="min-h-11 rounded border px-4 py-2 disabled:opacity-50"
        disabled={pending || !!resume} onClick={cancel}>Cancel pairing code</button>}
    </div>
  </>;
}
