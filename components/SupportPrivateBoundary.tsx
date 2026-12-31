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
import {
  getMarketplaceListingContinuity,
  peekMarketplaceListingContinuity,
} from '@/lib/continuity/listing-marketplace-continuity';
import { isListingContinuityEnabled } from '@/lib/continuity/listing-password-auth';
import { agentPagesEnabled, isAgentPage } from '@/lib/agent-pages';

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
  const route = path?.replace(/\/$/, '');
  const isPrivateMailbox = path === null || route === '/support/mailbox-account';
  const privateAgentPage = isAgentPage(path);
  const hasInjectedContinuity = Boolean(listingReturnAdapter || listingAdmission || listingAdmissionProvider);
  const continuityFlagOn = !hasInjectedContinuity && isListingContinuityEnabled();
  const defaultContinuity = typeof document === 'undefined' || !continuityFlagOn
    ? undefined
    : isPrivateMailbox || privateAgentPage
      ? peekMarketplaceListingContinuity(document)
      : getMarketplaceListingContinuity(document);
  const activeAdmissionProvider = listingAdmissionProvider ?? defaultContinuity?.admissionProvider;
  const activeReturnAdapter = listingReturnAdapter ?? (isPrivateMailbox ? undefined : defaultContinuity?.returnAdapter);
  useLayoutEffect(() => {
    discardRootSellerCrashAccessOutside(path);
    if (path) observeListingSellerDraftRoute(path, privateAgentPage ? '' : window.location.search);
  }, [path, privateAgentPage]);
  // While a restored listing document awaits its delayed reload, the inner boundary may be unmounted
  // (private mailbox) or suspended. Report committed routes from here so a departure still cancels it.
  // The disposed owner only checks the route against its engaged listing; it grants nothing.
  useLayoutEffect(() => {
    if (activeAdmissionProvider?.requiresFreshDocument?.() === true) activeAdmissionProvider.observeRoute(path);
  }, [activeAdmissionProvider, path]);
  if (isPrivateMailbox) return <>{children}</>;
  // Keep the session provider and isolate private pages from chat, history and notifications.
  if (privateAgentPage) return agentPagesEnabled() ? <Providers>{children}</Providers> : <>{children}</>;
  const dockOnDesktop = route === '/support' || route === '/pricing' || route === '/sell-data';
  return (
    <Providers>
      <AllAIProvider>
        <Layout>
          <PendingProfileChanges />
          {/* Keep the same Suspense boundary on the server, before a document owner exists. */}
          {activeReturnAdapter || continuityFlagOn
            ? <Suspense fallback={null}>
                {activeReturnAdapter
                  ? <ListingReturnBoundary adapter={activeReturnAdapter} initialAdmission={listingAdmission}
                      initialProvider={activeAdmissionProvider}>{children}</ListingReturnBoundary>
                  : <ListingContinuity.Provider value={null}>{children}</ListingContinuity.Provider>}
              </Suspense>
            : activeAdmissionProvider
              ? <ListingContinuity.Provider value={null}>{children}</ListingContinuity.Provider>
              : children}
        </Layout>
        <AllAIFab />
        <AllAIPanel dockOnDesktop={dockOnDesktop} />
      </AllAIProvider>
    </Providers>
  );
}
