'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { getCheckoutStatus } from '@/api/sponsoredSlots';
import SponsoredAccess from '@/components/listings/SponsoredAccess';
import { secondaryButtonClass } from '@/components/ui/button-styles';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { clearSponsoredBooking } from '@/lib/sponsoredCheckoutStorage';
import { sponsoredError, type CheckoutStatus } from '@/lib/sponsoredSlots';

const labels = {
  checkout: 'Waiting for checkout confirmation',
  active: 'Your promotion is booked',
  closed: 'Your booking is closed',
  void: 'Your checkout was voided',
};

function BookingStatus({ bookingId }: { bookingId: string }) {
  const [result, setResult] = useState<CheckoutStatus>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;

    async function load() {
      try {
        const status = await getCheckoutStatus(bookingId, signal);
        if (signal.aborted) return;
        setResult(status);
        if (status.state === 'checkout') {
          if (attempts < 12) {
            attempts++;
            timer = setTimeout(load, 4000);
          } else {
            setPaused(true);
          }
        } else {
          clearSponsoredBooking(bookingId);
        }
      } catch (cause) {
        if (signal.aborted) return;
        setError(sponsoredError(cause).status === 404
          ? 'Booking unavailable. Check your booking link and signed-in account.'
          : 'Could not check your booking status. Please refresh.');
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bookingId, refresh]);

  return (
    <div className="mx-auto my-10 max-w-xl space-y-5 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <h1 className="text-2xl font-semibold text-gray-900">Promotion status</h1>
      {error ? <p role="alert" className="text-red-700">{error}</p> : (
        <div role="status" className="space-y-2 text-gray-700">
          <h2 className="text-lg font-semibold">{result ? labels[result.state] : 'Checking your booking…'}</h2>
          {result?.message && <p>{result.message}</p>}
          {paused && <p>Automatic checks have paused. Refresh to check again.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4">
        {(error || result?.state === 'checkout') && (
          <button className={secondaryButtonClass} onClick={() => {
            setError('');
            setPaused(false);
            setResult(undefined);
            setRefresh(value => value + 1);
          }}>Refresh</button>
        )}
        <Link href="/dashboard/listings" className="text-indigo-700 underline">Your listings</Link>
        <Link href="/dashboard/promotions" className="text-indigo-700 underline">Your promotions</Link>
      </div>
    </div>
  );
}

export default function PromoteReturnPage({ params }: { params: Promise<{ bookingId: string }> }) {
  const { bookingId } = use(params);
  return (
    <SponsoredAccess returnPath={`/promote/${encodeURIComponent(bookingId)}`}>
      {LISTING_UUID.test(bookingId) ? <BookingStatus key={bookingId} bookingId={bookingId} /> : <p role="alert">Invalid booking link.</p>}
    </SponsoredAccess>
  );
}
