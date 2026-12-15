import Link from 'next/link';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {publicListingPriceCopy} from '@/lib/public-listing-price';

export default function SellerListingPriceSupport() {
  const copy = publicListingPriceCopy[useAllAILocale()];
  return <> {copy.workspaceReadOnly}{' '}<Link href="/support#email-support" prefetch={false} className="underline">{copy.listingSupport}</Link></>;
}
