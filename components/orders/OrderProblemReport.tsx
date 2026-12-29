'use client';

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import {
  EARLIER_STILL_UNKNOWN, PROBLEM_CATEGORIES, PROBLEM_DESCRIPTION_MAX, PROBLEM_REPORT_FAILURE_TEXT, REJECTED_AFTER_UNKNOWN,
  REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT, REJECTED_WITH_SCREENSHOT, SCREENSHOT_PROBLEM_TEXT, SCREENSHOT_TYPES, SETTLES_UNKNOWN,
  SUPPORT_EMAIL, UNKNOWN_OUTCOME_WITH_SCREENSHOT,
  problemReportFailure, screenshotNotAddedLine, screenshotProblem, sendProblemReport, supportScreenshotsEnabled,
  type ProblemCategory, type ProblemReport, type ProblemReportReceipt, type ScreenshotResult,
} from '@/api/orderProblemReport';
import { problemDraftGeneration, problemDraftKey } from '@/lib/order-problem-draft';

export { problemDraftKey };

export const PROBLEM_CHOICES: ReadonlyArray<{ value: ProblemCategory; label: string }> = [
  { value: 'download', label: 'The download did not work' },
  { value: 'wrong_data', label: 'The data is wrong or not as described' },
  { value: 'payment', label: 'Something is wrong with the payment' },
  { value: 'other', label: 'Something else' },
];

// screenshot is passed only when one was chosen; without it the call is exactly as before.
type Receipt = ProblemReportReceipt & { screenshot?: ScreenshotResult };
type Send = (orderId: string, report: ProblemReport, requestId: string, onDispatch?: () => void, screenshot?: Blob) => Promise<Receipt>;
// The request ID belongs to one exact report. unknown: an attempt left
// without an answer, so the server may already hold this report. withShot:
// an attempt under this ID whose outcome is unknown carried a screenshot, so
// the server may hold that screenshot too. Present only when true, so the
// draft of #568 is unchanged with the setting off.
type Pending = { report: ProblemReport; requestId: string; unknown: boolean; withShot?: true };
// unlocked: the person chose to change a report whose outcome is unknown.
// screenshot: only that a file had been chosen, never the file itself, so the
// form can say it must be chosen again. While nothing may have been filed
// the request ID belongs to the text: the server keeps at most one screenshot
// per request ID. After an unknown outcome the file is part of the report too.
// shotChanged: the form was unlocked after an unanswered attempt that carried a
// screenshot. The file is never stored, so once the draft is read back the form
// cannot hold that file, and a retry from the unlocked form needs a new
// request ID. Present only when true, and only with unlocked.
type Draft = {
  category: ProblemCategory | ''; description: string; pending: Pending | null; unlocked?: boolean; screenshot?: true; shotChanged?: true;
};
const shotFlag = (on: boolean): { screenshot?: true } => on ? { screenshot: true } : {};
// The file of an unanswered attempt that this form no longer holds.
const GONE = 'gone';

// The draft survives a forced sign-in or a reload in this tab only, and only
// for the same account and order. Never localStorage. An explicit sign-out
// removes it (store/auth.ts logout); a lapsed session keeps it.
const isCategory = (value: unknown): value is ProblemCategory => PROBLEM_CATEGORIES.includes(value as ProblemCategory);
const sameReport = (a: ProblemReport, b: ProblemReport) => a.category === b.category && a.description === b.description;
function readDraft(key: string | null): Draft {
  const empty: Draft = { category: '', description: '', pending: null };
  if (!key) return empty;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) ?? 'null');
    if (!value || typeof value.description !== 'string' || value.description.length > PROBLEM_DESCRIPTION_MAX) return empty;
    const p = value.pending;
    const pending = p && isCategory(p.report?.category) && typeof p.report.description === 'string'
      && typeof p.requestId === 'string' && typeof p.unknown === 'boolean'
      ? { report: { category: p.report.category, description: p.report.description }, requestId: p.requestId, unknown: p.unknown,
        ...(p.unknown && p.withShot === true ? { withShot: true as const } : {}) } : null;
    const unlocked = !!pending?.unknown && value.unlocked === true;
    const screenshot = shotFlag(value.screenshot === true);
    // A locked form shows the unconfirmed report exactly as it was sent.
    if (pending?.unknown && !unlocked) return { ...pending.report, pending, ...screenshot };
    return { category: isCategory(value.category) ? value.category : '', description: value.description, pending, unlocked, ...screenshot,
      ...(unlocked && value.shotChanged === true ? { shotChanged: true as const } : {}) };
  } catch { return empty; }
}

// The form mounted last for a draft key owns it. A send from an earlier form
// on the same key (left and opened again) must not overwrite or delete the
// newer draft and its request ID when its answer comes late. Kept in memory:
// a reload ends every earlier send anyway.
const draftOwners = new Map<string, object>();
// generation: the sign-out generation the form was mounted in. After a later
// sign-out this form writes nothing back.
function writeDraft(key: string | null, generation: number, owner: object, draft: Draft | null) {
  if (!key || generation !== problemDraftGeneration() || draftOwners.get(key) !== owner) return;
  try {
    if (!draft || (!draft.category && !draft.description && !draft.pending)) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(draft));
  } catch { /* storage unavailable: the form still works without a draft */ }
}

// Shows the support address as a mail link wherever a sentence names it.
function withSupportLink(text: string): ReactNode {
  return text.split(SUPPORT_EMAIL).flatMap((part, index) => index === 0 ? [part]
    : [<a key={index} className="text-indigo-700 underline" href={'mailto:' + SUPPORT_EMAIL}>{SUPPORT_EMAIL}</a>, part]);
}

// One question, one text box, one Send button, and an optional screenshot
// while NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED is on. The screenshot is not
// part of ProblemReport: the file is kept in memory only (never in the draft,
// storage or logs). It changes the request ID only after an unknown outcome.
//
// After a send whose outcome is unknown the fields stay locked on what was
// sent. "Send again" repeats that exact report, with its file, under its
// request ID, so it is filed at most once. "Change my report" unlocks the
// fields and says the first report may already have arrived; a changed report
// then gets a new request ID. A chosen, swapped or removed screenshot is a
// change too: under the old ID the server would keep the first picture and
// drop the new one. After a reload the file is gone. "Send again" on the
// locked form still repeats the report under its request ID, without the file.
// Once the form is unlocked, the old request ID is kept only when the text and
// the file are certainly those of the unanswered attempt: a file chosen after
// the reload, or none in place of the lost one, is a change.
export const MAY_HAVE_ARRIVED = 'Your first report may already have arrived, so if you send a changed one we may get both.';
export const SCREENSHOT_MAY_HAVE_ARRIVED = 'A screenshot sent with your first report may already be with us, and it cannot be replaced here.';
export const SCREENSHOT_CHANGE = 'Choosing a screenshot now, or removing one, also counts as a change.';
// In place of SCREENSHOT_CHANGE when the form no longer holds the first attempt's screenshot.
export const SCREENSHOT_GONE_CHANGE = 'Your screenshot was not kept, so sending now counts as a change, with or without a new screenshot.';
// In place of SCREENSHOT_GONE_CHANGE with the setting off: the note about the
// new request ID depends on the draft only, but there is no file field to point to.
export const SCREENSHOT_GONE_CHANGE_OFF = 'The screenshot from your first report was not kept, so sending now counts as a change. We may get both reports.';
// Only while nothing may have been filed; after an unknown outcome the server may have the picture.
export const SCREENSHOT_NOT_KEPT = 'Your screenshot was not kept, so choose it again if you want to add it.';

// What the person can do when the screenshot did not get through. No promise
// that a picture can be sent another way: customer messages refuse files.
// A closed ticket still takes the customer's reply (backend customer_reply
// does not check the status; a support-loop ticket reopens).
function screenshotLines(result: ScreenshotResult | undefined, replies: boolean): string[] {
  if (!result) return [];
  if (result.status === 'attached') return ['Your screenshot was added.'];
  const next = !replies ? 'If the picture matters, describe what it shows when you write to us.'
    : result.status === 'not_attached' && result.reason === 'request_closed'
      ? 'If the picture matters, you can still reply to your ticket and describe what it shows.'
      : 'If the picture matters, reply to your ticket and describe what it shows.';
  if (result.status === 'unconfirmed') return ['We could not confirm whether your screenshot was added.', next];
  return [screenshotNotAddedLine(result.reason), next];
}

export default function OrderProblemReport({ orderId, userId, send = sendProblemReport }: { orderId: string; userId?: string; send?: Send }) {
  const draftKey = userId ? problemDraftKey(userId, orderId) : null;
  const [initial] = useState(() => readDraft(draftKey));
  const [generation] = useState(problemDraftGeneration);
  const [owner] = useState(() => ({}));
  const [category, setCategory] = useState<ProblemCategory | ''>(initial.category);
  const [description, setDescription] = useState(initial.description);
  const [sending, setSending] = useState(false);
  // locked: the outcome of pending is unknown and the person has not chosen to change it.
  const [locked, setLocked] = useState(!!initial.pending?.unknown && !initial.unlocked);
  const [unlocked, setUnlocked] = useState(!!initial.unlocked);
  const [problem, setProblem] = useState(locked ? PROBLEM_REPORT_FAILURE_TEXT.unknown_outcome : '');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // The chosen screenshot lives only in memory, with its local preview URL.
  const [screenshotsOn] = useState(supportScreenshotsEnabled);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  const [shotProblem, setShotProblem] = useState('');
  const [shotLost, setShotLost] = useState(() => screenshotsOn && !!initial.screenshot);
  const shotUrl = useRef<string | null>(null);
  const shotCheck = useRef(0);
  // The chosen file for code that runs after an await; the check still running, if any.
  const shotNow = useRef<File | null>(null);
  const checking = useRef<Promise<boolean> | null>(null);
  // The file each attempt carried, in memory only. GONE: an unanswered attempt
  // carried a file that this form does not hold (it came from a draft).
  const restoredGone = !!initial.pending?.unknown && (!!initial.pending.withShot || !!initial.shotChanged);
  const [attemptFiles] = useState(() => {
    const files = new WeakMap<Pending, File | null | typeof GONE>();
    if (initial.pending?.unknown) files.set(initial.pending, restoredGone ? GONE : null);
    return files;
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const pending = useRef<Pending | null>(initial.pending);
  // Whether the unconfirmed attempt carried a screenshot, for the note under "Change my report".
  const [unknownShot, setUnknownShot] = useState(!!initial.pending?.withShot);
  // Whether that screenshot is no longer in this form.
  const [shotGone, setShotGone] = useState(restoredGone);
  const mounted = useRef(false);
  const sendingNow = useRef(false);
  const receiptRef = useRef<HTMLDivElement>(null);
  const ids = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Release the preview URL when the form goes away.
  useEffect(() => () => { if (shotUrl.current) URL.revokeObjectURL(shotUrl.current); shotUrl.current = null; }, []);
  // Declared before the draft write below so this form owns the key first.
  useEffect(() => { if (draftKey) draftOwners.set(draftKey, owner); }, [draftKey, owner]);
  useEffect(() => {
    if (receipt) return;
    // Unlocked after an unanswered attempt with a screenshot: read back, the form will not hold that file.
    const shotChanged = unlocked && !!pending.current?.unknown && !!pending.current.withShot;
    writeDraft(draftKey, generation, owner, {
      category, description, pending: pending.current, unlocked, ...shotFlag(!!shot || shotLost), ...(shotChanged ? { shotChanged: true } : {}),
    });
  }, [draftKey, generation, owner, category, description, unlocked, receipt, shot, shotLost]);
  useEffect(() => { if (receipt) receiptRef.current?.focus(); }, [receipt]);

  const changeReport = () => {
    setLocked(false); setUnlocked(true); setProblem('');
  };

  // Replaces the chosen screenshot and releases the old preview URL.
  const replaceShot = (file: File | null) => {
    if (shotUrl.current) URL.revokeObjectURL(shotUrl.current);
    shotUrl.current = file ? URL.createObjectURL(file) : null;
    shotNow.current = file && shotUrl.current ? file : null;
    setShot(file && shotUrl.current ? { file, url: shotUrl.current } : null);
  };
  // Resolves true when the file was accepted. Send waits for it.
  const checkShot = async (input: HTMLInputElement, file: File, check: number) => {
    const issue = await screenshotProblem(file);
    if (check !== shotCheck.current || !mounted.current) return true;
    if (issue) { input.value = ''; replaceShot(null); setShotProblem(SCREENSHOT_PROBLEM_TEXT[issue]); return false; }
    replaceShot(file); setShotProblem(''); setShotLost(false);
    return true;
  };
  const chooseShot = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return; // the picker was closed without a choice
    const check = ++shotCheck.current;
    setProblem('');
    const run = checkShot(input, file, check);
    checking.current = run;
    try { await run; } finally { if (checking.current === run) checking.current = null; }
  };
  const removeShot = () => {
    shotCheck.current += 1;
    checking.current = null;
    if (fileInput.current) fileInput.current.value = '';
    replaceShot(null); setShotProblem('');
    fileInput.current?.focus();
  };

  // After an unknown outcome a different file, or none in place of one, is a
  // changed report; so is any file when the attempt's file is GONE. Only for
  // the unlocked form: the locked form repeats the attempt as it is.
  const fileChanged = (attempt: Pending, file: File | null) => {
    if (!attempt.unknown) return false;
    const sent = attemptFiles.get(attempt);
    return sent === undefined ? !!file : sent !== file;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sendingNow.current) return;
    // Locked: repeat exactly what was sent, whatever the fields hold.
    const report: ProblemReport | null = locked && pending.current ? pending.current.report
      : category && description.trim() ? { category, description } : null;
    if (!report) { setProblem(category ? 'Write a few words about what happened.' : 'Choose what went wrong.'); return; }
    sendingNow.current = true; setSending(true); setProblem('');
    let attempt: Pending | null = null;
    let wasUnknown = false;
    // A 422 settles an unknown attempt as in #568 when no screenshot can be
    // involved: the setting is off and no attempt under this ID carried one.
    let rejectedSettles = false;
    let file: File | null = null;
    let dispatched = false;
    try {
      // A file still being checked: wait, and send nothing if it is refused.
      if (checking.current && !(await checking.current)) return;
      if (!mounted.current) return;
      file = screenshotsOn ? shotNow.current : null;
      // The same report keeps its request ID; any change gets a new one.
      if (!pending.current || !sameReport(pending.current.report, report) || (!locked && fileChanged(pending.current, file))) {
        pending.current = { report, requestId: crypto.randomUUID(), unknown: false };
      }
      const current: Pending = pending.current;
      attempt = current;
      wasUnknown = current.unknown;
      // withShot stays true while an earlier attempt with a file is still unknown.
      if (file || (current.unknown && current.withShot)) current.withShot = true;
      else delete current.withShot;
      rejectedSettles = !screenshotsOn && !current.withShot;
      // Sent without a file under an ID whose earlier attempt carried one (after
      // a reload the file is gone): the server may or may not hold that picture.
      const earlierShot = !file && !!current.withShot;
      // A file this form no longer holds stays GONE while that attempt is unknown.
      if (!(current.unknown && attemptFiles.get(current) === GONE)) attemptFiles.set(current, file);
      const onDispatch = () => {
        dispatched = true;
        // Stored as unknown before the request leaves: a reload during the
        // send repeats this request ID instead of filing the report again.
        writeDraft(draftKey, generation, owner, { ...current.report, pending: { ...current, unknown: true }, ...shotFlag(!!file || shotLost) });
      };
      const answer = file ? await send(orderId, current.report, current.requestId, onDispatch, file)
        : await send(orderId, current.report, current.requestId, onDispatch);
      // A receipt that says nothing about that picture leaves it unconfirmed.
      const result: Receipt = earlierShot && !answer.screenshot ? { ...answer, screenshot: { status: 'unconfirmed' } } : answer;
      if (pending.current === current) pending.current = null;
      writeDraft(draftKey, generation, owner, null);
      if (mounted.current) { setReceipt(result); replaceShot(null); setShotLost(false); }
    } catch (error) {
      if (!attempt) throw error;
      const reason = problemReportFailure(error, dispatched);
      // A 422 after an unknown attempt: this one was refused, the first may have
      // arrived. Not when no screenshot can be involved: then it settles as in #568.
      const rejectedAfterUnknown = reason === 'rejected' && wasUnknown && !rejectedSettles;
      if (reason === 'changed') pending.current = null;
      else if (reason === 'unknown_outcome') attempt.unknown = true;
      else if (SETTLES_UNKNOWN.has(reason) || (reason === 'rejected' && !rejectedAfterUnknown)) attempt.unknown = false;
      if (!attempt.unknown) delete attempt.withShot;
      const stillUnknown = wasUnknown && attempt.unknown && reason !== 'unknown_outcome' && !rejectedAfterUnknown;
      const lock = !!pending.current?.unknown;
      // The text and the chosen file stay; nothing was filed or the outcome is unknown.
      writeDraft(draftKey, generation, owner, { ...attempt.report, pending: pending.current, ...shotFlag(!!file || shotLost) });
      if (mounted.current) {
        setLocked(lock); setUnlocked(false); setUnknownShot(!!pending.current?.withShot);
        setShotGone(!!pending.current?.unknown && attemptFiles.get(pending.current) === GONE);
        const text = rejectedAfterUnknown ? (file ? REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT : REJECTED_AFTER_UNKNOWN)
          : reason === 'rejected' && file ? REJECTED_WITH_SCREENSHOT
          : reason === 'unknown_outcome' && file ? UNKNOWN_OUTCOME_WITH_SCREENSHOT
          // 413 without a file can only come from a proxy: the sentence of #568.
          : reason === 'too_large' && !file ? PROBLEM_REPORT_FAILURE_TEXT.unexpected
          : PROBLEM_REPORT_FAILURE_TEXT[reason];
        setProblem(text + (stillUnknown ? ' ' + EARLIER_STILL_UNKNOWN : ''));
      }
    } finally {
      sendingNow.current = false;
      if (mounted.current) setSending(false);
    }
  };

  // Not beside a locked field, and not after an unknown outcome: the server may have the picture.
  const showNotKept = shotLost && !locked && !unlocked;

  return <section aria-labelledby={ids + 'title'} className="rounded-lg border border-gray-200 p-6" data-order-problem-report>
    <h2 id={ids + 'title'} className="text-lg font-semibold text-gray-900">Report a problem</h2>
    {!receipt && <form noValidate onSubmit={submit} className="mt-3 space-y-4">
      <fieldset disabled={sending || locked} className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-gray-900">What went wrong?</legend>
          {PROBLEM_CHOICES.map(choice => <label key={choice.value} className="flex min-h-11 items-center gap-3 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50">
            <input type="radio" name={ids + 'category'} value={choice.value} checked={category === choice.value}
              onChange={() => { setCategory(choice.value); setProblem(''); }} className="h-4 w-4 accent-indigo-700" />
            {choice.label}
          </label>)}
        </fieldset>
        <label className="block text-sm font-medium text-gray-900">Tell us what happened
          <textarea value={description} maxLength={PROBLEM_DESCRIPTION_MAX} rows={4}
            onChange={event => { setDescription(event.target.value); setProblem(''); }}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm font-normal text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600" />
        </label>
        {screenshotsOn && <div className="space-y-2" data-problem-screenshot>
          <label htmlFor={ids + 'shot'} className="block text-sm font-medium text-gray-900">Add a screenshot (optional)</label>
          <input ref={fileInput} id={ids + 'shot'} type="file" accept={SCREENSHOT_TYPES.join(',')} onChange={chooseShot}
            aria-invalid={shotProblem ? true : undefined}
            aria-describedby={[ids + 'shot-limits', ids + 'shot-privacy', ids + 'shot-problem', showNotKept ? ids + 'shot-lost' : ''].filter(Boolean).join(' ')}
            className="block w-full text-sm text-gray-900 file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-gray-300 file:bg-white file:px-4 file:py-2 file:text-sm file:font-semibold file:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600" />
          <p id={ids + 'shot-limits'} className="text-sm text-gray-700">One PNG, JPEG or WebP image, up to 5 MB.</p>
          <p id={ids + 'shot-privacy'} className="text-sm text-gray-700">Please hide card numbers and passwords.{' '}
            <a href="/legal/privacy#support-screenshots" target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">
              Privacy Notice{' '}<span className="sr-only">(opens in a new tab)</span>
            </a>
          </p>
          {showNotKept && <p id={ids + 'shot-lost'} className="text-sm text-gray-900">{SCREENSHOT_NOT_KEPT}</p>}
          {/* Always mounted so a refused file is announced. */}
          <p id={ids + 'shot-problem'} aria-live="polite" className="text-sm font-medium text-red-800">{shotProblem}</p>
          {shot && <div className="flex flex-wrap items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- a local blob URL, never sent anywhere */}
            <img src={shot.url} alt="Preview of your screenshot" className="max-h-32 max-w-48 rounded border border-gray-200 object-contain" />
            <button type="button" onClick={removeShot}
              className="min-h-11 rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-900 disabled:opacity-60">
              Remove screenshot
            </button>
          </div>}
        </div>}
      </fieldset>
      {/* Whenever the next send would get a new request ID for the unchanged text
          (shotGone: the attempt's file is not in this form), the note says so,
          with the setting on or off. With the setting off and no screenshot in
          the draft it is the note of #568. */}
      {unlocked && <p className="text-sm text-gray-900">
        {[MAY_HAVE_ARRIVED, screenshotsOn && unknownShot && SCREENSHOT_MAY_HAVE_ARRIVED,
          shotGone ? (screenshotsOn ? SCREENSHOT_GONE_CHANGE : SCREENSHOT_GONE_CHANGE_OFF) : screenshotsOn && SCREENSHOT_CHANGE,
        ].filter(Boolean).join(' ')}
      </p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={sending}
          className="min-h-11 rounded-lg bg-indigo-700 px-5 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {sending ? 'Sending…' : locked ? 'Send again' : 'Send'}
        </button>
        {locked && <button type="button" disabled={sending} onClick={changeReport}
          className="min-h-11 rounded-lg border border-gray-300 px-5 py-2 text-sm font-semibold text-gray-900 disabled:opacity-60">
          Change my report
        </button>}
      </div>
    </form>}
    {/* Always mounted so screen readers announce what is placed in it.
        role="status", not "alert": view recovery reads an alert in the order view as a failed render. */}
    <div role="status" className={receipt || problem ? 'mt-3' : undefined}>
      {receipt ? <div ref={receiptRef} tabIndex={-1} className="space-y-2 text-sm text-gray-900 focus:outline-none">
        <p>Thanks — we’ve got it. Your ticket number is <strong>{receipt.ticket_number}</strong>.</p>
        {!receipt.replies_in_account && <p>We can’t show replies in your account yet. Write to {withSupportLink(SUPPORT_EMAIL)} and quote {receipt.ticket_number}.</p>}
        {screenshotLines(receipt.screenshot, receipt.replies_in_account).map(line => <p key={line}>{line}</p>)}
      </div> : problem && <p className="text-sm font-medium text-red-800">{withSupportLink(problem)}</p>}
    </div>
  </section>;
}
