'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getGatewayDelivery, gatewayErrorCode, reissueGatewayPermission, reportGatewayProblem } from '@/api/gatewayDelivery';
import type { GatewayBlockedCode, GatewayDelivery, GatewayDeliveryFile, GatewayPermission } from '@/types/gatewayDelivery';

export const BLOCKED_MESSAGES: Record<GatewayBlockedCode, string> = {
  complete: 'Delivery is complete.',
  rate_limited: 'You have used all five re-issues for this file in the last 24 hours. Try again later.',
  gateway_unavailable: 'The gateway is unavailable. Try again later.',
  gateway_revoked: 'The gateway is no longer available. Report a problem.',
  coverage_exhausted: 'This file cannot be downloaded again. Report a problem.',
  order_not_deliverable: 'This order is no longer eligible for delivery.',
};

function errorMessage(code: string | null): string {
  switch (code) {
    case 'restart_unavailable': return 'Restart is unavailable. Choose Resume download for a new download link and copyable resume command, or report a problem.';
    case 'delivery_complete': return 'Delivery is complete.';
    case 'reissue_rate_limited': return BLOCKED_MESSAGES.rate_limited;
    case 'gateway_unavailable': return BLOCKED_MESSAGES.gateway_unavailable;
    case 'gateway_revoked': return BLOCKED_MESSAGES.gateway_revoked;
    case 'coverage_exhausted': return BLOCKED_MESSAGES.coverage_exhausted;
    case 'order_not_deliverable': return BLOCKED_MESSAGES.order_not_deliverable;
    case 'problem_window_closed': return 'The time to report a problem has ended.';
    case 'file_not_in_order': return 'Choose a file from this order.';
    default: return 'Could not complete this action. Try again.';
  }
}

function formatBytes(bytes: number) {
  return `${new Intl.NumberFormat().format(bytes)} bytes`;
}

function shellQuote(value: string) {
  return `'${value.replace(/[\x00-\x1f\x7f]/g, '').replaceAll("'", "'\\''")}'`;
}

// Both backends issue a permission with a 15 minute start window (sd = issued + 900).
const START_WINDOW_MS = 15 * 60_000;
// Small clock or network differences must not hide a link the server still honors.
const START_GRACE_MS = 2 * 60_000;

// The server judges the start time with its own clock. A fresh permission tells us
// roughly what that clock read when it was issued, so learn the buyer clock offset.
function learnClockOffset(offset: { current: number }, permission: GatewayPermission) {
  const start = Date.parse(permission.start_deadline);
  if (Number.isFinite(start)) offset.current = Date.now() - (start - START_WINDOW_MS);
}

// Buyer clock time after which an unstarted link can no longer start, or null.
function startClosesAt(permission: GatewayPermission | null, file: GatewayDeliveryFile, offset: number): number | null {
  if (!permission || file.state !== 'not_started' || !permission.start_deadline) return null;
  const start = Date.parse(permission.start_deadline);
  return Number.isFinite(start) ? start + offset + START_GRACE_MS : null;
}

function FileRow({ file, orderId, reload, report, disputable, clockOffset }: { file: GatewayDeliveryFile; orderId: string; reload: () => void; report: (fileId: string) => void; disputable: boolean; clockOffset: { current: number } }) {
  const [permission, setPermission] = useState<GatewayPermission | null>(file.permission);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [resumeAvailable, setResumeAvailable] = useState(file.state === 'in_progress' || file.transmitted_bytes > 0);
  const [restartRejected, setRestartRejected] = useState(false);
  const [verification, setVerification] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const worker = useRef<Worker | null>(null);
  const closesAt = startClosesAt(permission, file, clockOffset.current);

  useEffect(() => { setPermission(file.permission); }, [file.permission]);
  useEffect(() => {
    if (file.reissue.blocked_code || !file.reissue.allowed) {
      setResumeAvailable(false);
      setRestartRejected(false);
    } else if (file.state === 'in_progress' || file.transmitted_bytes > 0) {
      setResumeAvailable(true);
    }
  }, [file.reissue.allowed, file.reissue.blocked_code, file.state, file.transmitted_bytes]);
  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    // Hide the link once its start time passes while the page stays open, and ask
    // the server again: it may report a started download or drop the link itself.
    if (closesAt === null) return;
    const wait = closesAt - Date.now();
    const timer = setTimeout(() => { setNow(Date.now()); if (wait > 0) reload(); }, Math.min(Math.max(0, wait), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [closesAt, reload]);

  async function reissue(mode: 'restart' | 'resume') {
    setBusy(true);
    setMessage('');
    try {
      const next = await reissueGatewayPermission(orderId, file.file_id, mode);
      learnClockOffset(clockOffset, next);
      setPermission(next);
      setResumeAvailable(false);
      setRestartRejected(false);
      reload();
    } catch (error) {
      const code = gatewayErrorCode(error);
      if (code === 'restart_unavailable') {
        setResumeAvailable(true);
        setRestartRejected(true);
      }
      setMessage(errorMessage(code));
      reload();
    } finally { setBusy(false); }
  }

  function verify(picked: File | undefined) {
    if (!picked) return;
    worker.current?.terminate();
    setVerification('Checking 0%');
    let next: Worker;
    try { next = new Worker(new URL('./verifyGatewayFile.worker.ts', import.meta.url), { type: 'module' }); }
    catch { setVerification('Could not check this file.'); return; }
    worker.current = next;
    next.onmessage = (event: MessageEvent<{ progress?: number; result?: string }>) => {
      if (event.data.progress !== undefined) setVerification(`Checking ${event.data.progress}%`);
      if (event.data.result) {
        setVerification(event.data.result === 'match' ? 'File matches the committed SHA-256.' : event.data.result === 'mismatch' ? 'File does not match. Report a problem.' : 'Could not check this file.');
        next.terminate();
        if (worker.current === next) worker.current = null;
      }
    };
    next.onerror = () => { setVerification('Could not check this file.'); next.terminate(); };
    next.postMessage({ file: picked, expected: file.sha256 });
  }

  // Today's backend keeps returning an unstarted link after its start time, with
  // reissue.allowed false. A re-issue still works then: the server revokes the old
  // link and sends a new one. Rate limits arrive as blocked_code and win here.
  const startClosed = closesAt !== null && now >= closesAt;
  const activePermission = startClosed ? null : permission;
  const canReissue = (file.reissue.allowed || startClosed) && !file.reissue.blocked_code;
  const command = activePermission && `curl -C - -H ${shellQuote(`Authorization: Bearer ${activePermission.token}`)} -o ${shellQuote(file.display_name)} ${shellQuote(activePermission.download_url)}`;
  return <li className="border-t border-gray-200 py-4" data-testid="gateway-file">
    <p className="font-medium">{file.display_name}</p>
    <p className="text-sm text-gray-600">{file.state === 'delivered' ? 'Delivered' : file.state === 'in_progress' ? 'In progress' : 'Not started'} · {formatBytes(file.transmitted_bytes)} sent of {formatBytes(file.size_bytes)}</p>
    <p className="break-all text-xs text-gray-600">SHA-256: {file.sha256}</p>
    {activePermission && file.state !== 'delivered' && <div className="mt-2 flex flex-wrap gap-2">
      <a href={activePermission.browser_url} referrerPolicy="no-referrer" className="rounded bg-indigo-700 px-3 py-2 text-sm text-white">Download file</a>
      {command && <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => { if (!navigator.clipboard) { setMessage('Could not copy command.'); return; } void navigator.clipboard.writeText(command).then(() => setMessage('Command copied.')).catch(() => setMessage('Could not copy command.')); }}>Copy resume command</button>}
    </div>}
    {file.reissue.blocked_code && <p className="mt-2 text-sm">{BLOCKED_MESSAGES[file.reissue.blocked_code]}</p>}
    {resumeAvailable && canReissue && !activePermission && <button type="button" disabled={busy} className="mt-2 mr-2 rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={() => reissue('resume')}>Resume download</button>}
    {canReissue && !activePermission && !restartRejected && <button type="button" disabled={busy} className="mt-2 rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={() => reissue('restart')}>Restart download</button>}
    {disputable && (file.reissue.blocked_code === 'coverage_exhausted' || resumeAvailable || file.reissue.blocked_code === 'gateway_revoked') && <button type="button" className="ml-2 text-sm text-indigo-700 underline" onClick={() => report(file.file_id)}>Report a problem</button>}
    <label className="mt-3 block text-sm">Verify file <input type="file" className="mt-1 block text-sm" onChange={(event) => { const picked = event.currentTarget.files?.[0]; event.currentTarget.value = ''; verify(picked); }} /></label>
    {verification && <p role="status" className="mt-1 text-sm">{verification}</p>}
    {message && <p role="alert" className="mt-1 text-sm text-red-700">{message}</p>}
  </li>;
}

export default function GatewayDeliverySection({ orderId, onPresenceChange }: { orderId: string; onPresenceChange?: (present: boolean) => void }) {
  const [checked, setChecked] = useState(false);
  const [delivery, setDelivery] = useState<GatewayDelivery | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [category, setCategory] = useState<'missing_data' | 'corrupted'>('missing_data');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => {});
  // Stable, so a row's start-time timer is not reset on every render.
  const reload = useCallback(() => refresh.current(), []);
  const clockOffset = useRef(0);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastDelivery: GatewayDelivery | null = null;
    async function load(current: number) {
      try {
        const { delivery: next, retryAfter } = await getGatewayDelivery(orderId);
        if (!active || current !== generation) return;
        lastDelivery = next;
        setDelivery(next);
        const seconds = retryAfter ?? (next.files.some((file) => file.state === 'in_progress') ? 5 : 60);
        timer = setTimeout(() => { timer = undefined; void load(current); }, seconds * 1000);
      } catch (error) {
        if (!active || current !== generation) return;
        const response = (error as { response?: { status?: number; headers?: { get?: (name: string) => unknown; [name: string]: unknown } } })?.response;
        const code = gatewayErrorCode(error);
        if (response?.status === 401 || response?.status === 403 || (response?.status === 404 && ['gateway_disabled', 'not_a_gateway_order', 'order_not_found'].includes(code ?? ''))) {
          lastDelivery = null;
          setDelivery(null);
          return;
        }
        const headers = response?.headers;
        const retry = Number(headers?.get?.('retry-after') ?? headers?.['retry-after']);
        const seconds = Number.isFinite(retry) && retry > 0 ? retry : lastDelivery?.files.some((file) => file.state === 'in_progress') ? 5 : 60;
        timer = setTimeout(() => { timer = undefined; void load(current); }, seconds * 1000);
      } finally {
        if (active && current === generation) setChecked(true);
      }
    }
    refresh.current = () => { generation++; if (timer) clearTimeout(timer); timer = undefined; void load(generation); };
    refresh.current();
    return () => { active = false; generation++; if (timer) clearTimeout(timer); timer = undefined; refresh.current = () => {}; };
  }, [orderId]);

  // An unresolved request is not evidence that this is a non-gateway order.
  useEffect(() => { if (checked) onPresenceChange?.(delivery !== null); }, [checked, delivery, onPresenceChange]);

  if (!delivery) return null;
  const allDelivered = delivery.files.length > 0 && delivery.files.every((file) => file.state === 'delivered');

  async function submitProblem(event: React.FormEvent) {
    event.preventDefault();
    if (!selected.length) { setMessage('Choose at least one file.'); return; }
    setBusy(true);
    setMessage('');
    try {
      await reportGatewayProblem(orderId, { category, file_ids: selected, ...(note.trim() ? { note: note.trim() } : {}) });
      setFormOpen(false);
      setSelected([]);
      setNote('');
      refresh.current();
    } catch (error) { setMessage(errorMessage(gatewayErrorCode(error))); }
    finally { setBusy(false); }
  }

  return <section className="rounded-lg border border-gray-200 p-6" aria-label="Gateway delivery">
    <h2 className="text-lg font-semibold">Gateway delivery</h2>
    <p className="mt-1 text-sm text-gray-600">{allDelivered ? 'All files delivered.' : 'Download each file below.'}</p>
    <ul>{delivery.files.map((file) => <FileRow key={file.file_id} file={file} orderId={orderId} reload={reload} report={(fileId) => { setSelected([fileId]); setFormOpen(true); }} disputable={delivery.hold.disputable} clockOffset={clockOffset} />)}</ul>
    {delivery.problem && <p className="mt-3 text-sm" role="status">Problem {delivery.problem.state.replace('_', ' ')}. {delivery.problem.file_ids.length} file(s) reported.</p>}
    {delivery.hold.state === 'held_until' && delivery.hold.until && <p className="mt-2 text-sm">Problem window ends {new Date(delivery.hold.until).toLocaleString()}.</p>}
    {delivery.hold.disputable && <button type="button" className="mt-3 text-sm text-indigo-700 underline" onClick={() => setFormOpen(!formOpen)}>Report a problem</button>}
    {formOpen && delivery.hold.disputable && <form onSubmit={submitProblem} className="mt-3 space-y-3 border-t pt-3">
      <fieldset><legend className="text-sm font-medium">Files</legend>{delivery.files.map((file) => <label key={file.file_id} className="mt-1 block text-sm"><input type="checkbox" checked={selected.includes(file.file_id)} onChange={(event) => setSelected(event.target.checked ? [...selected, file.file_id] : selected.filter((id) => id !== file.file_id))} /> {file.display_name}</label>)}</fieldset>
      <label className="block text-sm">Problem <select value={category} onChange={(event) => setCategory(event.target.value as typeof category)} className="ml-2 border p-1"><option value="missing_data">Missing data</option><option value="corrupted">Corrupted file</option></select></label>
      <label className="block text-sm">Note (optional)<textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} className="mt-1 block w-full rounded border p-2" /></label>
      <button type="submit" disabled={busy} className="rounded bg-indigo-700 px-3 py-2 text-sm text-white disabled:opacity-50">Send report</button>
    </form>}
    {message && <p role="alert" className="mt-2 text-sm text-red-700">{message}</p>}
  </section>;
}
