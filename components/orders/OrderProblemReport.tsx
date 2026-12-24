'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  EARLIER_STILL_UNKNOWN, PROBLEM_CATEGORIES, PROBLEM_DESCRIPTION_MAX, PROBLEM_REPORT_FAILURE_TEXT, SETTLES_UNKNOWN, SUPPORT_EMAIL,
  problemReportFailure, sendProblemReport, type ProblemCategory, type ProblemReport, type ProblemReportReceipt,
} from '@/api/orderProblemReport';
import { problemDraftGeneration, problemDraftKey } from '@/lib/order-problem-draft';

export { problemDraftKey };

export const PROBLEM_CHOICES: ReadonlyArray<{ value: ProblemCategory; label: string }> = [
  { value: 'download', label: 'The download did not work' },
  { value: 'wrong_data', label: 'The data is wrong or not as described' },
  { value: 'payment', label: 'Something is wrong with the payment' },
  { value: 'other', label: 'Something else' },
];

type Send = (orderId: string, report: ProblemReport, requestId: string, onDispatch?: () => void) => Promise<ProblemReportReceipt>;
// The request ID belongs to one exact report. unknown: an attempt left
// without an answer, so the server may already hold this report.
type Pending = { report: ProblemReport; requestId: string; unknown: boolean };
// unlocked: the person chose to change a report whose outcome is unknown.
type Draft = { category: ProblemCategory | ''; description: string; pending: Pending | null; unlocked?: boolean };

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
      ? { report: { category: p.report.category, description: p.report.description }, requestId: p.requestId, unknown: p.unknown } : null;
    const unlocked = !!pending?.unknown && value.unlocked === true;
    // A locked form shows the unconfirmed report exactly as it was sent.
    if (pending?.unknown && !unlocked) return { ...pending.report, pending };
    return { category: isCategory(value.category) ? value.category : '', description: value.description, pending, unlocked };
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

// One question, one text box, one Send button. Further fields (a screenshot,
// for example) belong in ProblemReport and in the fieldset below.
//
// After a send whose outcome is unknown the fields stay locked on what was
// sent. "Send again" repeats that exact report with its request ID, so it is
// filed at most once. "Change my report" unlocks the fields and says the first
// report may already have arrived; a changed report then gets a new request ID.
export const MAY_HAVE_ARRIVED = 'Your first report may already have arrived, so if you send a changed one we may get both.';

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
  const [receipt, setReceipt] = useState<ProblemReportReceipt | null>(null);
  const pending = useRef<Pending | null>(initial.pending);
  const mounted = useRef(false);
  const sendingNow = useRef(false);
  const receiptRef = useRef<HTMLDivElement>(null);
  const ids = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Declared before the draft write below so this form owns the key first.
  useEffect(() => { if (draftKey) draftOwners.set(draftKey, owner); }, [draftKey, owner]);
  useEffect(() => {
    if (!receipt) writeDraft(draftKey, generation, owner, { category, description, pending: pending.current, unlocked });
  }, [draftKey, generation, owner, category, description, unlocked, receipt]);
  useEffect(() => { if (receipt) receiptRef.current?.focus(); }, [receipt]);

  const changeReport = () => {
    setLocked(false); setUnlocked(true); setProblem('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sendingNow.current) return;
    // Locked: repeat exactly what was sent, whatever the fields hold.
    const report: ProblemReport | null = locked && pending.current ? pending.current.report
      : category && description.trim() ? { category, description } : null;
    if (!report) { setProblem(category ? 'Write a few words about what happened.' : 'Choose what went wrong.'); return; }
    // The same report keeps its request ID; any change gets a new one.
    if (!pending.current || !sameReport(pending.current.report, report)) {
      pending.current = { report, requestId: crypto.randomUUID(), unknown: false };
    }
    const attempt = pending.current;
    const wasUnknown = attempt.unknown;
    let dispatched = false;
    sendingNow.current = true; setSending(true); setProblem('');
    try {
      const result = await send(orderId, attempt.report, attempt.requestId, () => {
        dispatched = true;
        // Stored as unknown before the request leaves: a reload during the
        // send repeats this request ID instead of filing the report again.
        writeDraft(draftKey, generation, owner, { ...attempt.report, pending: { ...attempt, unknown: true } });
      });
      if (pending.current === attempt) pending.current = null;
      writeDraft(draftKey, generation, owner, null);
      if (mounted.current) setReceipt(result);
    } catch (error) {
      const reason = problemReportFailure(error, dispatched);
      if (reason === 'changed') pending.current = null;
      else if (reason === 'unknown_outcome') attempt.unknown = true;
      else if (SETTLES_UNKNOWN.has(reason)) attempt.unknown = false;
      const stillUnknown = wasUnknown && attempt.unknown && reason !== 'unknown_outcome';
      const lock = !!pending.current?.unknown;
      writeDraft(draftKey, generation, owner, { ...attempt.report, pending: pending.current });
      if (mounted.current) {
        setLocked(lock); setUnlocked(false);
        setProblem(PROBLEM_REPORT_FAILURE_TEXT[reason] + (stillUnknown ? ' ' + EARLIER_STILL_UNKNOWN : ''));
      }
    } finally {
      sendingNow.current = false;
      if (mounted.current) setSending(false);
    }
  };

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
      </fieldset>
      {unlocked && <p className="text-sm text-gray-900">{MAY_HAVE_ARRIVED}</p>}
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
      </div> : problem && <p className="text-sm font-medium text-red-800">{withSupportLink(problem)}</p>}
    </div>
  </section>;
}
