export interface TechnicalDetail { label: string; value: string }

// Chevron shared by native <details> disclosures; rotates when the parent
// `group` details element is open. Decorative only.
export function DisclosureChevron() {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4 shrink-0 transition-transform group-open/disclosure:rotate-90">
    <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.17 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z" clipRule="evenodd" />
  </svg>;
}

// Exact reference values for buyers, lawyers and support. Closed by default so
// customer pages lead with plain language; the values stay one click away.
// The label stays a direct text node of <summary> so it remains the summary's
// accessible name and text.
export default function TechnicalDetails({ items, note, className = '' }: { items: TechnicalDetail[]; note?: string; className?: string }) {
  if (!items.length) return null;
  return <details className={`group/disclosure text-xs text-gray-600 ${className}`}>
    <summary className="list-none [&::-webkit-details-marker]:hidden inline-flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-md border border-gray-300 bg-gray-50 px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3F51B5]"><DisclosureChevron />Technical details</summary>
    {note && <p className="mt-2">{note}</p>}
    <dl className="mt-2 space-y-2">
      {items.map((item) => <div key={item.label}>
        <dt className="font-medium text-gray-700">{item.label}</dt>
        <dd className="break-all font-mono">{item.value}</dd>
      </div>)}
    </dl>
  </details>;
}
