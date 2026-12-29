'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getGatewayDelivery, gatewayErrorCode, refusedReplacesJti, reissueGatewayPermission, reportGatewayProblem, supersededDetails } from '@/api/gatewayDelivery';
import TechnicalDetails from '@/components/TechnicalDetails';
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
// After a refused replaces_jti: first LOADING, then OUT_OF_DATE once a GET
// answer arrived, or LOAD_FAILED while the page waits to try again.
const LOADING = 'Nothing changed and no new link was used. The page is loading the current state.';
const OUT_OF_DATE = 'Nothing changed and no new link was used. The page now shows the current state. You can try again.';
const LOAD_FAILED = 'Nothing changed and no new link was used. The current state did not load. The page will try again.';
const LET_FINISH = 'If a download is still running, let it finish.';
const QUOTA_NOTE = 'That uses one of the 5 new links you can get for this file in 24 hours.';
// file.sha256 is the purchased version's record of this file. Downloads are not
// checked automatically; Verify file compares a copy the buyer picks, in the browser.
export const VERIFY_FILE_HINT = 'To check a copy you downloaded, choose it under Verify file. We compare it with the file in the version you bought.';
export const VERIFY_MATCH = 'This file matches the file in the version you bought.';
export const VERIFY_MISMATCH = 'This file does not match the file in the version you bought. Report a problem.';

// clock.current is the buyer clock minus the server clock in ms, or null while
// no answer has told us the server time. Without it the buyer clock alone never
// hides a link: the page shows the link and, after its start time, a quiet way
// to get a new one.
type Clock = { current: number | null };
// Loads the delivery again: true when an answer arrived, false when the load
// failed (the section tries again later), null when a newer load took over.
type Reload = () => Promise<boolean | null>;

// When a link stops being usable (buyer clock), and whether the page may then
// hide it (hide) or should keep it and add the quiet choice (hide false).
function linkCloses(permission: GatewayPermission | null, file: GatewayDeliveryFile, offset: number | null): { at: number; hide: boolean } | null {
  if (!permission || file.state === 'delivered') return null;
  if (permission.reusable_until !== undefined) {
    // Backend #1511 says whether this very jti was bound. A bound link works
    // until its transfer deadline (= reusable_until). An unbound one stops at
    // reusable_until, even when the file is in progress because of an earlier link.
    if (permission.bound && offset === null) return null;
    const at = Date.parse(permission.reusable_until);
    if (!Number.isFinite(at)) return null;
    return offset === null ? { at, hide: false } : { at: at + offset, hide: true };
  }
  // Today's backend returns a link until its transfer deadline and does not say
  // whether it was bound. A file not started proves this link never ran (up to
  // the grace), so with the server time the page may hide it. A file in progress
  // may be running on this link, so the page keeps the link and only adds the
  // quiet choice: one click can then replace it, and resume keeps the bytes.
  const start = Date.parse(permission.start_deadline);
  if (!Number.isFinite(start)) return null;
  return { at: start + START_GRACE_MS + (offset ?? 0), hide: offset !== null && file.state === 'not_started' };
}

function FileRow({ file, orderId, reload, report, disputable, clock }: { file: GatewayDeliveryFile; orderId: string; reload: Reload; report: (fileId: string) => void; disputable: boolean; clock: Clock }) {
  const [permission, setPermission] = useState<GatewayPermission | null>(file.permission);
  const [latestJti, setLatestJti] = useState<string | null>(file.latest_jti ?? null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [resumeAvailable, setResumeAvailable] = useState(file.state === 'in_progress' || file.transmitted_bytes > 0);
  const [restartRejected, setRestartRejected] = useState(false);
  const [verification, setVerification] = useState('');
  // Set when a replacement stopped because the page was out of date: no click
  // acts until the next GET answer shows the current state.
  const [stale, setStale] = useState(false);
  // Set when a replacement of a link that may carry a download failed: the old
  // link may not have been stopped, so its download may still be running.
  const [mayRun, setMayRun] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const worker = useRef<Worker | null>(null);
  // Every GET answer is the server's present view, also when it repeats null.
  // Synced during render, so a stale link is never drawn next to the new answer.
  const [seenFile, setSeenFile] = useState(file);
  if (seenFile !== file) {
    setSeenFile(file);
    setPermission(file.permission);
    setLatestJti(file.latest_jti ?? null);
    if (stale) {
      setStale(false);
      setNotice(OUT_OF_DATE);
    }
  }
  const closes = linkCloses(permission, file, clock.current);
  const closesAt = closes?.at ?? null;
  // Only backend #1511 accepts replaces_jti; today's backend refuses the field.
  const namesLink = file.latest_jti !== undefined;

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
    // Close the link once it stops being usable while the page stays open, and
    // ask the server again: it may report a started download or drop the link.
    if (closesAt === null) return;
    const wait = closesAt - Date.now();
    const timer = setTimeout(() => { setNow(Date.now()); if (wait > 0) void reload(); }, Math.min(Math.max(0, wait), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [closesAt, reload]);

  async function reissue(mode: 'restart' | 'resume') {
    setBusy(true);
    setMessage('');
    setNotice('');
    try {
      const replacesJti = namesLink ? permission?.jti ?? latestJti : null;
      let result;
      try { result = await reissueGatewayPermission(orderId, file.file_id, mode, replacesJti); }
      catch (error) {
        if (!replacesJti || !refusedReplacesJti(error)) throw error;
        // The GET came from backend #1511 and the POST from today's backend (a
        // rollback). Nothing changed. Do not ask again without replaces_jti: that
        // could stop a newer download in another tab. Show the current state.
        setStale(true);
        setNotice(LOADING);
        // Success is shown when the new answer arrives (see seenFile above).
        void reload().then((loaded) => { if (loaded === false) setNotice((shown) => (shown === LOADING ? LOAD_FAILED : shown)); });
        return;
      }
      const { permission: next, offset } = result;
      if (offset !== null) clock.current = offset;
      else {
        // A fresh permission tells us roughly what the server clock read when
        // it was issued: its start time minus the window.
        const start = Date.parse(next.start_deadline);
        if (Number.isFinite(start)) clock.current = Date.now() - (start - START_WINDOW_MS);
      }
      setPermission(next);
      setLatestJti(next.jti);
      setResumeAvailable(false);
      setRestartRejected(false);
      setMayRun(false);
      void reload();
    } catch (error) {
      const code = gatewayErrorCode(error);
      if (code === 'permission_superseded' || code === 'permission_in_use') {
        // Nothing was revoked and no new link was counted. Show the link the
        // server has now, or none, and let the next GET fill in the rest.
        const details = supersededDetails(error);
        if (details.offset !== null) clock.current = details.offset;
        setPermission(details.permission);
        if (details.currentJti) setLatestJti(details.currentJti);
        setNotice(`${code === 'permission_in_use' ? 'This link is in use by a download that is running.' : 'This file already has a newer link, maybe from another tab.'} No new link was used.${details.permission ? ' Use the link shown here.' : ''}`);
      } else {
        if (code === 'restart_unavailable') {
          setResumeAvailable(true);
          setRestartRejected(true);
        }
        setMessage(errorMessage(code));
        // The old link may not have been stopped; a download on it may still run.
        if (permission?.bound === true || file.state === 'in_progress') setMayRun(true);
      }
      void reload();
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
        setVerification(event.data.result === 'match' ? VERIFY_MATCH : event.data.result === 'mismatch' ? VERIFY_MISMATCH : 'Could not check this file.');
        next.terminate();
        if (worker.current === next) worker.current = null;
      }
    };
    next.onerror = () => { setVerification('Could not check this file.'); next.terminate(); };
    next.postMessage({ file: picked, expected: file.sha256 });
  }

  // A link the page closed is gone; the server may still send it with
  // reissue.allowed false for a moment, but a replacement works then. A link the
  // page cannot judge stays, with a quiet way to replace it. Rate limits arrive
  // as blocked_code and win here.
  const passed = closes !== null && now >= closes.at;
  const activePermission = passed && closes.hide ? null : permission;
  const canReissue = (file.reissue.allowed || (passed && closes.hide)) && !file.reissue.blocked_code;
  // A link the server reports as bound can still fail (a lost revoke), so it
  // also gets the quiet choice. It is never the main button and acts only on a click.
  // reissue.replaceable false (for example a withdrawn offer with a bound link
  // that still works) means a replacement would only lose that link: no choice.
  // Without the field (today's backend) a bound link gets no choice either.
  const bound = permission?.bound === true;
  const replaceable = file.reissue.replaceable;
  const offerNewLink = (replaceable === undefined ? passed && !closes.hide && !bound : replaceable && ((passed && !closes.hide) || bound)) && !file.reissue.blocked_code;
  const showsReplace = canReissue && !activePermission && file.state !== 'delivered';
  const mayStillRun = file.state === 'in_progress' || mayRun;
  const command = activePermission && `curl -C - -H ${shellQuote(`Authorization: Bearer ${activePermission.token}`)} -o ${shellQuote(file.display_name)} ${shellQuote(activePermission.download_url)}`;
  return <li className="border-t border-gray-200 py-4" data-testid="gateway-file">
    <p className="font-medium">{file.display_name}</p>
    <p className="text-sm text-gray-600">{file.state === 'delivered' ? 'Delivered' : file.state === 'in_progress' ? 'In progress' : 'Not started'} · {formatBytes(file.transmitted_bytes)} sent of {formatBytes(file.size_bytes)}</p>
    <TechnicalDetails className="mt-1" items={[{ label: 'SHA-256 of this file in the version you bought', value: file.sha256 }]} />
    {activePermission && file.state !== 'delivered' && <div className="mt-2 flex flex-wrap gap-2">
      <a href={activePermission.browser_url} referrerPolicy="no-referrer" className="rounded bg-indigo-700 px-3 py-2 text-sm text-white">Download file</a>
      {command && <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => { if (!navigator.clipboard) { setMessage('Could not copy command.'); return; } void navigator.clipboard.writeText(command).then(() => setMessage('Command copied.')).catch(() => setMessage('Could not copy command.')); }}>Copy resume command</button>}
    </div>}
    {offerNewLink && activePermission && file.state !== 'delivered' && <p className="mt-2 text-sm text-gray-600">
      {file.state === 'in_progress' || bound ? 'If a download with this link is still running, let it finish. ' : ''}If this link does not work, get a new one. {QUOTA_NOTE}{' '}
      <button type="button" disabled={busy || stale} className="text-indigo-700 underline disabled:opacity-50" onClick={() => reissue('resume')}>Get a new link</button>
    </p>}
    {file.reissue.blocked_code && <p className="mt-2 text-sm">{BLOCKED_MESSAGES[file.reissue.blocked_code]}</p>}
    {showsReplace && mayStillRun && <p className="mt-2 text-sm text-gray-600">{LET_FINISH}</p>}
    {resumeAvailable && canReissue && !activePermission && <button type="button" disabled={busy || stale} className="mt-2 mr-2 rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={() => reissue('resume')}>Resume download</button>}
    {canReissue && !activePermission && !restartRejected && <button type="button" disabled={busy || stale} className="mt-2 rounded border px-3 py-2 text-sm disabled:opacity-50" onClick={() => reissue('restart')}>Restart download</button>}
    {disputable && (file.reissue.blocked_code === 'coverage_exhausted' || resumeAvailable || file.reissue.blocked_code === 'gateway_revoked') && <button type="button" className="ml-2 text-sm text-indigo-700 underline" onClick={() => report(file.file_id)}>Report a problem</button>}
    <p className="mt-3 text-sm text-gray-600">{VERIFY_FILE_HINT}</p>
    <label className="mt-1 block text-sm">Verify file <input type="file" className="mt-1 block text-sm" onChange={(event) => { const picked = event.currentTarget.files?.[0]; event.currentTarget.value = ''; verify(picked); }} /></label>
    {verification && <p role="status" className="mt-1 text-sm">{verification}</p>}
    {notice && <p role="status" className="mt-1 text-sm">{notice}</p>}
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
  const refresh = useRef<Reload>(async () => null);
  // Stable, so a row's start-time timer is not reset on every render.
  const reload = useCallback(() => refresh.current(), []);
  const clock = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastDelivery: GatewayDelivery | null = null;
    async function load(current: number): Promise<boolean | null> {
      try {
        const { delivery: next, retryAfter, offset } = await getGatewayDelivery(orderId);
        if (!active || current !== generation) return null;
        // Keep a server time learned earlier when this answer has none.
        if (offset != null) clock.current = offset;
        lastDelivery = next;
        setDelivery(next);
        const seconds = retryAfter ?? (next.files.some((file) => file.state === 'in_progress') ? 5 : 60);
        timer = setTimeout(() => { timer = undefined; void load(current); }, seconds * 1000);
        return true;
      } catch (error) {
        if (!active || current !== generation) return null;
        const response = (error as { response?: { status?: number; headers?: { get?: (name: string) => unknown; [name: string]: unknown } } })?.response;
        const code = gatewayErrorCode(error);
        if (response?.status === 401 || response?.status === 403 || (response?.status === 404 && ['gateway_disabled', 'not_a_gateway_order', 'order_not_found'].includes(code ?? ''))) {
          lastDelivery = null;
          setDelivery(null);
          return false;
        }
        const headers = response?.headers;
        const retry = Number(headers?.get?.('retry-after') ?? headers?.['retry-after']);
        const seconds = Number.isFinite(retry) && retry > 0 ? retry : lastDelivery?.files.some((file) => file.state === 'in_progress') ? 5 : 60;
        timer = setTimeout(() => { timer = undefined; void load(current); }, seconds * 1000);
        return false;
      } finally {
        if (active && current === generation) setChecked(true);
      }
    }
    refresh.current = () => { generation++; if (timer) clearTimeout(timer); timer = undefined; return load(generation); };
    void refresh.current();
    return () => { active = false; generation++; if (timer) clearTimeout(timer); timer = undefined; refresh.current = async () => null; };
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
      void refresh.current();
    } catch (error) { setMessage(errorMessage(gatewayErrorCode(error))); }
    finally { setBusy(false); }
  }

  return <section className="rounded-lg border border-gray-200 p-6" aria-label="Gateway delivery">
    <h2 className="text-lg font-semibold">Gateway delivery</h2>
    <p className="mt-1 text-sm text-gray-600">{allDelivered ? 'All files delivered.' : 'Download each file below.'}</p>
    <ul>{delivery.files.map((file) => <FileRow key={file.file_id} file={file} orderId={orderId} reload={reload} report={(fileId) => { setSelected([fileId]); setFormOpen(true); }} disputable={delivery.hold.disputable} clock={clock} />)}</ul>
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
