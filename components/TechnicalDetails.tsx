export interface TechnicalDetail { label: string; value: string }

// Exact reference values for buyers, lawyers and support. Closed by default so
// customer pages lead with plain language; the values stay one click away.
export default function TechnicalDetails({ items, note, className = '' }: { items: TechnicalDetail[]; note?: string; className?: string }) {
  if (!items.length) return null;
  return <details className={`text-xs text-gray-600 ${className}`}>
    <summary className="cursor-pointer text-sm font-medium text-gray-700">Technical details</summary>
    {note && <p className="mt-2">{note}</p>}
    <dl className="mt-2 space-y-2">
      {items.map((item) => <div key={item.label}>
        <dt className="font-medium text-gray-700">{item.label}</dt>
        <dd className="break-all font-mono">{item.value}</dd>
      </div>)}
    </dl>
  </details>;
}
