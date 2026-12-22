'use client';

import { useRef, useState } from 'react';
import SellerShareControls from './SellerShareControls';

interface ListingLiveShareCardProps {
  listingId: string;
  title?: string;
  onDismiss: () => void;
}

/** Prompt shown right after a seller publishes a listing, with 1-click X / LinkedIn sharing. */
export default function ListingLiveShareCard({ listingId, title, onDismiss }: ListingLiveShareCardProps) {
  const card = useRef<HTMLElement>(null);
  const [unavailable, setUnavailable] = useState(false);

  function dismiss() {
    // The card is removed with the focused button; continue from the next control.
    const next = card.current?.nextElementSibling;
    onDismiss();
    if (next instanceof HTMLElement) next.focus();
  }

  function hide(hadFocus: boolean) {
    // Sharing turned out to be unavailable: an offer to share would be untrue, so the card goes.
    const next = card.current?.nextElementSibling;
    setUnavailable(true);
    if (hadFocus && next instanceof HTMLElement) next.focus();
  }

  if (unavailable) return null;

  return (
    <section
      ref={card}
      aria-label="Share your live listing"
      className="space-y-3 rounded-xl border border-green-200 bg-gradient-to-br from-green-50 to-indigo-50 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-base font-semibold text-gray-900">
            Your listing is live. Share it on X or LinkedIn.
          </h4>
          <p className="mt-1 text-sm text-gray-700">
            {title ? <>Tell your network about <span className="font-medium">{title}</span>. </> : null}
            Each button opens a new post with a link to your listing. For LinkedIn, we copy your caption for you to paste, or show it here for you to copy.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="min-h-11 shrink-0 rounded-md px-3 text-sm text-gray-600 hover:bg-white/70"
        >
          Not now
        </button>
      </div>
      <SellerShareControls listingId={listingId} compact prefetch onUnavailable={hide} />
    </section>
  );
}
