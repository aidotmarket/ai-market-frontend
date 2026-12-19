'use client';

import { isAxiosError, isCancel } from 'axios';
import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { getCareEmailPreferences, updateCareEmailPreference, type CareEmailPreference } from '@/api/notifications';
import { sessionMutationError } from '@/api/session-mutation';
import { useSectionRecoveryRead } from '@/hooks/useSectionRecoveryRead';
import { customerActionError, customerLoadError } from '@/lib/customerMessages';

const choices = {
  onboarding_activation: {
    label: 'Onboarding and activation emails',
    description: 'Tips and reminders to help you get started on ai.market.',
  },
  ongoing_digests: {
    label: 'Ongoing digest emails',
    description: 'Email summaries about marketplace activity relevant to you.',
  },
} satisfies Record<CareEmailPreference, { label: string; description: string }>;
const keys = Object.keys(choices) as CareEmailPreference[];
const unavailable = 'Email preferences are temporarily unavailable.';
const accountUnconfirmed = 'We couldn’t confirm your account. Check your sign-in and try again.';

type Preferences = Awaited<ReturnType<typeof getCareEmailPreferences>>;
type Change = { preference: CareEmailPreference; enabled: boolean };
type View =
  | { phase: 'loading' }
  | { phase: 'loadError'; message: string }
  | { phase: 'ready'; confirmed: Preferences; message?: string }
  | { phase: 'saving'; confirmed: Preferences; message: string }
  | { phase: 'saveError'; confirmed: Preferences; change: Change; message: string };

const temporarilyUnavailable = (error: unknown) => isAxiosError(error) && error.response?.status === 503;

export default function CareEmailSettings({ accountId, ownOperation }: {
  accountId: string; ownOperation: () => () => boolean;
}) {
  const [view, setView] = useState<View>({ phase: 'loading' });
  const saveRequest = useRef<AbortController | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  const retainActionFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (document.activeElement === event.currentTarget) statusRef.current?.focus();
  };

  const reload = useSectionRecoveryRead(useCallback(async (current, signal) => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;

    const active = () => current() && isCurrent();
    setView({ phase: 'loading' });
    try {
      const confirmed = await getCareEmailPreferences({ actor: accountId, isCurrent: active }, signal);
      if (active()) setView({ phase: 'ready', confirmed, message: 'Email preferences loaded.' });
    } catch (error) {
      if (!active()) return;
      const message = temporarilyUnavailable(error) ? unavailable
        : isCancel(error) ? accountUnconfirmed : customerLoadError('email preferences');
      setView({ phase: 'loadError', message });
      throw error;
    }
  }, [accountId, ownOperation]));

  useLayoutEffect(() => () => saveRequest.current?.abort(), []);

  const save = async (change: Change) => {
    const isCurrent = ownOperation();
    if (!isCurrent() || saveRequest.current || (view.phase !== 'ready' && view.phase !== 'saveError')) return;
    let confirmed = view.confirmed;
    const { preference, enabled } = change;
    const controller = new AbortController();
    const current = () => isCurrent() && !controller.signal.aborted;
    const scope = { actor: accountId, isCurrent: current };
    const retrying = view.phase === 'saveError';
    saveRequest.current = controller;
    const checking = retrying && enabled;
    setView({ phase: 'saving', confirmed, message: checking ? 'Checking email preference…' : 'Saving email preference…' });

    try {
      // A lost save response can hide a committed write. Check before resending.
      if (retrying) {
        confirmed = await getCareEmailPreferences(scope, controller.signal);
        if (!current()) return;
        if (checking && !confirmed[preference]) {
          setView({
            phase: 'ready', confirmed,
            message: `${choices[preference].label} are currently off. Use the switch to turn them on.`,
          });
          return;
        }
      }
      if (confirmed[preference] !== enabled) {
        confirmed = await updateCareEmailPreference(preference, enabled, scope, controller.signal);
      }
      if (!current()) return;
      const message = confirmed[preference] === enabled
        ? 'Email preference confirmed.'
        : 'Your requested change is unsaved. Review your email preferences and try again.';
      setView({ phase: 'ready', confirmed, message });
    } catch (error) {
      if (!current()) return;
      const message = temporarilyUnavailable(error) ? unavailable
        : isCancel(error) ? accountUnconfirmed : sessionMutationError(error) ?? customerActionError('save your email preference');
      setView({ phase: 'saveError', confirmed, change, message });
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null;
    }
  };

  const reloadPreferences = (event: MouseEvent<HTMLButtonElement>) => {
    if (!ownOperation()() || saveRequest.current) return;
    retainActionFocus(event);
    setView({ phase: 'loading' });
    reload();
  };

  const status = view.phase === 'loading' ? 'Loading email preferences…'
    : view.phase === 'ready' || view.phase === 'saving' ? view.message : undefined;

  return (
    <section aria-labelledby="care-email-heading" className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 mb-6 space-y-4">
      <h2 id="care-email-heading" className="text-lg font-semibold text-gray-900">Email preferences</h2>
      {'confirmed' in view && (
        <fieldset aria-busy={view.phase === 'saving'} className="space-y-4">
          <legend className="sr-only">Optional emails</legend>
          {keys.map(preference => (
            <div key={preference}>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input type="checkbox" role="switch" checked={view.confirmed[preference]}
                  aria-disabled={view.phase !== 'ready'}
                  aria-describedby={`care-email-${preference}-description`}
                  onChange={event => {
                    if (view.phase === 'ready') void save({ preference, enabled: event.target.checked });
                  }} />
                {choices[preference].label}
              </label>
              <p id={`care-email-${preference}-description`} className="mt-1 text-sm text-gray-600">
                {choices[preference].description}
              </p>
            </div>
          ))}
        </fieldset>
      )}
      <p className="text-sm text-gray-600">Essential account emails, such as verification and password reset emails, are always enabled.</p>
      <p ref={statusRef} role="status" tabIndex={-1} className="text-sm text-gray-600 empty:m-0">{status}</p>
      {view.phase === 'loadError' && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700">{view.message}</p>
          <button type="button" className="text-sm underline" onClick={reloadPreferences}>
            Try again to load email preferences
          </button>
        </div>
      )}
      {view.phase === 'saveError' && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700">
            Your change to turn {view.change.enabled ? 'on' : 'off'} {choices[view.change.preference].label.toLowerCase()} is unconfirmed.
            {' '}{view.message} The switches show the last confirmed settings.
          </p>
          <div className="flex flex-wrap gap-4">
            <button type="button" className="text-sm underline" onClick={event => {
              if (saveRequest.current) return;
              retainActionFocus(event);
              void save(view.change);
            }}>{view.change.enabled ? 'Check whether the change was saved' : 'Retry save'}</button>
            <button type="button" className="text-sm underline" onClick={reloadPreferences}>Reload email preferences</button>
          </div>
        </div>
      )}
    </section>
  );
}
