'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SellerListingSummary } from '@/api/listings';
import { checkAvailability, getQuote, startCheckout } from '@/api/sponsoredSlots';
import { buttonRowClass, primaryButtonClass, secondaryButtonClass } from '@/components/ui/button-styles';
import { formatCents, isStripeCheckoutUrl, referencePrice, sponsoredCategories, sponsoredCategoryKey, sponsoredError, type Quote, type SlotRequest } from '@/lib/sponsoredSlots';
import { checkoutStorageKey, readCheckout, saveCheckout, type SavedCheckout } from '@/lib/sponsoredCheckoutStorage';
import { useAuthStore } from '@/store/auth';

const durations = [7, 14, 30] as const;
const slots = [1, 2] as const;
const checkoutLifetime = 31 * 60_000;
const openCheckoutMessage = 'Checkout already open. An open checkout lapses after about 31 minutes and counts toward the limit of 3 checkouts per hour.';
const fieldClass = 'mt-1 block min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-gray-900 focus-visible:ring-2 focus-visible:ring-indigo-600';
const panelClass = 'space-y-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6';

function recoveryFor(attempt: SavedCheckout | null) {
  if (attempt?.booking_id) return 'resume';
  return attempt?.submitted ? 'retry' : null;
}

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
  const [category, setCategory] = useState(() => sponsoredCategoryKey(listing.category));
  const [slot, setSlot] = useState<SlotRequest['slot_position']>(1);
  const [days, setDays] = useState<SlotRequest['duration_days']>(7);
  const [availability, setAvailability] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [suggested, setSuggested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { user } = useAuthStore();
  const storageKey = checkoutStorageKey(user!.id, listing.id);
  const [saved, setSaved] = useState<SavedCheckout | null>(null);
  const [recovery, setRecovery] = useState<'retry' | 'resume' | null>(null);
  const flight = useRef<symbol | null>(null);
  const redirecting = useRef(false);
  const memoryOnly = useRef(false);

  useEffect(() => {
    function restore(event?: PageTransitionEvent) {
      if (event && event.persisted !== true && !redirecting.current) return;
      redirecting.current = false;
      const restored = readCheckout(storageKey);
      if (restored !== undefined && !memoryOnly.current) {
        setSaved(restored);
        setRecovery(recoveryFor(restored));
      }
      flight.current = null;
      setBusy(false);
    }
    restore();
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pageshow', restore);
      flight.current = null;
    };
  }, [storageKey]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => {
      const remaining = readCheckout(storageKey);
      setSaved(remaining ?? null);
      setRecovery(recoveryFor(remaining ?? null));
    }, Math.max(0, Date.parse(saved.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [saved, storageKey]);

  const request: SlotRequest = {
    listing_id: listing.id,
    scope_key: scope === 'global' ? 'all' : category,
    slot_position: slot,
    duration_days: days,
  };
  const invalid = scope === 'category' && !category;

  function remember(attempt: SavedCheckout | null) {
    memoryOnly.current = !saveCheckout(storageKey, attempt);
    setSaved(attempt);
    setRecovery(recoveryFor(attempt));
  }

  function beginRequest() {
    if (flight.current) return;
    flight.current = Symbol();
    setBusy(true);
    setError('');
    return flight.current;
  }

  function finishRequest() {
    flight.current = null;
    setBusy(false);
  }

  function resetResults() {
    setAvailability('');
    setQuote(null);
    setSuggested(false);
    setError('');
  }

  async function lookup(action: 'availability' | 'quote') {
    const current = beginRequest();
    if (!current) return;
    resetResults();
    try {
      if (action === 'availability') {
        const { start } = await checkAvailability(request);
        if (flight.current !== current) return;
        setAvailability(start ? `Earliest window ${windowLabel(start, days)}` : 'No window is available in the next 90 days.');
      } else {
        const fresh = await getQuote(request);
        if (flight.current !== current) return;
        setQuote(fresh);
        if (!fresh) setAvailability('No window is available in the next 90 days.');
      }
    } catch (cause) {
      if (flight.current !== current) return;
      const { status, message } = sponsoredError(cause);
      setError(status === 404 ? 'Promotion unavailable.' : message || 'Could not check this slot. Please try again.');
    } finally {
      if (flight.current === current) finishRequest();
    }
  }

  async function checkout(acceptedQuote?: Quote) {
    if (flight.current) return;
    const previous = memoryOnly.current ? saved : readCheckout(storageKey) ?? saved;
    const startedAt = Date.now();
    const open = previous && Date.parse(previous.expires_at) > startedAt;
    if (acceptedQuote && open && (previous.booking_id || previous.token !== acceptedQuote.token)) {
      setSaved(previous);
      setRecovery(recoveryFor(previous));
      setError(openCheckoutMessage);
      return;
    }
    const source = acceptedQuote ?? previous;
    if (!source || !(Date.parse(source.expires_at) > startedAt)) {
      remember(null);
      setQuote(null);
      setError(`${acceptedQuote ? 'Quote' : 'Checkout'} expired. Get a fresh quote to continue.`);
      return;
    }
    const current = beginRequest();
    try {
      const attempt = open && previous.token === source.token ? previous : {
        token: source.token, request_key: crypto.randomUUID(), booking_id: null, submitted: true,
        expires_at: new Date(startedAt + checkoutLifetime).toISOString(),
      };
      remember(attempt);
      const { token, request_key } = attempt;
      const result = await startCheckout({ token, request_key });
      if (flight.current !== current) return;
      if (result.state !== 'checkout') {
        remember(null);
        router.push(`/promote/${encodeURIComponent(result.booking_id)}`);
      } else {
        remember({ ...attempt, booking_id: result.booking_id });
        setQuote(null);
        if (result.url === null) {
          setRecovery('retry');
        } else if (isStripeCheckoutUrl(result.url)) {
          window.location.assign(result.url);
          redirecting.current = true;
          return;
        } else {
          setError('Invalid Stripe Checkout URL. Please try again.');
        }
      }
    } catch (cause) {
      if (flight.current !== current) return;
      const { status, message, suggestion } = sponsoredError(cause);
      if (status === 409 && message === 'Checkout already open') {
        if (previous && Date.parse(previous.expires_at) > Date.now()) {
          remember(previous);
        } else {
          remember(null);
        }
        setQuote(null);
        setError(openCheckoutMessage);
      } else if (status === 409 && suggestion !== undefined) {
        remember(null);
        setQuote(suggestion);
        setSuggested(!!suggestion);
        if (!suggestion) setError('That window was taken. Check availability or get a new quote.');
      } else if (status === 429) {
        remember(null);
        setError('Checkout limit reached. You can start up to 3 checkouts per hour. Please try again later.');
      } else if (status === 404 || (status === 409 &&
        (message === 'Quote expired' || message === 'Listing ineligible' || message === 'Request key already used'))) {
        remember(null);
        setQuote(null);
        if (status === 404) setError('Promotion unavailable.');
        else if (message === 'Quote expired') setError('Quote expired. Get a fresh quote to continue.');
        else setError(message || 'Checkout unavailable.');
      } else {
        setError(message || 'Checkout unavailable. Please try again.');
      }
    }
    finishRequest();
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
              <label>Category
                <select className={fieldClass} value={category} onChange={event => setCategory(event.target.value)}
                  required aria-invalid={invalid}>
                  <option value="" disabled>Select a category</option>
                  {Object.entries(sponsoredCategories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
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
      {saved && recovery && (
        <section className={panelClass} aria-label="Open checkout">
          {saved.booking_id && <p className="break-words">Pending booking {saved.booking_id}</p>}
          <div className={buttonRowClass}>
            <button className={primaryButtonClass} disabled={busy} onClick={() => checkout()}>
              {recovery === 'retry' ? 'Retry checkout link' : 'Resume open checkout'}
            </button>
            {saved.booking_id && <Link className="text-indigo-700 underline" href={`/promote/${encodeURIComponent(saved.booking_id)}`}>View booking status</Link>}
          </div>
        </section>
      )}
      {quote && <QuoteDetails key={quote.token} quote={quote} busy={busy} suggested={suggested}
        onAccept={() => setSuggested(false)} onCheckout={() => checkout(quote)} />}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <p className="text-sm text-gray-600">Post-purchase booking history, delivery metrics and search shelf placement will arrive in Phase 2B.</p>
    </div>
  );
}
