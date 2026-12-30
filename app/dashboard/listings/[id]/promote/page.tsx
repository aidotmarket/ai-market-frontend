'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { getListingOwnership, getSellerListing, type SellerListingSummary } from '@/api/listings';
import PromoteListingFlow from '@/components/listings/PromoteListingFlow';
import SponsoredAccess from '@/components/listings/SponsoredAccess';
import { sponsoredError } from '@/lib/sponsoredSlots';

function OwnedPromotion({ id }: { id: string }) {
  const [listing, setListing] = useState<SellerListingSummary>();
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const owner = await getListingOwnership(id);
        if (!current) return;
        const owned = owner ? await getSellerListing(id) : null;
        if (!current) return;
        if (owned?.status === 'published') setListing(owned);
        else setError('Only published listings you own can be promoted.');
      } catch (cause) {
        if (!current) return;
        const { status } = sponsoredError(cause);
        setError(status === 403 || status === 404 ? 'Listing unavailable.' : 'Could not load your listing. Please try again.');
      }
    }
    void load();
    return () => { current = false; };
  }, [id]);

  if (error) return <p role="alert">{error}</p>;
  if (!listing) return <p role="status">Loading your listing…</p>;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-4">
        <Link href={`/dashboard/listings/${encodeURIComponent(id)}`} className="text-indigo-700 underline">Back to listing</Link>
        <Link href="/dashboard/promotions" className="text-indigo-700 underline">Your promotions</Link>
      </div>
      <PromoteListingFlow listing={listing} />
    </div>
  );
}

export default function PromotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const returnPath = /^[a-z0-9_-]+$/i.test(id) ? `/dashboard/listings/${id}/promote` : '';
  return <SponsoredAccess returnPath={returnPath}><OwnedPromotion key={id} id={id} /></SponsoredAccess>;
}
