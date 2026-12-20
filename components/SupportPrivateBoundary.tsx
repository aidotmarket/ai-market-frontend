"use client";
import { lazy, Suspense, useLayoutEffect } from 'react';
import {useHandoffBoundary} from '@/lib/vectoraizHandoff';
import { discardRootSellerCrashAccessOutside } from '@/lib/seller-workspace-crash-access';
import { observeListingSellerDraftRoute } from '@/lib/continuity/listing-seller-draft';
import { usePathname } from 'next/navigation';
import { PendingProfileChanges } from '@/components/PendingProfileChanges';
import { Providers } from '@/components/Providers';
import { Layout } from '@/components/Layout';
import { AllAIProvider } from '@/components/allai/AllAIContext';
import AllAIFab from '@/components/allai/AllAIFab';
import AllAIPanel from '@/components/allai/AllAIPanel';
import type { ListingReturnAdapter } from '@/components/ListingReturnBoundary';
import { ListingContinuity, type ListingAdmission } from '@/lib/continuity/listing';
import type { ListingAdmissionProvider } from '@/lib/continuity/listing-admission';

const ListingReturnBoundary = lazy(() => import('@/components/ListingReturnBoundary')
  .then(module => ({ default: module.ListingReturnBoundary })));

// Mailbox consumption has no allAI/history/analytics widgets. The normal tree
// is preserved for every other route; auth uses its existing store directly.
export function SupportPrivateBoundary({ children, listingReturnAdapter, listingAdmission, listingAdmissionProvider }: {
  children: React.ReactNode;
  listingReturnAdapter?: ListingReturnAdapter;
  listingAdmission?: ListingAdmission;
  listingAdmissionProvider?: ListingAdmissionProvider;
}) {
  useHandoffBoundary();
  const path = usePathname();
  useLayoutEffect(() => {
    discardRootSellerCrashAccessOutside(path);
    if (path) observeListingSellerDraftRoute(path, window.location.search);
  }, [path]);
  // While a restored listing document awaits its delayed reload, the inner boundary may be unmounted
  // (private mailbox) or suspended. Report committed routes from here so a departure still cancels it.
  // The disposed owner only checks the route against its engaged listing; it grants nothing.
  useLayoutEffect(() => {
    if (listingAdmissionProvider?.requiresFreshDocument?.() === true) listingAdmissionProvider.observeRoute(path);
  }, [listingAdmissionProvider, path]);
  const route = path?.replace(/\/$/, '');
  if (path === null || route === '/support/mailbox-account') return <>{children}</>;
  const dockOnDesktop = route === '/support' || route === '/pricing' || route === '/sell-data';
  return (
    <Providers>
      <AllAIProvider>
        <Layout>
          <PendingProfileChanges />
          {listingReturnAdapter
            ? <Suspense fallback={null}>
                <ListingReturnBoundary adapter={listingReturnAdapter} initialAdmission={listingAdmission}
                  initialProvider={listingAdmissionProvider}>{children}</ListingReturnBoundary>
              </Suspense>
            : listingAdmissionProvider ? <ListingContinuity.Provider value={null}>{children}</ListingContinuity.Provider> : children}
        </Layout>
        <AllAIFab />
        <AllAIPanel dockOnDesktop={dockOnDesktop} />
      </AllAIProvider>
    </Providers>
  );
}
