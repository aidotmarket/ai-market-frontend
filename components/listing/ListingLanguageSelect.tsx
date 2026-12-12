'use client';

import { useId } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { listingLanguageCopy, listingLanguageNames, parseListingLanguage, type ListingLanguage } from '@/lib/i18n/listing-language';

export default function ListingLanguageSelect({
  value, onChange, filter = false, disabled, allowUnknown = true, className,
}: {
  value?: ListingLanguage;
  onChange: (value: ListingLanguage | undefined) => void;
  filter?: boolean;
  disabled?: boolean;
  allowUnknown?: boolean;
  className: string;
}) {
  const id = useId();
  const copy = listingLanguageCopy[useAllAILocale()];
  return <div className="space-y-2">
    <label htmlFor={id} className={filter ? 'text-xs font-semibold uppercase tracking-wide text-slate-500' : 'text-sm font-semibold text-gray-900'}>
      {copy.label}
    </label>
    <select id={id} className={className} value={value ?? ''} disabled={disabled}
      onChange={event => onChange(parseListingLanguage(event.target.value))}>
      <option value="" disabled={!allowUnknown}>{filter ? copy.all : copy.unknown}</option>
      {Object.entries(listingLanguageNames).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}
    </select>
  </div>;
}
