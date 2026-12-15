import Link from 'next/link';
import type { FallbackDestinations } from '@/lib/anonymous-allai-fallback';
import { anonymousAllAIResources, type AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';

export function AllAIFallback({ destinations, locale }: {
  destinations: FallbackDestinations;
  locale: AnonymousAllAILocale;
}) {
  const { recoveryLinks, homepageFallbackGuidance } = anonymousAllAIResources(locale);
  const { search, request } = destinations;
  return (
    <>
      {homepageFallbackGuidance}
      <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
        {search && <Link href={search} className="underline">{recoveryLinks.searchListings}</Link>}
        {request && <Link href={request} className="underline">{recoveryLinks.postRequest}</Link>}
      </span>
    </>
  );
}
