import { useEffect, useRef } from 'react';
import { reportSponsoredEvent } from '@/api/sponsoredSlots';
import type { SponsoredShelfItem } from '@/types';
import { MarketplaceListingCard } from './MarketplaceListingCard';

export function SponsoredShelf({ items }: { items: SponsoredShelfItem[] }) {
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const { serve_token } of items) {
      if (seen.current.has(serve_token)) continue;
      seen.current.add(serve_token);
      void reportSponsoredEvent(serve_token, 'impression');
    }
  }, [items]);

  return (
    <section aria-label="Sponsored" className="mt-6 rounded-3xl border border-indigo-200 bg-indigo-50 p-4">
      <h2 className="mb-4 text-lg font-semibold text-slate-900">Sponsored</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {items.map(item => (
          <article key={`${item.slot_position}:${item.listing.id}`} className="flex min-w-0 flex-col gap-3 text-sm text-slate-700">
            <p className="wrap-anywhere">
              <strong className="mr-2 text-indigo-800">{item.disclosure_label}</strong>
              <span>{item.approved_public_label}</span>
              {item.approved_payer_label && item.approved_payer_label !== item.approved_public_label && (
                <span> · Paid for by {item.approved_payer_label}</span>
              )}
            </p>
            <div className="flex-1">
              <MarketplaceListingCard
                listing={item.listing}
                onClick={() => void reportSponsoredEvent(item.serve_token, 'click')}
              />
            </div>
            <details className="wrap-anywhere">
              <summary className="cursor-pointer font-medium text-indigo-800 underline">Why am I seeing this?</summary>
              <div className="mt-2 space-y-1">
                <p>Sponsored by {item.why_seeing_this.sponsor}</p>
                <p>Paid for by {item.why_seeing_this.payer}</p>
                <p>{item.why_seeing_this.basis}</p>
              </div>
            </details>
          </article>
        ))}
      </div>
    </section>
  );
}
