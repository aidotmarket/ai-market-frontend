'use client';

import { useState } from 'react';
import { notFound } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { getSponsoredBooking, getSponsoredBookings } from '@/api/sponsoredSlots';
import SponsoredAccess from '@/components/listings/SponsoredAccess';
import { accessTokenSessionClaims } from '@/lib/auth-session-owner';
import { formatMarketplaceCategoryName } from '@/lib/marketplaceCategories';
import { formatCents, isSponsoredSlotsEnabled, type SponsoredBooking } from '@/lib/sponsoredSlots';
import { useAuthStore } from '@/store/auth';

const pageSize = 20;
const readOptions = { staleTime: 0, gcTime: 0, retry: false };

function formatDuration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`, seconds % 60 && `${seconds % 60}s`]
    .filter(Boolean).join(' ') || '0s';
}

function summary(booking: SponsoredBooking) {
  const scope = booking.scope_type === 'global' ? 'Global' : formatMarketplaceCategoryName(booking.scope_key);
  return `${scope} · Slot ${booking.slot_position} · ${booking.state}`;
}

function Breakdown({ title, values }: { title: string; values: Record<string, string | number> }) {
  return (
    <div>
      <h3 className="font-semibold text-slate-900">{title}</h3>
      <dl className="mt-2 space-y-1">
        {Object.entries(values).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="capitalize">{label.replaceAll('_', ' ')}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function BookingDetail({ seller, id }: { seller: string; id: string }) {
  const { data: booking, isError, refetch } = useQuery({
    queryKey: ['sponsored-booking', seller, id],
    queryFn: ({ signal }) => getSponsoredBooking(seller, id, signal),
    ...readOptions,
  });
  if (isError) {
    return (
      <p role="alert">
        Could not load this booking. <button className="underline" onClick={() => refetch()}>Retry</button>
      </p>
    );
  }
  if (!booking) return <p role="status">Loading booking…</p>;

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
      <h2 className="text-lg font-semibold text-slate-900">{summary(booking)}</h2>
      <p className="wrap-anywhere">Listing {booking.listing_id}</p>
      <div className="grid gap-6 sm:grid-cols-3">
        <Breakdown title="Time by status" values={Object.fromEntries(
          Object.entries(booking.range_seconds).map(([state, seconds]) => [state, formatDuration(seconds)])
        )} />
        <Breakdown title="Payments" values={{
          Captured: formatCents(booking.captured_cents),
          Refunded: formatCents(booking.refunded_cents),
          Disputed: formatCents(booking.disputed_cents),
        }} />
        <Breakdown title="Performance" values={booking.metrics} />
      </div>
    </section>
  );
}

function Bookings({ seller }: { seller: string }) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string>();
  const { data: bookings, isError, refetch } = useQuery({
    queryKey: ['sponsored-bookings', seller, offset],
    queryFn: ({ signal }) => getSponsoredBookings(seller, { limit: pageSize, offset, signal }),
    ...readOptions,
  });

  function changePage(next: number) {
    setSelected(undefined);
    setOffset(next);
  }

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold text-slate-900">Your promotions</h1>
      {isError ? (
        <p role="alert">Could not load promotions. <button className="underline" onClick={() => refetch()}>Retry</button></p>
      ) : !bookings ? (
        <p role="status">Loading promotions…</p>
      ) : (
        <>
          {bookings.length === 0 && <p>{offset ? 'No more bookings.' : 'No promotion bookings yet.'}</p>}
          <ul className="space-y-2">
            {bookings.map(booking => (
              <li key={booking.booking_id}>
                <button
                  aria-expanded={selected === booking.booking_id}
                  className="w-full rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-indigo-400"
                  onClick={() => setSelected(selected === booking.booking_id ? undefined : booking.booking_id)}
                >
                  <span className="block font-medium text-indigo-800">{summary(booking)}</span>
                  <span className="wrap-anywhere text-sm text-slate-600">
                    {new Date(booking.created_at).toLocaleDateString()} · Listing {booking.listing_id}
                  </span>
                </button>
                {selected === booking.booking_id && <BookingDetail seller={seller} id={booking.booking_id} />}
              </li>
            ))}
          </ul>
          <div className="flex gap-4 text-indigo-700">
            {offset > 0 && <button className="underline" onClick={() => changePage(offset - pageSize)}>Previous</button>}
            {bookings.length === pageSize && <button className="underline" onClick={() => changePage(offset + pageSize)}>Next</button>}
          </div>
        </>
      )}
    </div>
  );
}

export default function PromotionsPage() {
  const seller = useAuthStore(({ user, token }) =>
    user?.id === accessTokenSessionClaims(token)?.sub ? user?.id : undefined);
  if (!isSponsoredSlotsEnabled()) notFound();
  return (
    <SponsoredAccess returnPath="/dashboard/promotions">
      {seller ? <Bookings seller={seller} /> : <p role="alert">Could not verify your seller session.</p>}
    </SponsoredAccess>
  );
}
