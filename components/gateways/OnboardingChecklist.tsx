'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { acknowledgeGatewayLocalReport, gatewayChecklistRequestError, getGatewayOnboarding, startDoorCheck } from '@/api/sellerGateways';
import { useGatewayAllAILocators } from '@/components/allai/AllAIContext';
import type { GatewayFile, GatewayOnboarding } from '@/types/sellerGateway';
import {
  checklistAdvice, checklistOwner, checklistSource, checklistStatus, checklistTitle, dateLabel,
} from './presentation';
import SellerSetupPanel from './SellerSetupPanel';

const button = 'min-h-11 rounded border px-3 py-2 disabled:opacity-50';
const link = 'text-indigo-700 underline';
const gatewayList = '/dashboard/gateways';

type Snapshot = { data: GatewayOnboarding; requestedAt: number; version: number };

export default function OnboardingChecklist({ gatewayId, listingId, files, refreshVersion = 0, canRetry = false,
  onExposureLost, onIdentityActionRequired }: {
  gatewayId: string;
  listingId?: string;
  files: GatewayFile[];
  refreshVersion?: number;
  canRetry?: boolean;
  onExposureLost?: () => void;
  onIdentityActionRequired?: (required: boolean) => void;
}) {
  const [lastRead, setSnapshot] = useState<Snapshot | null>(null);
  const snapshot = lastRead?.version === refreshVersion ? lastRead : null;
  const [readFailed, setReadFailed] = useState(false);
  const [now, setNow] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryUntil, setRetryUntil] = useState(0);
  const [retryNotice, setRetryNotice] = useState('');
  const [retryError, setRetryError] = useState('');
  const [exposureLost, setExposureLost] = useState(false);
  const [reportAckPending, setReportAckPending] = useState(false);
  const [reportAcknowledged, setReportAcknowledged] = useState(false);
  const [reportError, setReportError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const version = useRef(refreshVersion);
  useLayoutEffect(() => { version.current = refreshVersion; }, [refreshVersion]);
  const refresh = useRef<() => void>(() => {});
  const data = snapshot?.data;
  const isCurrentSnapshot = snapshot && snapshot.requestedAt + 60_000 > now && !readFailed && !exposureLost;
  const mode = data?.evidence.mode ?? 'off';
  useGatewayAllAILocators(isCurrentSnapshot ? gatewayId : undefined, isCurrentSnapshot ? data?.attempt?.attempt_id : undefined,
    isCurrentSnapshot ? listingId : undefined);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let failures = 0;
    let nextRead = 0;
    async function read() {
      if (controller.signal.aborted) return;
      if (running) return;
      clearTimeout(timer);
      if (Date.now() < nextRead) {
        timer = setTimeout(read, nextRead - Date.now());
        return;
      }
      running = true;
      const readVersion = version.current;
      const requestedAt = Date.now();
      let delay = 5;
      try {
        const { data, retryAfter } = await getGatewayOnboarding(controller.signal, {
          gateway_id: gatewayId,
          ...(listingId ? { listing_id: listingId } : {}),
        });
        if (controller.signal.aborted) return;
        failures = 0;
        const receivedAt = Date.now();
        setNow(receivedAt);
        setSnapshot({ data, requestedAt, version: readVersion });
        if (version.current === readVersion) {
          onIdentityActionRequired?.(data.items.some(item => item.next_action === 'ack_identity'));
        }
        setReadFailed(false);
        nextRead = receivedAt + Math.max(retryAfter ?? 0, data.retry_after_seconds) * 1000;
        delay = data.ready_to_list && version.current === readVersion ? 30 : 5;
      } catch (cause) {
        if (controller.signal.aborted) return;
        const { code, retryAfter } = gatewayChecklistRequestError(cause);
        setSnapshot(null);
        if (code === 'gateway_onboarding_unavailable') {
          setExposureLost(true);
          onExposureLost?.();
          request.current?.abort();
          return;
        }
        setReadFailed(true);
        delay = Math.min(60, 2 ** ++failures);
        nextRead = Date.now() + Math.max(delay, retryAfter ?? 0) * 1000;
      } finally {
        running = false;
      }
      timer = setTimeout(read, Math.max(delay * 1000, nextRead - Date.now()));
    }
    refresh.current = () => { void read(); };
    window.addEventListener('focus', refresh.current);
    const focus = refresh.current;
    return () => {
      controller.abort();
      request.current?.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', focus);
    };
  }, [gatewayId, listingId, onExposureLost, onIdentityActionRequired]);

  useEffect(() => { refresh.current(); }, [gatewayId, listingId, refreshVersion]);

  const expiresAt = snapshot && data?.evidence.expires_at
    ? snapshot.requestedAt + Date.parse(data.evidence.expires_at) - Date.parse(data.as_of) : 0;
  const snapshotDeadline = snapshot ? snapshot.requestedAt + 60_000 : 0;
  useEffect(() => {
    const timers = [expiresAt, snapshotDeadline, retryUntil].filter(at => at > Date.now()).map(at =>
      setTimeout(() => setNow(Date.now()), at - Date.now()));
    return () => timers.forEach(clearTimeout);
  }, [expiresAt, snapshotDeadline, retryUntil]);

  const staleSnapshot = snapshotDeadline > 0 && snapshotDeadline <= now;
  const downloadExpired = expiresAt !== 0 && expiresAt <= now;
  const isRevoked = data?.items.some(item => item.id === 'revocation' && item.state !== 'ready');
  const download = data?.items.find(item => item.id === 'download');
  const address = data?.items.find(item => item.id === 'door');
  const authorizeRetry = canRetry && !isRevoked && address && address.code !== 'door_url_missing' &&
    (mode === 'off' ? address.state === 'failed' || address.state === 'unverified' : download &&
      (download.next_action === 'repair_door' || download.next_action === 'restart_or_upgrade_kit' ||
        (downloadExpired || download.state === 'unverified') && (download.next_action === 'wait_for_aim' ||
          download.source === 'outside_worker')));
  const freshDownload = data?.evidence.protocol === 1 && expiresAt > now;
  const ready = data?.ready_to_list && (mode !== 'enforce' || freshDownload);
  const mayAcknowledgeReport = canRetry && !isRevoked && data?.items.some(item => item.id === 'install' &&
    item.next_action === 'run_preflight' && item.source === 'none' && (reportAcknowledged || !item.evidence_at));

  async function acknowledgeReport() {
    if (!mayAcknowledgeReport || !isCurrentSnapshot || reportAcknowledged || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReportAckPending(true);
    setReportError(false);
    try {
      await acknowledgeGatewayLocalReport(gatewayId, controller.signal);
      if (!controller.signal.aborted) setReportAcknowledged(true);
    } catch {
      if (!controller.signal.aborted) setReportError(true);
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setReportAckPending(false);
        refresh.current();
      }
    }
  }

  async function retryDownload() {
    if (!authorizeRetry || request.current || Date.now() < retryUntil || staleSnapshot) return;
    const controller = new AbortController();
    request.current = controller;
    setRetrying(true);
    setRetryError('');
    setRetryNotice('');
    try {
      const result = await startDoorCheck(gatewayId, controller.signal);
      if (controller.signal.aborted) return;
      setRetryNotice(result.data.next_attempt_at
        ? `Check requested for ${dateLabel(result.data.next_attempt_at)}.`
        : 'Check requested. Check here for the result.');
      setRetryUntil(Date.now() + (mode === 'off' ? 60_000 : 120_000));
    } catch (cause) {
      if (controller.signal.aborted) return;
      const { code, retryAfter, resetAt } = gatewayChecklistRequestError(cause);
      if (code === 'door_check_rate_limited' || retryAfter !== null) {
        setRetryUntil(Date.now() + (retryAfter ?? 120) * 1000);
        setRetryError(resetAt ? `Please wait until ${dateLabel(resetAt)} before requesting another check.`
          : 'Another check is running or the retry limit was reached. Wait before requesting another check.');
      } else {
        setRetryError('We could not start a check. Review the download address and try again.');
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setRetrying(false);
        refresh.current();
      }
    }
  }

  if (exposureLost) return null;
  const gatewayHref = `${gatewayList}/${encodeURIComponent(gatewayId)}`;
  return <section aria-label="Gateway setup checklist" className="min-w-0 space-y-3 rounded border bg-white p-4">
    <h2 className="text-xl font-semibold">Gateway setup checklist</h2>
    {readFailed || staleSnapshot ? <>
      <p role="alert">We could not verify your current setup. Refresh the checklist to see where you left off.</p>
      <button type="button" className={button} onClick={() => refresh.current()}>Refresh checklist</button>
    </> : !data ? <p role="status">Checking your setup…</p> : <>
      <p>{ready ? (listingId ? 'Gateway and selected files are ready. Finish the price and licence in the listing editor.'
        : 'Gateway ready. Choose files below to create a draft.') : 'Review the steps below to continue setup.'}</p>
      {mode === 'observe' && <p>Observation mode. We’re monitoring test downloads. The address check still controls download eligibility.</p>}
      {data.onboarding_started_at && <p>Setup started {dateLabel(data.onboarding_started_at)}.</p>}
      {data.first_ready_at && <p>First ready to list {dateLabel(data.first_ready_at)}.</p>}
      <p className="text-sm text-gray-600">Checklist updated {dateLabel(data.as_of)}.</p>
      {data.missing_steps.length > 0 && <SellerSetupPanel missingSteps={data.missing_steps} />}
      <ol className="list-decimal space-y-2 pl-5">
        {data.items.map(item => {
          const isDownload = item.id === 'download';
          const expired = isDownload && downloadExpired;
          const inactive = isDownload && mode === 'off';
          const untested = isDownload && !freshDownload && item.state === 'ready';
          const status = inactive ? 'Not running' : expired || untested || item.code === 'gateway_onboarding_read_failed' ?
            'Unverified' : checklistStatus[item.state] ?? 'Unverified';
          const action = item.next_action;
          const advice = checklistAdvice(item, files);
          const target = action === 'set_door' || action === 'repair_door' ? '#download-address'
            : action === 'ack_identity' ? '#gateway-identity'
            : action === 'describe_file' || action === 'retry_description' ? '#gateway-files' : null;
          return <li key={item.id} className="min-w-0 space-y-1 rounded border p-3 [overflow-wrap:anywhere]">
            <h3 className="font-medium">{checklistTitle(item, files)}</h3>
            <p className={expired ? 'font-medium text-red-700' : undefined}>{status} · {checklistOwner[item.owner] ?? 'ai.market'}</p>
            <p className="text-sm text-gray-600">{checklistSource[item.source] ?? 'No evidence yet'}{item.evidence_at && ` · ${dateLabel(item.evidence_at)}`}</p>
            {inactive ? <p>We check whether your public address can be reached.</p> : expired ? <p>The last test download expired. Wait for the next check or ask your IT team to review the connection.</p>
              : untested ? <p>A connection check alone cannot verify a test download.</p>
                : <>{advice && <p>{advice}</p>}
                  {item.next_check_at && item.state !== 'ready' && <p>Next check {dateLabel(item.next_check_at)}.</p>}</>}
            {target && <Link className={link} href={listingId ? gatewayHref + target : target}>{
              action === 'ack_identity' ? 'Read identity notice' : action === 'set_door' || action === 'repair_door' ? 'Review download address' : 'Review gateway files'
            }</Link>}
            {(action === 'create_code' || action === 'replace_code' || action === 'run_preflight' || action === 'upgrade_kit') &&
              <Link className={link} href={gatewayList}>{action === 'create_code' || action === 'replace_code' ? 'Pair a gateway' : 'Review setup guide'}</Link>}
            {item.code === 'egress_unknown' && item.owner === 'aim' && <Link className={link} href="/support">Contact support</Link>}
            {item.code === 'gateway_onboarding_read_failed' && <button type="button" className={button} onClick={() => refresh.current()}>Refresh checklist</button>}
            {item.id === 'install' && mayAcknowledgeReport && (reportAcknowledged ? <p role="status">Review confirmed.</p> :
              <details>
                <summary>Confirm local setup review</summary>
                <p>Use this after you and your IT team have reviewed the local setup checks. ai.market verifies the connection separately.</p>
                {reportError && <p role="alert">We could not save your confirmation. Try again.</p>}
                <button type="button" className={button} disabled={reportAckPending || retrying} onClick={acknowledgeReport}>Confirm setup review</button>
              </details>)}
          </li>;
        })}
      </ol>
      {retryError && <p role="alert">{retryError}</p>}
      {retryNotice && <p role="status">{retryNotice}</p>}
      {authorizeRetry && <>
        <p>After your IT team checks the connection, request another check.</p>
        <button type="button" className={button} onClick={retryDownload} disabled={retrying || reportAckPending || retryUntil > now}>
          {retrying ? 'Requesting check…' : mode === 'off' ? 'Retry address check' : 'Retry test download'}
        </button>
      </>}
    </>}
  </section>;
}
