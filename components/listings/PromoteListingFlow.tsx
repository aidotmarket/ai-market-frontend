'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SellerListingSummary } from '@/api/listings';
import { checkAvailability, getQuote, startCheckout } from '@/api/sponsoredSlots';
import { buttonRowClass, primaryButtonClass, secondaryButtonClass } from '@/components/ui/button-styles';
import { formatCents, isStripeCheckoutUrl, referencePrice, sponsoredError, type Quote, type SlotRequest } from '@/lib/sponsoredSlots';

const durations = [7, 14, 30] as const;
const slots = [1, 2] as const;
const fieldClass = 'mt-1 block min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-gray-900 focus-visible:ring-2 focus-visible:ring-indigo-600';
const panelClass = 'space-y-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6';

function utc(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

function windowLabel(start: string, days: number) {
  const time = Date.parse(start);
  return `${utc(time)} – ${utc(time + days * 86_400_000)}`;
}

function ReferenceRates() {
  return (
    <table className="w-full text-left text-sm text-gray-700">
      <caption className="mb-2 text-left font-semibold text-gray-900">Reference prices in USD · Rate card 1A</caption>
      <thead>
        <tr className="border-b border-gray-200">
          <th scope="col" className="py-2">Placement</th>
          {durations.map(days => <th key={days} scope="col">{days} days</th>)}
        </tr>
      </thead>
      <tbody>
        {(['category', 'global'] as const).map(scope => slots.map(slot => (
          <tr key={scope + slot} className="border-b border-gray-100">
            <th scope="row" className="py-2 font-medium capitalize">{scope} #{slot}</th>
            {durations.map(days => <td key={days}>{referencePrice(scope, slot, days)}</td>)}
          </tr>
        )))}
      </tbody>
    </table>
  );
}

function QuoteDetails({ quote, suggested, busy, onAccept, onCheckout }: {
  quote: Quote;
  suggested: boolean;
  busy: boolean;
  onAccept: () => void;
  onCheckout: () => void;
}) {
  const expires = Date.parse(quote.expires_at);
  const [now, setNow] = useState(Date.now);
  const remaining = Math.ceil((expires - now) / 1000);
  const expired = !(remaining > 0);

  useEffect(() => {
    if (expired) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(1000, expires - now));
    return () => clearTimeout(timer);
  }, [expired, expires, now]);

  const details = [
    ['Scope', quote.scope_type === 'global' ? 'Global (all)' : `Category (${quote.scope_key})`],
    ['Slot', `Slot #${quote.slot_position}`],
    ['Duration', `${quote.duration_days} days`],
    ['Window', windowLabel(quote.quoted_start, quote.duration_days)],
    ['Net', formatCents(quote.net_cents)],
    ['Tax', formatCents(quote.tax_cents)],
    ['Total (USD)', formatCents(quote.gross_cents)],
    ['Receipt', quote.receipt],
    ['Rate card version', quote.rate_card_version],
    ['Terms version', quote.terms_version],
    ['Disclosure version', quote.disclosure_version],
    ['Refund terms', quote.refund_terms],
  ];

  return (
    <section className={panelClass} aria-labelledby="quote-title">
      <h2 id="quote-title" className="text-xl font-semibold text-gray-900">
        {suggested ? 'Suggested fresh quote' : 'Your quote'}
      </h2>
      {suggested && <p role="alert">That window was taken. Review the new window and price before accepting.</p>}
      <dl className="divide-y divide-gray-100 text-sm [overflow-wrap:anywhere]">
        {details.map(([label, value]) => (
          <div key={label} className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr]">
            <dt className="font-semibold text-gray-900">{label}</dt>
            <dd className="whitespace-pre-wrap text-gray-700">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-gray-700">
        {Number.isFinite(expires) && <>Expires {utc(expires)}. </>}
        {expired ? <span role="alert">Quote expired. Get a fresh quote to continue.</span> :
          <span role="timer">{remaining} {remaining === 1 ? 'second' : 'seconds'} left.</span>}
      </p>
      <button className={primaryButtonClass} disabled={busy || expired} onClick={suggested ? onAccept : onCheckout}>
        {suggested ? 'Accept suggested quote' : 'Continue to Stripe Checkout'}
      </button>
    </section>
  );
}

export default function PromoteListingFlow({ listing }: { listing: SellerListingSummary }) {
  const router = useRouter();
  const [scope, setScope] = useState('global');
  const [category, setCategory] = useState(() =>
    (listing.category ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  );
  const [slot, setSlot] = useState<SlotRequest['slot_position']>(1);
  const [days, setDays] = useState<SlotRequest['duration_days']>(7);
  const [availability, setAvailability] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [suggested, setSuggested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestKeys = useRef(new Map<string, string>());
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const request: SlotRequest = {
    listing_id: listing.id,
    scope_key: scope === 'global' ? 'all' : category.trim().toLowerCase(),
    slot_position: slot,
    duration_days: days,
  };
  const invalid = scope === 'category' && (!request.scope_key || request.scope_key === 'all');

  function resetResults() {
    setAvailability('');
    setQuote(null);
    setSuggested(false);
    setError('');
  }

  async function lookup(action: 'availability' | 'quote') {
    resetResults();
    setBusy(true);
    try {
      if (action === 'availability') {
        const { start } = await checkAvailability(request);
        setAvailability(start ? `Earliest window ${windowLabel(start, days)}` : 'No window is available in the next 90 days.');
      } else {
        const fresh = await getQuote(request);
        setQuote(fresh);
        if (!fresh) setAvailability('No window is available in the next 90 days.');
      }
    } catch (cause) {
      const { status, message } = sponsoredError(cause);
      setError(status === 404 ? 'Promotion unavailable.' : message || 'Could not check this slot. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function checkout() {
    if (!quote || busy || suggested) return;
    if (!(Date.parse(quote.expires_at) > Date.now())) {
      setQuote(null);
      setError('Quote expired. Get a fresh quote to continue.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const request_key = requestKeys.current.get(quote.token) ?? crypto.randomUUID();
      requestKeys.current.set(quote.token, request_key);
      const result = await startCheckout({ token: quote.token, request_key });
      if (!mounted.current) return;
      if (result.url === null) {
        router.push(`/promote/${encodeURIComponent(result.booking_id)}`);
      } else if (isStripeCheckoutUrl(result.url)) {
        window.location.assign(result.url);
      } else {
        setError('Invalid Stripe Checkout URL. Please try again.');
        setBusy(false);
      }
    } catch (cause) {
      const { status, message, suggestion } = sponsoredError(cause);
      if (status === 409 && suggestion !== undefined) {
        setQuote(suggestion);
        setSuggested(!!suggestion);
        if (!suggestion) setError('That window was taken. Check availability or get a new quote.');
      } else if (status === 429) {
        setError('Checkout limit reached. You can start up to 3 checkouts per hour. Please try again later.');
      } else if (status === 404 || (status === 409 && message === 'Quote expired')) {
        setQuote(null);
        setError(status === 404 ? 'Promotion unavailable.' : 'Quote expired. Get a fresh quote to continue.');
      } else {
        setError(message || 'Checkout unavailable. Please try again.');
      }
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className={panelClass} aria-labelledby="promotion-title">
        <h1 id="promotion-title" className="text-2xl font-semibold text-gray-900">Promote listing</h1>
        <p className="break-words text-gray-700">{listing.title}</p>
        <fieldset disabled={busy} onChange={resetResults} className="grid gap-4 text-sm font-medium text-gray-700 sm:grid-cols-3">
          <legend className="sr-only">Sponsored slot</legend>
          <label>Scope
            <select className={fieldClass} value={scope} onChange={event => setScope(event.target.value)}>
              <option value="global">Global (all)</option>
              <option value="category">Listing Category</option>
            </select>
          </label>
          <label>Slot
            <select className={fieldClass} value={slot} onChange={event => setSlot(Number(event.target.value) as typeof slot)}>
              {slots.map(value => <option key={value} value={value}>Slot #{value}</option>)}
            </select>
          </label>
          <label>Duration
            <select className={fieldClass} value={days} onChange={event => setDays(Number(event.target.value) as typeof days)}>
              {durations.map(value => <option key={value} value={value}>{value} days</option>)}
            </select>
          </label>
          {scope === 'category' && (
            <div className="sm:col-span-3">
              <label>Category key
                <input className={fieldClass} value={category} onChange={event => setCategory(event.target.value)}
                  aria-describedby="category-help" required aria-invalid={invalid} />
              </label>
              <p id="category-help" className="mt-1 font-normal">Enter the exact approved category key for this listing in lowercase. The key “all” is reserved for Global.</p>
            </div>
          )}
        </fieldset>
        <ReferenceRates />
        <div className={buttonRowClass}>
          <button className={secondaryButtonClass} disabled={busy || invalid} onClick={() => lookup('availability')}>Check availability</button>
          <button className={primaryButtonClass} disabled={busy || invalid} onClick={() => lookup('quote')}>Get quote</button>
        </div>
        <div role="status" className="text-sm text-gray-700">
          {busy ? 'Please wait…' : availability || (quote && !suggested ? 'Review your quote below.' : '')}
        </div>
      </section>
      {quote && <QuoteDetails key={quote.token} quote={quote} busy={busy} suggested={suggested}
        onAccept={() => setSuggested(false)} onCheckout={checkout} />}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <p className="text-sm text-gray-600">Post-purchase booking history, delivery metrics and search shelf placement will arrive in Phase 2B.</p>
    </div>
  );
}
