import type { Metadata } from 'next';
import { MarketplaceSearchExperience } from '@/components/search/MarketplaceSearchExperience';
import { redirectLegacyModelSearch, type MarketplaceSearchParams } from '@/lib/marketplaceSearchRedirect';
import AllListingsIndex, { loadAllListingsIndex } from './AllListingsIndex';

export const metadata: Metadata = {
  alternates: { canonical: '/listings' },
  title: 'Browse Marketplace',
  description: 'Browse data listings on ai.market by category, format, and price, or search by topic.',
};

export const dynamic = 'force-dynamic';

export default async function BrowseListingsPage({ searchParams }: { searchParams: Promise<MarketplaceSearchParams> }) {
  const params = await searchParams;
  redirectLegacyModelSearch('/listings', params);
  const index = await loadAllListingsIndex(params);

  return <>
    <MarketplaceSearchExperience mode="browse" />
    <AllListingsIndex data={index} />
  </>;
}
