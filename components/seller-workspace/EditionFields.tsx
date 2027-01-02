'use client';

import { useId, useLayoutEffect, useRef } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { editionCopy } from '@/lib/i18n/workspace-editions';
import { validEditionName, validEditionNote, type Edition } from '@/lib/workspaceEditions';

export function validateEdition(value: Edition, copy: ReturnType<typeof editionCopy>) {
  if (!validEditionName(value.edition_name.trim())) return copy.invalidName;
  if (!validEditionNote(value.whats_changed)) return copy.invalidNote;
  return '';
}

export function EditionFields({value, onChange, error, disabled, focus}: {
  value: Edition;
  onChange: (edition: Edition) => void;
  error: string;
  disabled: boolean;
  focus?: boolean;
}) {
  const copy = editionCopy(useAllAILocale());
  const id = useId();
  const name = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (focus) name.current?.focus();
  }, [focus]);
  useLayoutEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  return <fieldset disabled={disabled} className="space-y-3">
    <div>
      <label className="block text-sm font-medium" htmlFor={id}>{copy.name}</label>
      <input ref={name} id={id} className="mt-1 w-full rounded-lg border border-gray-300 p-2"
        placeholder="1.1" required aria-describedby={id + '-hint'} aria-invalid={error === copy.invalidName}
        value={value.edition_name} onChange={event => onChange({...value, edition_name: event.target.value})} />
      <p className="mt-1 text-xs text-gray-600" id={id + '-hint'}>{copy.nameHint}</p>
    </div>
    <div>
      <label className="block text-sm font-medium" htmlFor={id + '-note'}>{copy.note}</label>
      <textarea id={id + '-note'} rows={4} className="mt-1 w-full rounded-lg border border-gray-300 p-2"
        required aria-describedby={id + '-note-hint'} aria-invalid={error === copy.invalidNote || error === copy.contact}
        value={value.whats_changed} onChange={event => onChange({...value, whats_changed: event.target.value})} />
      <p className="mt-1 text-xs text-gray-600" id={id + '-note-hint'}>{copy.noteHint}</p>
    </div>
    {error && <p ref={alert} tabIndex={-1} role="alert" className="text-sm text-red-800">{error}</p>}
  </fieldset>;
}
