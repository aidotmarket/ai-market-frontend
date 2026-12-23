import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { MarketplaceSearchExperience } from '@/components/search/MarketplaceSearchExperience';
import { catalogCurationV2Enabled } from '@/lib/marketplaceListings';
import { redirectLegacyModelSearch, type MarketplaceSearchParams } from '@/lib/marketplaceSearchRedirect';
import AllListingsIndex from './AllListingsIndex';

export const metadata: Metadata = {
  alternates: { canonical: '/listings' },
  title: 'Browse Marketplace',
  description: 'Browse data listings on ai.market by category, format, and price, or search by topic.',
};

const interactiveParams = [
  'q', 'data_type', 'listing_language', 'min_price', 'max_price',
  'per_page', 'offset', 'cursor',
];

export default async function BrowseListingsPage({ searchParams }: { searchParams: Promise<MarketplaceSearchParams> }) {
  const params = await searchParams;
  redirectLegacyModelSearch('/listings', params);

  // The directory has its own pagination. Keep interactive filters and
  // legacy continuation URLs on interactive browse.
  const needsInteractiveSort = params.sort && !catalogCurationV2Enabled();
  if (params.page === undefined || needsInteractiveSort || interactiveParams.some(key => params[key])) {
    return <>
      <MarketplaceSearchExperience mode="browse" />
      <div className="mx-auto max-w-7xl px-4 py-6 text-sm sm:px-6 lg:px-8">
        <Link href="/listings?page=1" prefetch={false} className="text-slate-600 underline">All listings</Link>
      </div>
    </>;
  }

  return <>
    <header className="mx-auto max-w-7xl space-y-3 px-4 pt-8 sm:px-6 lg:px-8">
      <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Browse Marketplace</h1>
      <Link href="/listings" className="text-sm text-slate-600 underline">Browse with filters</Link>
    </header>
    <Suspense key={JSON.stringify(params)} fallback={null}>
      <AllListingsIndex params={params} />
    </Suspense>
  </>;
}
