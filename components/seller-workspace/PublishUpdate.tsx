'use client';

import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { editionCopy, editionError } from '@/lib/i18n/workspace-editions';
import type { Edition } from '@/lib/workspaceEditions';
import type { PublicationReceipt } from '@/api/sellerListingPublication';
import { EditionFields, validateEdition } from './EditionFields';
import { useListingFlow } from './GuidedListingFlow';
import { DraftChangedError } from './SellerListingDraftStore';

interface Attempt extends Edition {
  requestId?: string;
}

function restore(key: string): Attempt | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (typeof saved?.edition_name === 'string' && typeof saved.whats_changed === 'string' &&
        (saved.requestId === undefined || typeof saved.requestId === 'string')) return saved;
  } catch { /* The form also works without tab storage. */ }
}

export default function PublishUpdate({item, account, active}: {
  item: PublicationReceipt; account: string | null; active: boolean;
}) {
  const flow = useListingFlow();
  const copy = editionCopy(useAllAILocale());
  const key = `workspace-edition:${account}:${item.listing_id}:${item.listing_version_id}`;
  const [attempt, setAttempt] = useState<Attempt>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const action = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const restart = flow?.restartEdition;
  useEffect(() => {
    if (!active) return;
    if (restart?.listing_id === item.listing_id && restart.base_listing_version_id === item.listing_version_id) {
      setAttempt(restore(key) ?? {edition_name: restart.content.edition_name!, whats_changed: restart.content.whats_changed!});
      flow?.clearRestartEdition();
    } else {
      setAttempt(current => current ?? restore(key));
    }
  }, [key, active, restart, item.listing_id, item.listing_version_id]);
  useEffect(() => () => action.current?.abort(), [key]);

  function remember(value?: Attempt) {
    setAttempt(value);
    setError('');
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch { /* Keep the current attempt in memory. */ }
  }

  async function submit() {
    if (!attempt || !flow || action.current) return;
    const invalid = validateEdition(attempt, copy);
    if (invalid) {
      setError(invalid);
      return;
    }
    const request = new AbortController();
    action.current = request;
    setBusy(true);
    try {
      const requestId = attempt.requestId ?? crypto.randomUUID();
      remember({...attempt, requestId});
      await flow.openEdition(item, {edition_name: attempt.edition_name.trim(), whats_changed: attempt.whats_changed},
        requestId, request.signal);
      if (!request.signal.aborted) remember();
    } catch (failure) {
      if (!request.signal.aborted) {
        const status = axios.isAxiosError(failure) ? failure.response?.status : undefined;
        if (failure instanceof DraftChangedError || (status && status >= 400 && status < 500)) {
          remember({...attempt, requestId: undefined});
        }
        setError(editionError(failure, copy));
      }
    } finally {
      action.current = null;
      setBusy(false);
    }
  }

  if (!flow) return null;
  return <>
    <button ref={button} type="button" className="ml-4 text-sm font-medium text-indigo-700 underline disabled:opacity-50"
      aria-expanded={!!attempt} disabled={busy || flow?.listingDirty || flow?.polishBusy}
      onClick={() => remember(attempt ? undefined : {edition_name: '', whats_changed: ''})}>
      {copy.action}
    </button>
    {attempt && <form className="mt-4 max-w-xl space-y-4 rounded-lg border border-gray-200 p-4" noValidate
      aria-label={copy.title(item.title)} onSubmit={event => {event.preventDefault(); void submit();}}>
      <EditionFields value={attempt} onChange={value => remember({...value, requestId: undefined})}
        disabled={busy} error={error} focus />
      <div className="flex items-center gap-4">
        <button type="submit" disabled={busy || flow?.listingDirty || flow?.polishBusy}
          className="rounded-lg bg-indigo-700 px-4 py-2 text-sm text-white disabled:opacity-50">{copy.start}</button>
        <button type="button" disabled={busy} className="text-sm underline" onClick={() => {
          remember();
          button.current?.focus();
        }}>{copy.cancel}</button>
      </div>
      {busy && <p role="status">{copy.opening}</p>}
    </form>}
  </>;
}
