'use client';

import { useState } from 'react';
import SellerShareControls, { type ListingShareRequests } from './SellerShareControls';

interface ListingLiveShareCardProps {
  listingId: string;
  title?: string;
  shareRequests?: ListingShareRequests;
}

/** Celebration prompt shown once a seller's listing goes live, with 1-click X / LinkedIn sharing. */
export default function ListingLiveShareCard({ listingId, title, shareRequests }: ListingLiveShareCardProps) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <section
      aria-label="Share your live listing"
      className="space-y-3 rounded-xl border border-green-200 bg-gradient-to-br from-green-50 to-indigo-50 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-base font-semibold text-gray-900">
            <span aria-hidden="true">🎉 </span>Your listing is live — share it on X or LinkedIn
          </h4>
          <p className="mt-1 text-sm text-gray-700">
            {title ? <>Tell your network about <span className="font-medium">{title}</span>. </> : null}
            One click opens the post — your caption and tracked link are ready.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="shrink-0 rounded-md px-2 py-1 text-xs text-gray-600 hover:bg-white/70"
          aria-label="Dismiss share prompt"
        >
          Not now
        </button>
      </div>
      <SellerShareControls listingId={listingId} compact shareRequests={shareRequests} />
    </section>
  );
}
