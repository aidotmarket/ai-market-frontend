import type { Metadata } from 'next';
import { Suspense } from 'react';
import { MarketplaceSearchExperience } from '@/components/search/MarketplaceSearchExperience';
import { redirectLegacyModelSearch, type MarketplaceSearchParams } from '@/lib/marketplaceSearchRedirect';
import AllListingsIndex from './AllListingsIndex';

export const metadata: Metadata = {
  alternates: { canonical: '/listings' },
  title: 'Browse Marketplace',
  description: 'Browse data listings on ai.market by category, format, and price, or search by topic.',
};

export default async function BrowseListingsPage({ searchParams }: { searchParams: Promise<MarketplaceSearchParams> }) {
  const params = await searchParams;
  redirectLegacyModelSearch('/listings', params);

  return <>
    <MarketplaceSearchExperience mode="browse" />
    <Suspense key={JSON.stringify([params.page, params.category])} fallback={null}>
      <AllListingsIndex params={params} />
    </Suspense>
  </>;
}
