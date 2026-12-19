'use client';

import { isAxiosError } from 'axios';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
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

type Preferences = Awaited<ReturnType<typeof getCareEmailPreferences>>;
type Change = { preference: CareEmailPreference; enabled: boolean };
type View =
  | { phase: 'loading' }
  | { phase: 'loadError'; message: string }
  | { phase: 'ready'; confirmed: Preferences; message?: string }
  | { phase: 'saving'; confirmed: Preferences }
  | { phase: 'saveError'; confirmed: Preferences; change: Change; message: string };

const temporarilyUnavailable = (error: unknown) => isAxiosError(error) && error.response?.status === 503;

export default function CareEmailSettings({ ownOperation }: { ownOperation: () => () => boolean }) {
  const [view, setView] = useState<View>({ phase: 'loading' });
  const saveRequest = useRef<AbortController | null>(null);

  const reload = useSectionRecoveryRead(useCallback(async (current, signal) => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;

    setView({ phase: 'loading' });
    try {
      const confirmed = await getCareEmailPreferences(signal);
      if (current() && isCurrent()) setView({ phase: 'ready', confirmed });
    } catch (error) {
      if (!current() || !isCurrent()) return;
      const message = temporarilyUnavailable(error) ? unavailable : customerLoadError('email preferences');
      setView({ phase: 'loadError', message });
      throw error;
    }
  }, [ownOperation]));

  useLayoutEffect(() => () => saveRequest.current?.abort(), []);

  const save = async (change: Change) => {
    const isCurrent = ownOperation();
    if (!isCurrent() || saveRequest.current || (view.phase !== 'ready' && view.phase !== 'saveError')) return;
    let confirmed = view.confirmed;
    const { preference, enabled } = change;
    const controller = new AbortController();
    const current = () => isCurrent() && !controller.signal.aborted;
    saveRequest.current = controller;
    setView({ phase: 'saving', confirmed });

    try {
      // A lost save response can hide a committed write. Check before resending.
      if (view.phase === 'saveError') {
        confirmed = await getCareEmailPreferences(controller.signal);
        if (!current()) return;
      }
      if (confirmed[preference] !== enabled) {
        confirmed = await updateCareEmailPreference(preference, enabled, controller.signal);
      }
      if (!current()) return;
      const message = confirmed[preference] === enabled
        ? 'Email preference confirmed.'
        : 'Your requested change is unsaved. Review your email preferences and try again.';
      setView({ phase: 'ready', confirmed, message });
    } catch (error) {
      if (!current()) return;
      const message = temporarilyUnavailable(error) ? unavailable
        : sessionMutationError(error) ?? customerActionError('save your email preference');
      setView({ phase: 'saveError', confirmed, change, message });
    } finally {
      if (saveRequest.current === controller) saveRequest.current = null;
    }
  };

  const reloadPreferences = () => {
    if (!ownOperation()() || saveRequest.current) return;
    setView({ phase: 'loading' });
    reload();
  };

  return (
    <section aria-labelledby="care-email-heading" className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 mb-6 space-y-4">
      <h2 id="care-email-heading" className="text-lg font-semibold text-gray-900">Email preferences</h2>
      {'confirmed' in view && (
        <fieldset disabled={view.phase !== 'ready'} className="space-y-4">
          <legend className="sr-only">Optional emails</legend>
          {keys.map(preference => (
            <div key={preference}>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input type="checkbox" role="switch" checked={view.confirmed[preference]}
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
      {view.phase === 'loading' && <p role="status" className="text-sm text-gray-600">Loading email preferences…</p>}
      {view.phase === 'saving' && <p role="status" className="text-sm text-gray-600">Saving email preference…</p>}
      {view.phase === 'ready' && view.message && <p role="status" className="text-sm text-gray-600">{view.message}</p>}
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
            <button type="button" className="text-sm underline" onClick={() => void save(view.change)}>Retry save</button>
            <button type="button" className="text-sm underline" onClick={reloadPreferences}>Reload email preferences</button>
          </div>
        </div>
      )}
    </section>
  );
}
