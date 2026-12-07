import {readEstatePresentation, type EstatePublicPresentation} from '@/api/listingAuthority';
import {EstateCardView} from '@/components/seller-workspace/EstateAuthorityReview';
import {EstateSampleLink} from './SampleFiles';
import ReactMarkdown from 'react-markdown';
import {LISTING_DATA_HEADER, LISTING_UUID, ListingUnavailable} from '@/lib/listing-http-status';
import CurrentDisplayFreshness from '@/components/listings/CurrentDisplayFreshness';
import { formatMarketplaceCategoryName } from '@/lib/marketplaceCategories';
import GeneratedSamplePage from './GeneratedSamplePage';
import { generatedSampleState, samplePresentation } from '@/lib/generatedSample';
import PublicSourceReferencePage, { isPublicSourceReference } from './PublicSourceReferencePage';
import SchemaTable from '@/components/listings/SchemaTable';
import PublisherCard from '@/components/listings/PublisherCard';
import {verifyCurrentListing, readPublicLicenseDisplay, CORRECTION_KIND, CORRECTION_TITLE, CORRECTION_NOTICE} from '@/lib/publicPresentation';
import { notFound, permanentRedirect } from 'next/navigation';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { Metadata } from 'next';
import { fetchListingAccessWindowDays, fetchListingVersions, fetchPublicListingDocuments, fetchPublicListing, resolveListingUUID } from '@/lib/api';
import {
  formatPrice,
  formatPublishedDate,
} from '@/lib/format';
import type { ListingDetail } from '@/types';
import BuyerAtAGlance, {BuyerSamplePreview} from '@/components/listings/BuyerAtAGlance';
import BuyButton from '@/components/BuyButton';
import ListingPurchaseAdvisory from '@/components/ListingPurchaseAdvisory';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import UsdcLargePurchaseRequest from '@/components/UsdcLargePurchaseRequest';
import InquiryWidget from '@/components/InquiryWidget';
import ScanFindingsBadge from '@/components/listings/ScanFindingsBadge';
import BackendListingHtml from '@/components/BackendListingHtml';
import ListingDocumentation from '@/components/listing/ListingDocumentation';
import { selectListingDocumentation } from '@/lib/listingDocumentation';
import FileBreakdown from './FileBreakdown';
import SampleFiles, { type ListingWithSamples } from './SampleFiles';
import ListingLicenseDisclosure from '@/components/ListingLicenseDisclosure';
import PrePurchaseLicensor from '@/components/PrePurchaseLicensor';
import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import { isListingLicenseDetails, readEstateLicenseDetails } from '@/lib/listingLicense';

export const dynamic = 'force-dynamic';

const DATASET_JSONLD_ENABLED = process.env.NEXT_PUBLIC_ENABLE_DATASET_JSONLD !== 'false';

interface Props {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ version?: string | string[] }>;
}

function forwardedListing(requestHeaders: Headers) {
  const snapshot = requestHeaders.get(LISTING_DATA_HEADER);
  return snapshot === null ? undefined : JSON.parse(decodeURIComponent(snapshot));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;

  const requestHeaders = await headers();
  if (LISTING_UUID.test(slug)) {
    return { title: 'Redirecting...' };
  }


  const userAgent = requestHeaders.get('user-agent');
  const snapshot = forwardedListing(requestHeaders);
  if (snapshot) await verifyCurrentListing(snapshot);
  const listing: ListingDetail | null = snapshot ?? await fetchPublicListing(slug, userAgent).catch(error => {
    if (error instanceof ListingUnavailable) return null;
    throw error;
  });
  if (!listing) {
    return { title: 'Not Found' };
  }

  const estate = readEstatePresentation(listing);
  if (estate) return {
    title: estate.public_fields.title,
    description: estate.public_fields.description.slice(0, 200),
    alternates: {canonical: `https://ai.market/listings/${estate.slug}`},
  };

  const sample = generatedSampleState(listing) !== 'ordinary' ? samplePresentation(listing) : null;
  const title = sample?.title ?? listing.title;
  const description = sample ? sample.description
    : 'summary' in listing ? listing.summary ?? undefined
    : isPublicSourceReference(listing) ? listing.description?.slice(0, 200) || ''
    : listing.short_description || listing.description?.slice(0, 200) || '';
  const descriptionMetadata = description === undefined ? {} : { description };

  return {
    title,
    ...descriptionMetadata,
    alternates: { canonical: `https://ai.market/listings/${listing.slug}` },
    openGraph: {
      title,
      ...descriptionMetadata,
      url: `https://ai.market/listings/${listing.slug}`,
      type: 'website',
      siteName: 'ai.market',
    },
    twitter: {
      card: 'summary_large_image',
      title,
      ...descriptionMetadata,
    },
    robots:
      listing.noindex
        ? { index: false, follow: false }
        : undefined,
  };
}

function failClosed(error: unknown): never {
  if (error instanceof ListingUnavailable) notFound();
  throw error;
}

export default async function ListingDetailPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const version = (await searchParams)?.version;
  const requestedVersionId = (Array.isArray(version) ? version[0] : version) ?? null;

  const requestHeaders = await headers();
  const snapshot = forwardedListing(requestHeaders);

  // UUID redirect: resolve UUID → slug, 308 redirect
  if (LISTING_UUID.test(slug)) {
    const resolved = snapshot ?? await resolveListingUUID(slug).catch(failClosed);
    if (resolved?.slug) {
      const query = requestedVersionId === null ? '' : `?${new URLSearchParams({version: requestedVersionId})}`;
      permanentRedirect(`/listings/${resolved.slug}${query}`);
    }
    notFound();
  }

  const userAgent = requestHeaders.get('user-agent');
  if (snapshot) await verifyCurrentListing(snapshot);
  const listing: ListingWithSamples | null = snapshot ?? await fetchPublicListing(slug, userAgent).catch(failClosed);
  if (!listing) {
    notFound();
  }

  const estate = readEstatePresentation(listing);
  if (estate) return <EstatePublicListing projection={estate} />;
  if (generatedSampleState(listing) !== 'ordinary') {
    return <GeneratedSamplePage listing={listing} emitJsonLd={DATASET_JSONLD_ENABLED} />;
  }

  const documentsPromise = fetchPublicListingDocuments(listing.id);

  if (isPublicSourceReference(listing)) {
    return <PublicSourceReferencePage listing={listing} documents={await documentsPromise} emitJsonLd={DATASET_JSONLD_ENABLED} />;
  }

  const hasActiveScanFindings = listing.scan_findings?.publication_state === 'PUBLISHED';
  const approved = listing.approved_presentation;
  await verifyCurrentListing(listing as unknown as Record<string, unknown>);
  const corrected = approved?.presentation_kind === CORRECTION_KIND;
  const currentDisplay = readPublicLicenseDisplay(listing.license_display);
  const schemaSummary = listing.schema_summary;
  const schemaColumns = Array.isArray(schemaSummary?.columns) ? schemaSummary.columns : [];
  const rowCount = listing.row_count;
  const shouldEmitJsonLd = shouldEmitDatasetJsonLd(listing);
  const licenseDetails = isListingLicenseDetails(listing.license) ? listing.license : undefined;
  const publicLicenseUrl = licenseDetails && typeof listing.jsonld?.license === 'string' &&
    listing.jsonld.license.startsWith('https://ai.market/licenses/')
    ? listing.jsonld.license : null;
  const legacyLicense = typeof listing.license === 'string' ? listing.license : null;
  const pendingSellerTerms = listing.license_status === 'pending_seller_terms';
  // This explicit hold applies only to new purchases, not existing orders or checkout recovery.
  const purchaseDisabledReason = listing.purchase_hold_reason === 'listing_publication_unavailable'
    ? 'This listing is currently unavailable for new purchases.'
    : undefined;
  const atAGlanceSummary = pendingSellerTerms && listing.at_a_glance
    ? {...listing.at_a_glance, sample_availability: undefined}
    : listing.at_a_glance;
  const [documents, versions] = await Promise.all([documentsPromise, fetchListingVersions(listing.id)]);
  const sampleFiles = listing.sample_files ?? approved?.sample_files;
  const {technical, pdf} = selectListingDocumentation(documents);
  const keyFields = atAGlanceSummary?.key_fields;
  const hasSummarySchema = keyFields?.provenance !== 'absent' && Array.isArray(keyFields?.value) && keyFields.value.length > 0;
  const schemaHref = schemaColumns.length ? '#listing-schema' : hasSummarySchema ? '#listing-key-fields' : undefined;
  const documentationHref = technical ? '#technical-documentation' : pdf ? '#listing-documentation' : undefined;
  const hasPublicSampleFiles = !pendingSellerTerms && sampleFiles?.some((file) => file.state === 'available');
  const emptyNotice = technical || pdf || hasPublicSampleFiles ? undefined
    : 'Want to check field names or whether a data dictionary is included? Use Ask a Question before you buy.';
  const hasVersionRows = versions.length > 0;
  const showVersionInventory = hasVersionRows && !pendingSellerTerms && !(approved && !listing.purchasable);
  // S1097: legacy listings omit the pre-purchase download-window line pending
  // Max's R5.1h-vs-parity adjudication.
  const accessWindowDays = hasVersionRows
    ? await fetchListingAccessWindowDays(listing.id, userAgent)
    : null;

  return (
    <CurrentDisplayFreshness observedAt={Date.now()}>
      {currentDisplay && <meta name="ai-market:licence-display-provenance" content={CORRECTION_NOTICE} data-correction-digest={currentDisplay.correction_digest} />}
      {shouldEmitJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(listing.jsonld) }}
        />
      )}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
      {/* Breadcrumb */}
      <nav className="text-sm text-gray-500 mb-6">
        <Link href="/listings" className="hover:text-gray-700">
          Listings
        </Link>
        <span className="mx-2">/</span>
        <span className="text-gray-900">{listing.title}</span>
      </nav>

      <div className="group/listing grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-8">
          <div>
            {(!approved || approved.approved_display_html != null) && <h1 className="text-3xl font-bold text-gray-900 mb-2">{listing.title}</h1>}
            <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
              <span>Published {listing.published_at ? formatPublishedDate(listing.published_at) : 'N/A'}</span>
              <span>&middot;</span>
              <span>{listing.view_count} views</span>
              <span>&middot;</span>
              <span>{listing.inquiry_count} inquiries</span>
            </div>
            {(schemaHref || documentationHref) && (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-indigo-700">
                {schemaHref && <a href={schemaHref} className="underline">View field names and types</a>}
                {documentationHref && <a href={documentationHref} className="underline">
                  {technical ? 'Read public technical documentation' : 'Find the public data sheet'}
                </a>}
              </div>
            )}
          </div>

          <BuyerAtAGlance licenseDisplay={currentDisplay} slug={listing.slug} listingId={listing.id} initialSummary={atAGlanceSummary} includeSample={false} hideSampleAvailability={pendingSellerTerms} />

          {approved ? <>
            {approved.approved_display_html != null ? <>
              <div className="prose prose-sm max-w-none">
                <BackendListingHtml description={listing.description} descriptionHtml={approved.approved_display_html} />
              </div>
              <details>
                <summary className="cursor-pointer text-sm text-gray-700">Original seller-approved version</summary>
                <ApprovedListingPreview title={corrected ? CORRECTION_TITLE : 'Seller-approved listing'} html={approved.rendered_html} />
              </details>
            </> : <>
              {!corrected && <p className="text-sm text-gray-700">Original seller-approved listing evidence</p>}
              <ApprovedListingPreview title={corrected ? CORRECTION_TITLE : 'Seller-approved listing'} html={approved.rendered_html} />
            </>}
          </> : <>
          {/* Description uses the validated backend render. */}
          <div className="prose prose-sm max-w-none">
            <BackendListingHtml description={listing.description} descriptionHtml={listing.description_html}/>
          </div>


          </>}
          <ListingDocumentation documents={documents}/>
          {!approved && <>
          <ScanFindingsBadge scanFindings={listing.scan_findings ?? null} />
          {!hasActiveScanFindings && <p className="text-sm text-gray-600">The seller can request a verified scan of this data.</p>}
          {listing.verification_scope != null && <p className="text-sm text-gray-600">{listing.verification_scope}</p>}
          {!showVersionInventory && <FileBreakdown groups={listing.file_breakdown} />}

          </>}
          {(!approved || approved.approved_display_html != null) && <>
          {/* Tags */}
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex items-center rounded-full bg-gray-100 px-3 py-1 text-sm font-medium text-gray-700">
              {formatMarketplaceCategoryName(listing.category)}
            </span>
            {listing.secondary_categories?.map((cat) => (
              <span
                key={cat}
                className="inline-flex items-center rounded-full bg-gray-50 px-3 py-1 text-sm text-gray-600"
              >
                {formatMarketplaceCategoryName(cat)}
              </span>
            ))}
            {listing.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center rounded-full bg-[#E8EAF6] px-3 py-1 text-sm text-[#3F51B5]"
              >
                {tag}
              </span>
            ))}
          </div>

          </>}
          {approved && <>
            <ScanFindingsBadge scanFindings={listing.scan_findings ?? null} />
            {!hasActiveScanFindings && <p className="text-sm text-gray-600">The seller can request a verified scan of this data.</p>}
            {listing.verification_scope != null && <p className="text-sm text-gray-600">{listing.verification_scope}</p>}
            {!showVersionInventory && <FileBreakdown groups={listing.file_breakdown} />}
          </>}

          {publicLicenseUrl && <Link href={publicLicenseUrl} className={`inline-flex rounded-full px-3 py-1 text-sm font-medium ${licenseDetails?.code === 'standard' ? 'bg-green-50 text-green-900' : 'bg-amber-50 text-amber-950'}`}>
            {licenseDetails?.code === 'standard' ? 'ai.market standard terms' : "Seller's own licence"}
          </Link>}
          {licenseDetails && !pendingSellerTerms && <PrePurchaseLicensor />}
          {licenseDetails && (pendingSellerTerms || approved && !listing.purchasable) && <ListingLicenseDisclosure license={licenseDetails} />}
          {pendingSellerTerms && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <p className="font-medium">Not yet available to buy. The seller needs to accept the current terms.</p>
          </div>}
          {listing.license_provenance && <p className="text-sm text-gray-600">seller previously indicated: {listing.license_provenance}</p>}

          {!pendingSellerTerms && <SampleFiles files={sampleFiles} />}

          {/* Schema Info */}
          {(rowCount != null || schemaColumns.length > 0) && (
            <div id={schemaColumns.length ? 'listing-schema' : undefined} className="scroll-mt-24">
              <h2 className="text-lg font-semibold mb-3">Schema Information</h2>
              {rowCount != null && (
                <p className="text-sm text-gray-500 mb-3">{rowCount.toLocaleString()} rows</p>
              )}
              {schemaSummary && schemaColumns.length > 0 && (
                <SchemaTable columns={schemaColumns.map(name => ({name, type: schemaSummary.sample_types?.[name] ?? ' - '}))} />
              )}
            </div>
          )}

          {pendingSellerTerms
            ? emptyNotice && <p className="text-sm text-gray-600">{emptyNotice}</p>
            : <BuyerSamplePreview slug={listing.slug} listingId={listing.id} emptyNotice={emptyNotice} />}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Price card */}
          <div className="rounded-xl border border-gray-200 p-6">
            <p className="text-3xl font-bold text-gray-900 mb-1">{formatPrice(listing.pricing.price)}</p>
            <ListingPurchaseAdvisory
              price={listing.pricing.price}
              scanFindings={listing.scan_findings ?? null}
            />
            {/* Ownership replaces active purchase controls only; terms/hold states mount no BuyButton. */}
            {pendingSellerTerms ? null : approved && !listing.purchasable ? <p role="status" className="rounded-lg bg-gray-50 p-4 text-sm text-gray-700">
              {listing.purchase_hold_reason === 'workspace_sales_paused' ? 'The seller has paused new sales. Existing buyers can access their purchase from their orders.' : 'This listing is temporarily unavailable for new purchases. Please try again later.'}
            </p> : hasVersionRows ? (
              <ListingPurchasePanel
                listingId={listing.id}
                slug={listing.slug}
                price={listing.pricing.price}
                pricingType={listing.pricing.pricing_type}
                versions={versions}
                accessWindowDays={accessWindowDays}
                license={legacyLicense}
                licenseDetails={licenseDetails}
                dataFormat={listing.data_format}
                fulfillmentType={listing.fulfillment_type}
                disabledReason={purchaseDisabledReason}
                initialVersionId={requestedVersionId}
                fileBreakdown={listing.file_breakdown}
              />
            ) : (
              <BuyButton
                listingId={listing.id}
                slug={listing.slug}
                price={listing.pricing.price}
                pricingType={listing.pricing.pricing_type}
                license={legacyLicense}
                licenseDetails={licenseDetails}
                dataFormat={listing.data_format}
                fulfillmentType={listing.fulfillment_type}
                disabledReason={purchaseDisabledReason}
              />
            )}
            {!pendingSellerTerms && !(approved && !listing.purchasable) && !listing.purchase_hold_reason && (
              <UsdcLargePurchaseRequest
                listingId={listing.id}
                slug={listing.slug}
                title={listing.title}
                pricing={listing.pricing}
              />
            )}
          </div>

          {/* Legacy license */}
          {legacyLicense && <div className="rounded-xl border border-gray-200 p-6 space-y-4">
            <h3 className="font-semibold text-gray-900">License</h3>
            <div className="space-y-3">
              <div className="flex justify-between items-center gap-4">
                <span className="text-sm text-gray-600">License</span>
                <span className="text-sm font-medium text-gray-900 text-right">{legacyLicense}</span>
              </div>
            </div>
          </div>}

          {/* Publisher card */}
          <PublisherCard publisher={listing.publisher} />

          {/* Inquiry Widget */}
          <InquiryWidget
            listingId={listing.id}
            listingSlug={listing.slug}
            listingTitle={listing.title}
            schemaHref={schemaHref}
            documentationHref={documentationHref}
            sampleHref={hasPublicSampleFiles ? '#listing-sample-files' : pendingSellerTerms ? undefined : '#listing-sample-preview'}
          />

          {/* Non-custodial trust strip */}
          <div className="rounded-xl bg-green-50 border border-green-200 p-4">
            <div className="flex items-start gap-2">
              <svg className="h-5 w-5 text-green-600 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              <div>
                <p className="text-sm font-medium text-green-800">Non-Custodial</p>
                <p className="text-xs text-green-700 mt-0.5">
                  Purchased files go directly from seller to buyer. We can store and show a public sample only when the seller chooses to publish it.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    </CurrentDisplayFreshness>
  );
}

function safeJsonLdStringify(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function shouldEmitDatasetJsonLd(listing: ListingDetail): listing is ListingDetail & {
  jsonld: Record<string, unknown>;
} {
  return (
    DATASET_JSONLD_ENABLED &&
    !listing.noindex &&
    listing.jsonld?.['@type'] === 'Dataset'
  );
}

function EstatePublicListing({projection}: {projection: EstatePublicPresentation}) {
  const {id, slug, public_fields: fields} = projection;
  const sample = fields.sample_decision === 'standalone' && (fields.sample_name === 'sample.txt' || fields.sample_name === 'sample.csv')
    ? fields.sample_name : null;
  const price = Number(fields.price);
  const licenseDetails = readEstateLicenseDetails(fields.license_terms);
  const licenseUnverified = fields.license_terms != null && !licenseDetails;
  return <main className="mx-auto max-w-5xl space-y-6 p-6">
    <Link href="/listings" className="underline">Listings</Link>
    <h1 className="text-3xl font-semibold">{fields.title}</h1>
    <ReactMarkdown disallowedElements={['img']}>{fields.description}</ReactMarkdown>
    <EstateCardView fields={fields} />
    {sample && <EstateSampleLink listingId={id} name={sample}/>}
    <section aria-label="Purchase this listing" className="space-y-3 rounded border p-4">
      <p>{formatPrice(price)}</p>
      {fields.buyer_approval_required === true && <p>The seller reviews purchase requests.</p>}
      <BuyButton listingId={id} slug={slug} price={price} pricingType="one_time"
        license={typeof fields.license === 'string' ? fields.license : null} licenseDetails={licenseDetails} dataFormat="zip"
        disabledReason={licenseUnverified ? 'We could not verify the licence terms for this purchase. Refresh the listing to try again.' : undefined}
        fulfillmentType="data" downloadDescription="estate.zip" collapseLicenseDetails />
      {licenseUnverified && <a className="underline" href={`/listings/${encodeURIComponent(slug)}`}>Refresh listing</a>}
    </section>
  </main>;
}
