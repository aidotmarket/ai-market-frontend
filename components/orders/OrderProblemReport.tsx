'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  PROBLEM_DESCRIPTION_MAX, PROBLEM_REPORT_FAILURE_TEXT, problemReportFailure, sendProblemReport,
  type ProblemCategory, type ProblemReport, type ProblemReportReceipt,
} from '@/api/orderProblemReport';

export const PROBLEM_CHOICES: ReadonlyArray<{ value: ProblemCategory; label: string }> = [
  { value: 'download', label: 'The download did not work' },
  { value: 'wrong_data', label: 'The data is wrong or not as described' },
  { value: 'payment', label: 'Something is wrong with the payment' },
  { value: 'other', label: 'Something else' },
];

type Send = (orderId: string, report: ProblemReport, requestId: string) => Promise<ProblemReportReceipt>;

// One question, one text box, one Send button. Further fields (a screenshot,
// for example) belong in ProblemReport and in the fieldset below.
export default function OrderProblemReport({ orderId, send = sendProblemReport }: { orderId: string; send?: Send }) {
  const [category, setCategory] = useState<ProblemCategory | ''>('');
  const [description, setDescription] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const [receipt, setReceipt] = useState<ProblemReportReceipt | null>(null);
  // The request ID belongs to one exact report: a retry of that report reuses
  // it, and a changed report gets a new one.
  const pending = useRef<{ report: string; requestId: string } | null>(null);
  const mounted = useRef(false);
  const sendingNow = useRef(false);
  const ids = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sendingNow.current) return;
    if (!category) { setProblem('Choose what went wrong.'); return; }
    if (!description.trim()) { setProblem('Write a few words about what happened.'); return; }
    const report: ProblemReport = { category, description };
    const key = JSON.stringify(report);
    if (pending.current?.report !== key) pending.current = { report: key, requestId: crypto.randomUUID() };
    const { requestId } = pending.current;
    sendingNow.current = true; setSending(true); setProblem('');
    try {
      const result = await send(orderId, report, requestId);
      pending.current = null;
      if (mounted.current) setReceipt(result);
    } catch (error) {
      const reason = problemReportFailure(error);
      // This request ID already belongs to another report on the server.
      if (reason === 'changed') pending.current = null;
      if (mounted.current) setProblem(PROBLEM_REPORT_FAILURE_TEXT[reason]);
    } finally {
      sendingNow.current = false;
      if (mounted.current) setSending(false);
    }
  };

  return <section aria-labelledby={ids + 'title'} className="rounded-lg border border-gray-200 p-6" data-order-problem-report>
    <h2 id={ids + 'title'} className="text-lg font-semibold text-gray-900">Report a problem</h2>
    {receipt ? <div role="status" className="mt-3 space-y-2 text-sm text-gray-900">
      <p>Thanks — we’ve got it. Your ticket number is <strong>{receipt.ticket_number}</strong>.</p>
      {!receipt.replies_in_account && <p>We can’t show replies in your account yet. Write to <a className="text-indigo-700 underline" href="mailto:support@ai.market">support@ai.market</a> and quote {receipt.ticket_number}.</p>}
    </div> : <form noValidate onSubmit={submit} className="mt-3 space-y-4">
      <fieldset disabled={sending} className="space-y-4">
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
      {/* role="status", not "alert": view recovery reads an alert in the order view as a failed render. */}
      {problem && <p role="status" className="text-sm font-medium text-red-800">{problem}</p>}
      <button type="submit" disabled={sending}
        className="min-h-11 rounded-lg bg-indigo-700 px-5 py-2 text-sm font-semibold text-white disabled:opacity-60">
        {sending ? 'Sending…' : 'Send'}
      </button>
    </form>}
  </section>;
}
