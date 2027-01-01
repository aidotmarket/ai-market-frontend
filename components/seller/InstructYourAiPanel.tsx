'use client';

import Link from 'next/link';
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getSellerPlaybook, type SellerPlaybook } from '@/api/sellerPlaybook';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

const buttonStyle = 'min-h-11 rounded-lg border border-indigo-200 px-4 py-2 text-sm font-medium text-indigo-700 enabled:hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700 disabled:opacity-50';

export default function InstructYourAiPanel({ isOwner }: { isOwner: () => boolean }) {
  return <PlaybookControls isOwner={isOwner} />;
}

type GuideContent = { review: ReactNode; children: ReactNode };

function SignInNotice() {
  return <p><Link href="/login?redirect=%2Fdocs%2Fseller-ai">Sign in as a seller</Link> to copy instructions for your account.</p>;
}

// The public guide can stay open across sign-in, sign-out and account changes.
export function SellerGuideControls(guide: GuideContent) {
  const sessionReady = useAuthStore(state => state.hydrated && !state.isLoading);
  const isAuthenticated = useAuthStore(state => state.isAuthenticated);
  const identity = useAuthStore(authSessionIdentity);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const isOwner = useCallback(
    () => owner === authSessionOwner() && identity === authSessionIdentity(useAuthStore.getState()),
    [identity, owner],
  );
  if (!sessionReady) return null;
  if (!isAuthenticated) return <>{guide.review}<SignInNotice /></>;

  return (
    <PlaybookControls
      key={JSON.stringify([identity, owner])}
      isOwner={isOwner}
      guide={guide}
    />
  );
}

function PlaybookControls({ isOwner, guide }: { isOwner: () => boolean; guide?: GuideContent }) {
  const [playbook, setPlaybook] = useState<SellerPlaybook | null>(null);
  const [feedback, setFeedback] = useState('');
  const [reloading, setReloading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const request = useRef<AbortController | null>(null);
  const copyNumber = useRef(0);

  useLayoutEffect(() => {
    if (!isOwner()) return;
    const controller = new AbortController();
    request.current = controller;
    getSellerPlaybook(undefined, controller.signal, isOwner).then((result) => {
      if (controller.signal.aborted || !isOwner()) return;
      setPlaybook(result);
      setReloading(false);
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

  const copyButton = (label: string, value: string) => (
    <button type="button" className={buttonStyle} onClick={() => copy(label, value)}>
      Copy {label}
    </button>
  );

  if (!playbook || playbook.status === 'not_offered') return null;
  if (playbook.status === 'signed_out' || playbook.status === 'seller_only') {
    if (!guide) return null;
    return (
      <>
        {guide.review}
        {playbook.status === 'signed_out' ? <SignInNotice /> : (
          <p>These instructions are for active <Link href="/dashboard">seller accounts</Link>.</p>
        )}
      </>
    );
  }

  const controls = playbook.status === 'error' ? (
    <div className="space-y-4 text-sm text-gray-700">
      <p>We couldn’t load the seller assistant instructions right now.</p>
      <button type="button" className={buttonStyle} disabled={reloading} onClick={() => {
        if (!isOwner()) return;
        setReloading(true);
        setAttempt(attempt + 1);
      }}>Try again</button>
    </div>
  ) : (
    <>
      {guide?.review}
      {guide?.children}
      <div className="min-w-0 space-y-4 text-sm text-gray-700">
        {!playbook.floorsAvailable && (
          <p>Minimum prices for new validation passes aren’t confirmed yet, so leave prices out of assistant drafts and check ai.market before quoting.</p>
        )}
        <div className={guide ? 'space-y-5' : 'flex flex-wrap gap-2'}>
          {[
            ['prompt to answer buyer questions', playbook.prompts.dailyTriage],
            ['prompt to prepare a deal', playbook.prompts.dealPrep],
            ['prompt to check test results', playbook.prompts.validationMonitoring],
          ].map(([label, value]) => (
            <div key={label}>
              {guide && <p className="mb-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>}
              {copyButton(label, value)}
            </div>
          ))}
        </div>
        <h2 className={guide ? 'text-xl font-semibold text-gray-900' : 'text-base font-semibold text-gray-900'}>
          Technical details for your IT team
        </h2>
        <p>Save SKILL.md with your assistant’s instructions to give it guidance for selling on ai.market.</p>
        <div className="flex flex-wrap gap-2">
          {copyButton('SKILL.md', playbook.skillMarkdown)}
          {!guide && playbook.pythonRecipe && copyButton('Python recipe', playbook.pythonRecipe)}
        </div>
        {guide && (
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-4 text-gray-900 [overflow-wrap:anywhere]">{playbook.skillMarkdown}</pre>
        )}
        {guide && playbook.pythonRecipe && (
          <>
            <h3 className="text-lg font-semibold text-gray-900">Slack updates</h3>
            <p>Use this Python recipe to check for changes and send a summary to your chosen Slack channel. It includes only details such as the type of task, its status and deadline. It leaves out messages, buyer details, sign-in details and approval links.</p>
            {copyButton('Python recipe', playbook.pythonRecipe)}
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-4 text-gray-900 [overflow-wrap:anywhere]">{playbook.pythonRecipe}</pre>
          </>
        )}
        <p aria-live="polite">{feedback}</p>
      </div>
    </>
  );

  if (guide) return controls;
  return (
    <section aria-labelledby="instruct-ai" className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="instruct-ai" className="text-lg font-semibold text-gray-900">Instruct Your AI</h2>
        <Link href="/docs/seller-ai" className="inline-flex min-h-11 items-center text-sm text-indigo-700 underline">
          Seller guide
        </Link>
      </div>
      {controls}
    </section>
  );
}
