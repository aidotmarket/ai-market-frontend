import Link from 'next/link';
import BackendListingHtml from '@/components/BackendListingHtml';
import ListingDocumentation from '@/components/listing/ListingDocumentation';
import AtAGlance from '@/components/listings/AtAGlance';
import type {ListingDocument} from '@/types/listingDocuments';
import { formatPublishedDate } from '@/lib/format';
import { buildListingSummary } from '@/lib/listingSummary';
import { resolveListingProvenance } from '@/lib/provenanceAttribution';
import type { ListingDetail, PublicSourceReference } from '@/types';

export default function PublicSourceReferencePage({ listing, reference, emitJsonLd, breadcrumbHref, documents = [] }: {
  listing: ListingDetail;
  reference: PublicSourceReference | null;
  emitJsonLd: boolean;
  breadcrumbHref: string;
  documents?: ListingDocument[];
}) {
  const description = 'summary' in listing ? listing.summary ?? undefined : listing.description;
  const provenance = resolveListingProvenance(listing, reference);
  const sourceName = provenance?.publisherName;
  const jsonld = reference && emitJsonLd && !listing.noindex ? {
    '@context': 'https://schema.org', '@type': 'Dataset',
    name: listing.title, description,
    url: `https://ai.market/listings/${listing.slug}`,
    ...(sourceName && {
      publisher: { '@type': 'Organization', name: sourceName },
      creator: { '@type': 'Organization', name: sourceName },
    }),
    license: reference.license_url, isAccessibleForFree: true,
    sameAs: reference.metadata_url,
  } : null;
  return <>
    {jsonld && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonld).replace(/</g, '\\u003c') }} />}
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
      <nav className="text-sm text-gray-500 mb-6">
        <Link href={breadcrumbHref} className="hover:text-gray-700">Listings</Link>
        <span className="mx-2">/</span><span className="text-gray-900">{listing.title}</span>
      </nav>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          <h1 className="text-3xl font-bold text-gray-900">{listing.title}</h1>
          {reference && <>
            {provenance && <span className="inline-flex rounded-full bg-green-50 px-3 py-1 text-sm font-medium text-green-900">{provenance.badgeLabel}</span>}
            <div className="flex flex-wrap gap-3 text-sm text-gray-500">
              {sourceName && <span className="font-medium text-gray-700">Source: {sourceName}</span>}
              <span>Published {listing.published_at ? formatPublishedDate(listing.published_at) : 'N/A'}</span>
              <span>{listing.view_count} views</span>
            </div>
          </>}
          <AtAGlance listingSummaryText={reference ? buildListingSummary(listing, reference) : 'Public source reference unavailable.'} />
          {reference ? <>
            <div className="prose prose-sm max-w-none">
              <BackendListingHtml description={listing.description} descriptionHtml={listing.description_html}/>
            </div>
            <ListingDocumentation documents={documents}/>
          </> : <p role="status" className="rounded-lg bg-gray-50 p-4 text-sm text-gray-700">Public source reference unavailable. The source details could not be verified.</p>}
        </div>
        {reference && <aside className="rounded-xl border border-gray-200 p-6 space-y-4 self-start">
          <p className="text-3xl font-bold text-gray-900">Free</p>
          {sourceName && <>
            <h2 className="font-semibold text-gray-900">Publisher</h2>
            <p className="text-sm text-gray-600">{sourceName}</p>
          </>}
          <p className="text-sm text-gray-600">{reference.access_kind === 'instructions'
            ? 'ai.market indexes this public source. Follow the publisher’s access instructions; ai.market does not host or relay the dataset. No purchase or checkout is required.'
            : 'ai.market indexes this public source. Access files directly from the publisher; no purchase or checkout is required.'}</p>
          <a href={reference.url} target="_blank" rel="noopener noreferrer" className="block rounded-lg bg-[#3F51B5] px-4 py-3 text-center font-medium text-white">{reference.label}</a>
          <div className="flex flex-wrap gap-4 text-sm text-[#3F51B5]">
            <a href={reference.license_url} target="_blank" rel="noopener noreferrer">License</a>
            <a href={reference.metadata_url} target="_blank" rel="noopener noreferrer">Source metadata</a>
          </div>
        </aside>}
      </div>
    </div>
  </>;
}
