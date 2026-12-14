'use client';

import { createContext, useCallback, useContext, useReducer, useState, type ReactNode } from 'react';
import { directCheckoutRefusalMessages } from '@/lib/checkout-domain';
import { createListingReturnGuard } from '@/lib/listing-return-guard';
import { useAuthStore } from '@/store/auth';

type ListingReturnGuard = ReturnType<typeof createListingReturnGuard>;
const ListingReturnContext = createContext<ListingReturnGuard | null>(null);

export function useListingReturnGuard() {
  return useContext(ListingReturnContext);
}

export default function ListingReturnOwner({ children }: { children: ReactNode }) {
  const [guard] = useState(createListingReturnGuard);
  const [, refresh] = useReducer((revision: number) => revision + 1, 0);
  const requireReturn = useCallback((buyerId: string, listingId: string) => {
    if (guard.isReturnRequired(buyerId, listingId)) return;
    guard.requireReturn(buyerId, listingId);
    refresh();
  }, [guard]);

  return <ListingReturnContext.Provider value={{ isReturnRequired: guard.isReturnRequired, requireReturn }}>
    {children}
  </ListingReturnContext.Provider>;
}

export function ListingReviewNotice({ slug, children }: { slug: string; children?: ReactNode }) {
  return <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
    <p>{directCheckoutRefusalMessages.CHECKOUT_REVIEW_REQUIRED}</p>
    <a href={`/listings/${encodeURIComponent(slug)}`} className="mt-2 inline-block font-medium underline">Review the current listing</a>
    {children}
  </div>;
}

export function OutstandingListingReview({ listingId, slug }: { listingId: string; slug: string }) {
  const guard = useListingReturnGuard();
  const { user, isAuthenticated, hydrated, isLoading } = useAuthStore();
  return hydrated && !isLoading && isAuthenticated && user && guard?.isReturnRequired(user.id, listingId)
    ? <ListingReviewNotice slug={slug} />
    : null;
}
