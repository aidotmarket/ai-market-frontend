'use client';

import { useState } from 'react';
import { useAuthStore } from '@/store/auth';
import { ownerRequestHref } from '@/lib/buyer-request-publication';
import { BUYER_REQUEST_LIST_PATH } from '@/lib/buyer-request-handoff';
import type { useBuyerRequestHandoff } from '@/hooks/useBuyerRequestHandoff';

const button = 'rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50';
const link = 'font-medium text-[#3F51B5] underline';

function DraftEditor({ initialDescription, save, cancel }: {
  initialDescription: string;
  save: (description: string) => void;
  cancel: () => void;
}) {
  const [description, setDescription] = useState(initialDescription);
  return (
    <form autoComplete="off" className="space-y-3" onSubmit={event => {
      event.preventDefault();
      save(description);
    }}>
      <label htmlFor="buyer-request-description" className="block text-sm font-medium text-gray-700">Description</label>
      <textarea
        id="buyer-request-description"
        autoComplete="off"
        required
        rows={5}
        minLength={20}
        maxLength={10_000}
        aria-describedby="buyer-request-description-help"
        value={description}
        onChange={event => setDescription(event.currentTarget.value)}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:ring-2 focus:ring-[#3F51B5]"
      />
      <p id="buyer-request-description-help" className="text-xs text-slate-600">Use at least 20 characters.</p>
      <div className="flex items-center gap-4">
        <button type="submit" className={button} disabled={description.trim().length < 20}>Save draft</button>
        <button type="button" className={link} onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

export function BuyerRequestHandoff({ screen, confirm, invalidate, submit, retireRecovery }: ReturnType<typeof useBuyerRequestHandoff>) {
  const signedIn = useAuthStore(state => state.isAuthenticated && Boolean(state.user?.id && state.token));
  if (screen.kind === 'idle' || !signedIn) return null;

  // Use document navigation so the browser applies the link's referrer policy.
  const drafts = (
    <a className={link} href={BUYER_REQUEST_LIST_PATH} referrerPolicy="no-referrer" onClick={event => {
      if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) retireRecovery();
    }}>View my data requests</a>
  );

  return (
    <section aria-label="Private data request draft" className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
      {screen.kind === 'offered' && (
        <>
          <p>Use your search text to start a private draft. You can edit it before saving.</p>
          <button type="button" className={button} onClick={confirm}>Use search text in draft</button>
        </>
      )}
      {screen.kind === 'editing' && (
        <DraftEditor initialDescription={screen.description} save={submit} cancel={invalidate} />
      )}
      {screen.kind === 'saving' && <p role="status">Saving draft…</p>}
      {screen.kind === 'retry' && (
        <>
          <p role="status">We couldn’t confirm the save. You can retry once with the same draft or check your requests.</p>
          <div className="flex items-center gap-4">
            <button type="button" className={button} onClick={() => submit()}>Retry draft save</button>
            {drafts}
          </div>
        </>
      )}
      {screen.kind === 'recovery' && drafts}
      {screen.kind === 'rejected' && <p role="status">This draft save was rejected.</p>}
      {screen.kind === 'conflict' && (
        <>
          <p role="status">This save conflicts with an existing draft decision. Check your requests.</p>
          {drafts}
        </>
      )}
      {screen.kind === 'saved' && (
        <>
          <p role="status">Saved as a private draft.</p>
          <a className={link} href={ownerRequestHref({ id: screen.id, slug: null })} referrerPolicy="no-referrer">Review your draft</a>
        </>
      )}
    </section>
  );
}
