'use client';

import Link from 'next/link';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getSellerPlaybook, type SellerPlaybook } from '@/api/sellerPlaybook';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

const buttonStyle = 'min-h-11 rounded-lg border border-indigo-200 px-4 py-2 text-sm font-medium text-indigo-700 enabled:hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700 disabled:opacity-50';

export default function InstructYourAiPanel({ isOwner }: { isOwner: () => boolean }) {
  return (
    <section aria-labelledby="instruct-ai" className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="instruct-ai" className="text-lg font-semibold text-gray-900">Instruct Your AI</h2>
        <Link href="/docs/seller-ai" className="inline-flex min-h-11 items-center text-sm text-indigo-700 underline">
          Seller guide
        </Link>
      </div>
      <PlaybookControls isOwner={isOwner} />
    </section>
  );
}

// The public guide can stay open across sign-in, sign-out and account changes.
export function SellerGuideControls() {
  const identity = useAuthStore(authSessionIdentity);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  return (
    <PlaybookControls
      key={JSON.stringify([identity, owner])}
      isOwner={() => owner === authSessionOwner() && identity === authSessionIdentity(useAuthStore.getState())}
      guide
    />
  );
}

function PlaybookControls({ isOwner, guide = false }: { isOwner: () => boolean; guide?: boolean }) {
  const [playbook, setPlaybook] = useState<SellerPlaybook | null>(null);
  const [feedback, setFeedback] = useState('');
  const [attempt, setAttempt] = useState(0);
  const request = useRef<AbortController | null>(null);
  const copyNumber = useRef(0);

  useLayoutEffect(() => {
    if (!isOwner()) return;
    const controller = new AbortController();
    request.current = controller;
    getSellerPlaybook(undefined, controller.signal).then((result) => {
      if (!controller.signal.aborted && isOwner()) setPlaybook(result);
    });
    return () => controller.abort();
  }, [isOwner, attempt]);

  const copy = async (label: string, value: string) => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || !isOwner()) return;
    const number = ++copyNumber.current;
    setFeedback('');
    let message = `Copied ${label}.`;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      message = `Couldn’t copy ${label}. Allow clipboard access in your browser and try again.`;
    }
    if (!signal.aborted && isOwner() && number === copyNumber.current) setFeedback(message);
  };

  if (!playbook) return <p aria-live="polite" className="text-sm text-gray-600">Loading seller instructions…</p>;

  const prompts = [
    ['Daily triage', playbook.prompts.dailyTriage],
    ['Deal prep', playbook.prompts.dealPrep],
    ['Validation monitoring', playbook.prompts.validationMonitoring],
  ];
  const copyButton = (label: string, value: string | null) => (
    <button type="button" className={buttonStyle} disabled={!value} onClick={() => value && copy(label, value)}>
      Copy {label}
    </button>
  );

  return (
    <div className="min-w-0 space-y-4 text-sm text-gray-700">
      {!playbook.available && <p>We couldn’t load the latest instructions. You can still use these general prompts.</p>}
      {!playbook.floorsAvailable && <p>We couldn’t confirm the minimum prices. Wait to set prices until you can check them on ai.market.</p>}
      {(!playbook.available || !playbook.floorsAvailable || !playbook.pythonRecipe) && (
        <button type="button" className={buttonStyle} onClick={() => {
          if (!isOwner()) return;
          setPlaybook(null);
          setFeedback('');
          setAttempt(attempt + 1);
        }}>Try again</button>
      )}
      <div className={guide ? 'space-y-5' : 'flex flex-wrap gap-2'}>
        {prompts.map(([label, value]) => (
          <div key={label}>
            {guide && <p className="mb-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>}
            {copyButton(label, value)}
          </div>
        ))}
        {!guide && copyButton('SKILL.md', playbook.skillMarkdown)}
        {!guide && copyButton('Python recipe', playbook.pythonRecipe)}
      </div>
      {guide && (
        <>
          <h2 className="text-xl font-semibold text-gray-900">Technical details for your IT team</h2>
          <p>Save SKILL.md with your assistant’s instructions to give it guidance for selling on ai.market.</p>
          {copyButton('SKILL.md', playbook.skillMarkdown)}
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-4 text-gray-900 [overflow-wrap:anywhere]">{playbook.skillMarkdown}</pre>
          <h3 className="text-lg font-semibold text-gray-900">Slack updates</h3>
          <p>Use this Python recipe to check for changes and send a summary to your chosen Slack channel. It includes only details such as the type of task, its status and deadline. It leaves out messages, buyer details, sign-in details and approval links.</p>
          {copyButton('Python recipe', playbook.pythonRecipe)}
          {playbook.pythonRecipe && (
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-4 text-gray-900 [overflow-wrap:anywhere]">{playbook.pythonRecipe}</pre>
          )}
        </>
      )}
      {!playbook.pythonRecipe && <p>We couldn’t load the Python recipe for Slack. Try again later.</p>}
      <p aria-live="polite">{feedback}</p>
    </div>
  );
}
