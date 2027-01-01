import {LISTING_HASH_COUNT_HEADER, LISTING_UUID, ListingUnavailable} from '@/lib/listing-http-status';
import CurrentDisplayFreshness from '@/components/listings/CurrentDisplayFreshness';
import { formatMarketplaceCategoryName } from '@/lib/marketplaceCategories';
import GeneratedSamplePage from './GeneratedSamplePage';
import { generatedSampleState, samplePresentation } from '@/lib/generatedSample';
import PublicSourceReferencePage from './PublicSourceReferencePage';
import { getListingAvailability } from '@/lib/listingAvailability';
import { buildListingSummary } from '@/lib/listingSummary';
import { resolveListingProvenance } from '@/lib/provenanceAttribution';
import SchemaTable from '@/components/listings/SchemaTable';
import PublisherCard from '@/components/listings/PublisherCard';
import PublicListingShareButton from '@/components/listings/PublicListingShareButton';
import {verifyCurrentListing, readPublicLicenseDisplay, CORRECTION_NOTICE} from '@/lib/publicPresentation';
import { notFound, permanentRedirect } from 'next/navigation';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { Metadata } from 'next';
import { fetchListingAccessWindowDays, fetchListingVersions, fetchPublicListingDocuments, resolveListingUUID } from '@/lib/api';
import {
  formatPrice,
  formatPublishedDate,
} from '@/lib/format';
import type { ListingDetail } from '@/types';
import BuyerAtAGlance, {BuyerSamplePreview} from '@/components/listings/BuyerAtAGlance';
import BuyButton from '@/components/BuyButton';
import ListingPurchaseAdvisory from '@/components/ListingPurchaseAdvisory';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import EnterpriseSettlementRequest from '@/components/EnterpriseSettlementRequest';
import { enterpriseSettlementDisplayable } from '@/lib/enterprise-settlement';
import { listingLocales, syntheticListingFetchOptions } from '@/lib/public-listing-read';
import ScanFindingsBadge from '@/components/listings/ScanFindingsBadge';
import BackendListingHtml from '@/components/BackendListingHtml';
import { ListingTagPills } from '@/components/listing/ListingTagPill';
import ListingDocumentation from '@/components/listing/ListingDocumentation';
import { selectListingDocumentation } from '@/lib/listingDocumentation';
import FileBreakdown from './FileBreakdown';
import type { ListingWithSamples } from './SampleFiles';
import BuyerListingDisplay from '@/components/listings/BuyerListingDisplay';
import {CurrentSampleFiles, EvaluationButton, ListingInquiry} from './CurrentSampleFiles';
import ListingLicenseDisclosure from '@/components/ListingLicenseDisclosure';
import PrePurchaseLicensor from '@/components/PrePurchaseLicensor';
import { isListingLicenseDetails } from '@/lib/listingLicense';
import { fetchListingForRequest, forwardedListing } from './listingRequest';
import { canonicalListingRedirect, listingMetaDescription, listingSeoTitle } from '@/lib/listingSeo';
import { LISTING_DETAILS_ID } from '@/lib/listing-details-anchor';
import { DISPLAY_HASH_LIMIT, readProvenanceCard } from '@/lib/provenanceCard';
import ListingTabs from './ListingTabs';
import ProvenanceRights from './ProvenanceRights';

export const dynamic = 'force-dynamic';

const DATASET_JSONLD_ENABLED = process.env.NEXT_PUBLIC_ENABLE_DATASET_JSONLD !== 'false';

interface Props {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ version?: string | string[] }>;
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
  const listing: ListingDetail | null = snapshot ?? await fetchListingForRequest(slug, userAgent).catch(error => {
    if (error instanceof ListingUnavailable) return null;
    throw error;
  });
  if (!listing) {
    return { title: 'Not Found' };
  }

  const sample = generatedSampleState(listing) !== 'ordinary' ? samplePresentation(listing) : null;
  // <= 65-char document title (layout adds " | ai.market"), shared by Open Graph,
  // Twitter and the image alt text; the seller's description cut to 160 chars.
  // Withheld (undefined) copy stays omitted.
  const title = listingSeoTitle(sample?.title ?? listing.title);
  const sourceDescription = sample ? sample.description
    : 'summary' in listing ? listing.summary ?? undefined
    : getListingAvailability(listing).kind === 'public-source-reference' ? listing.description || ''
    : listing.short_description || listing.description || '';
  const description = sourceDescription === undefined ? undefined : listingMetaDescription(sourceDescription);
  const descriptionMetadata = description === undefined ? {} : { description };
  const ogImage = listing.share_card_url || '/og/home.png';
  // J7-03: a translated read (active_locale) is its own canonical; the plain address is x-default.
  const plainUrl = `https://ai.market/listings/${listing.slug}`;
  const locales = listingLocales(listing);
  const localeUrl = (locale: string) => `${plainUrl}?${new URLSearchParams({lang: locale})}`;
  const activeLocale = typeof listing.active_locale === 'string' && locales.includes(listing.active_locale)
    ? listing.active_locale : undefined;
  const canonical = activeLocale ? localeUrl(activeLocale) : plainUrl;
  const languages = locales.length
    ? {'x-default': plainUrl, ...Object.fromEntries(locales.map(locale => [locale, localeUrl(locale)]))}
    : undefined;

  return {
    title,
    ...descriptionMetadata,
    alternates: { canonical, ...(languages ? { languages } : {}) },
    openGraph: {
      title,
      ...descriptionMetadata,
      url: canonical,
      type: 'website',
      siteName: 'ai.market',
      images: [{ url: ogImage, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      ...descriptionMetadata,
      images: [ogImage],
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

function CompanyPurchase({ title, slug }: { title: string; slug: string }) {
  const subject = encodeURIComponent(`Company purchase: ${title}`);
  const address = `https://ai.market/listings/${encodeURIComponent(slug)}`;
  const mailto = `mailto:support@ai.market?subject=${subject}&body=${encodeURIComponent(address)}`;

  return (
    <section className="mt-5 space-y-2 border-t border-gray-200 pt-4 text-sm leading-5">
      <h2 className="font-semibold text-gray-900">Buying for a company?</h2>
      <p className="text-gray-600">
        Ask us for a quote, a purchase order, tax details on your invoice or a US dollar bank transfer.
        We&apos;ll tell you what is possible for this listing.
      </p>
      <a href={mailto} className="block font-medium text-indigo-700 underline underline-offset-2">
        Ask about a company purchase
      </a>
      <Link href="/legal/acceptance-and-disputes" className="block text-gray-600 underline underline-offset-2">
        How acceptance and disputes work
      </Link>
    </section>
  );
}

function listingsBreadcrumbHref(referrer: string | null): string {
  const url = referrer ? URL.parse(referrer) : null;
  if (url?.origin === 'https://ai.market' && ['/listings', '/search', '/find-data'].includes(url.pathname)) {
    return `${url.pathname}${url.search}`;
  }
  return '/listings';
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
  const listing: ListingWithSamples | null = snapshot ?? await fetchListingForRequest(slug, userAgent).catch(failClosed);
  if (!listing) {
    notFound();
  }
  // Legacy seller-<uuid> or historical slug: send visitors and crawlers to the canonical keyword URL.
  const canonicalRedirect = canonicalListingRedirect(slug, listing.slug, requestedVersionId);
  if (canonicalRedirect) permanentRedirect(canonicalRedirect);

  const breadcrumbHref = listingsBreadcrumbHref(requestHeaders.get('referer'));
  if (generatedSampleState(listing) !== 'ordinary') {
    return <GeneratedSamplePage listing={listing} emitJsonLd={DATASET_JSONLD_ENABLED} breadcrumbHref={breadcrumbHref} />;
  }

  const documentsPromise = fetchPublicListingDocuments(listing.id);

  const availability = getListingAvailability(listing);
  if (availability.kind === 'public-source-reference') {
    return <PublicSourceReferencePage listing={listing} reference={availability.reference} documents={await documentsPromise}
      emitJsonLd={DATASET_JSONLD_ENABLED} breadcrumbHref={breadcrumbHref} />;
  }

  const hasActiveScanFindings = listing.scan_findings?.publication_state === 'PUBLISHED';
  const approved = listing.approved_presentation;
  await verifyCurrentListing(listing as unknown as Record<string, unknown>);
  const currentDisplay = readPublicLicenseDisplay(listing.license_display);
  const schemaSummary = listing.schema_summary;
  const schemaColumns = Array.isArray(schemaSummary?.columns) ? schemaSummary.columns : [];
  const rowCount = listing.row_count;
  const shouldEmitJsonLd = shouldEmitDatasetJsonLd(listing);
  const licenseDetails = isListingLicenseDetails(listing.license) ? listing.license :
    listing.license != null && typeof listing.license !== 'string' ? null : undefined;
  const publicLicenseUrl = licenseDetails && typeof listing.jsonld?.license === 'string' &&
    listing.jsonld.license.startsWith('https://ai.market/licenses/')
    ? listing.jsonld.license : null;
  const legacyLicense = typeof listing.license === 'string' ? listing.license : null;
  const pendingSellerTerms = availability.kind === 'pending-seller-terms';
  const hidePurchasePanel = availability.kind === 'unavailable' && availability.hidePurchasePanel;
  const purchaseDisabledReason = availability.kind === 'unavailable' ? availability.disabledReason :
    licenseDetails === null
      ? 'The current licence could not be verified.' : undefined;
  const {price, pricing_type: pricingType, subscription_price_monthly: monthly} = listing.pricing;
  const currency = 'currency' in listing.pricing ? listing.pricing.currency : 'USD';
  const canBuyInUsd = availability.kind === 'purchasable' && !listing.purchase_hold_reason
    && !purchaseDisabledReason && listing.availability !== 'unavailable' && currency === 'USD';
  const showCompanyPurchase = canBuyInUsd && pricingType === 'one_time' && price >= 3000
    && listing.fulfillment_type !== 'reference' && listing.availability !== 'display_only'
    && !listing.is_accessible_for_free && !('free' in listing && listing.free)
    && !('buyer_approval_required' in listing && listing.buyer_approval_required);
  const evaluationEligible = canBuyInUsd
    && (((pricingType === 'one_time' || pricingType === 'both') && price >= 3000)
      || ((pricingType === 'subscription' || pricingType === 'both') && (monthly ?? price) >= 3000));
  // Advisory placement only (default off): the server review and write decide every request.
  const showEnterpriseRequest = !pendingSellerTerms && !hidePurchasePanel && !listing.purchase_hold_reason
    && enterpriseSettlementDisplayable(listing, {
      disabledReason: purchaseDisabledReason,
      syntheticTraffic: syntheticListingFetchOptions(userAgent) !== undefined,
    });
  const atAGlanceSummary = pendingSellerTerms && listing.at_a_glance
    ? {...listing.at_a_glance, sample_availability: undefined}
    : listing.at_a_glance;
  const [documents, { versions, accessWindowDays }] = await Promise.all([
    documentsPromise,
    fetchListingVersions(listing.id).then(async versions => ({
      versions,
      // Only versioned listings show the download window (S1097).
      accessWindowDays: versions.length > 0 ? await fetchListingAccessWindowDays(listing.id, userAgent) : null,
    })),
  ]);
  // The legacy Workspace wire uses null with the live set on the approved display.
  // C4 sends an array, including an explicit empty array when the sample is hidden.
  const sampleFiles = listing.sample_files === null ? approved?.sample_files : listing.sample_files;
  const {technical, pdf} = selectListingDocumentation(documents);
  const keyFields = atAGlanceSummary?.key_fields;
  const hasSummarySchema = keyFields?.provenance !== 'absent' && Array.isArray(keyFields?.value) && keyFields.value.length > 0;
  const schemaHref = schemaColumns.length ? '#listing-schema' : hasSummarySchema ? '#listing-key-fields' : undefined;
  const documentationHref = technical ? '#technical-documentation' : pdf ? '#listing-documentation' : undefined;
  const emptyNotice = technical || pdf ? undefined
    : 'Want to check field names or whether a data dictionary is included? Use Ask a Question before you buy.';
  const hasVersionRows = versions.length > 0;
  const showVersionInventory = hasVersionRows && !pendingSellerTerms && !hidePurchasePanel;
  const provenance = resolveListingProvenance(listing);
  const showHeaderProvenance =
    provenance != null &&
    (provenance.kind === 'public_source' ||
      (listing.publisher != null && 'schema_version' in listing.publisher && listing.publisher.schema_version === 'seller-presentation-v1'));

  const card = readProvenanceCard(listing);
  const hashes = card?.platform_checked_facts.file_hashes ?? [];
  const forwardedCount = Number(requestHeaders.get(LISTING_HASH_COUNT_HEADER));
  const hashCount = snapshot && hashes.length === DISPLAY_HASH_LIMIT && Number.isSafeInteger(forwardedCount)
    ? Math.max(forwardedCount, hashes.length) : hashes.length;
  const documentation = <ListingDocumentation documents={documents}/>;
  // Always rendered: the stable target for links to the public listing details.
  const details = (
    <div id={LISTING_DETAILS_ID} tabIndex={-1} className="scroll-mt-24 focus:outline-none">
      {(!approved || approved.approved_display_html != null) && <h1 className="text-3xl font-bold text-gray-900 mb-2">{listing.title}</h1>}
      <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
        {showHeaderProvenance && provenance && (
          <>
            <span className="font-medium text-gray-700">
              {provenance.kind === 'public_source' ? `Source: ${provenance.publisherName}` : `By ${provenance.publisherName}`}
            </span>
            {provenance.badgeLabel && <span>{provenance.badgeLabel}</span>}
            <span>&middot;</span>
          </>
        )}
        <span>Published {listing.published_at ? formatPublishedDate(listing.published_at) : 'N/A'}</span>
        <span>&middot;</span>
        <span>{listing.view_count} views</span>
        <span>&middot;</span>
        <span>{listing.inquiry_count} inquiries</span>
        {/* Unlisted and paused listings are noindex; only discoverable listings offer sharing. */}
        {!listing.noindex && <PublicListingShareButton url={`https://ai.market/listings/${encodeURIComponent(listing.slug)}`} title={listing.title} />}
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

  );
  const overview = <>
    {!card && details}
    <BuyerAtAGlance licenseDisplay={currentDisplay} slug={listing.slug} listingId={listing.id} initialSummary={atAGlanceSummary}
      listingSummaryText={buildListingSummary(listing) || 'Listing summary unavailable.'}
      includeSample={false} hideSampleAvailability={pendingSellerTerms} />

    {approved ? <>
      {approved.approved_display_html != null && (
        <div className="prose prose-sm max-w-none">
          <BackendListingHtml description={listing.description} descriptionHtml={approved.approved_display_html} />
        </div>
      )}
    </> : <>
    {/* Description uses the validated backend render. */}
    <div className="prose prose-sm max-w-none">
      <BackendListingHtml description={listing.description} descriptionHtml={listing.description_html}/>
    </div>

    </>}
    {!card && documentation}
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
      <ListingTagPills tags={listing.tags} className="bg-[#E8EAF6] px-3 py-1 text-sm text-[#3F51B5]" />
    </div>

    </>}
    {approved && <>
      <ScanFindingsBadge scanFindings={listing.scan_findings ?? null} />
      {!hasActiveScanFindings && <p className="text-sm text-gray-600">The seller can request a verified scan of this data.</p>}
      {listing.verification_scope != null && <p className="text-sm text-gray-600">{listing.verification_scope}</p>}
      {!showVersionInventory && <FileBreakdown groups={listing.file_breakdown} />}
    </>}
  </>;
  const unavailableNotice = <p role="status" className="rounded-lg bg-gray-50 p-4 text-sm text-gray-700">
    {listing.purchase_hold_reason === 'workspace_sales_paused' ? 'The seller has paused new sales. Existing buyers can access their purchase from their orders.' : 'This listing is temporarily unavailable for new purchases. Please try again later.'}
  </p>;
  const pendingNotice = pendingSellerTerms && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
    <p className="font-medium">Not yet available to buy. The seller needs to accept the current terms.</p>
  </div>;
  const purchaseNotices = <>
    {licenseDetails && !pendingSellerTerms && <PrePurchaseLicensor />}
    {licenseDetails && (pendingSellerTerms || hidePurchasePanel) && <ListingLicenseDisclosure license={licenseDetails} listingId={listing.id} />}
  </>;
  const licence = <>
    {publicLicenseUrl && <Link href={publicLicenseUrl} className={`inline-flex rounded-full px-3 py-1 text-sm font-medium ${licenseDetails?.code === 'standard' ? 'bg-green-50 text-green-900' : 'bg-amber-50 text-amber-950'}`}>
      {licenseDetails?.code === 'standard' ? 'ai.market standard terms' : "Seller's own licence"}
    </Link>}
    {!card && purchaseNotices}
    {!card && pendingNotice}
    {listing.license_provenance && <p className="text-sm text-gray-600">seller previously indicated: {listing.license_provenance}</p>}
  </>;
  const samples = <>
    {!pendingSellerTerms && <CurrentSampleFiles />}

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
  </>;
  const legacyLicence = legacyLicense && <div className="rounded-xl border border-gray-200 p-6 space-y-4">
    <h3 className="font-semibold text-gray-900">License</h3>
    <div className="space-y-3">
      <div className="flex justify-between items-center gap-4">
        <span className="text-sm text-gray-600">License</span>
        <span className="text-sm font-medium text-gray-900 text-right">{legacyLicense}</span>
      </div>
    </div>
  </div>;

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
        <Link href={breadcrumbHref} className="hover:text-gray-700">
          Listings
        </Link>
        <span className="mx-2">/</span>
        <span className="text-gray-900">{listing.title}</span>
      </nav>

      <BuyerListingDisplay key={listing.id} slug={listing.slug} initialSummary={atAGlanceSummary} licenseDisplay={currentDisplay}
        evaluationEligible={evaluationEligible} sampleFiles={pendingSellerTerms ? undefined : sampleFiles}>
      <div className="group/listing grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Main Content */}
        <div className="min-w-0 lg:col-span-2 space-y-8">
          {card ? <>
            {details}
            {hidePurchasePanel && unavailableNotice}
            {pendingNotice}
            {purchaseNotices}
            <ListingTabs
              overview={overview}
              samples={<>{samples}{documentation}</>}
              licence={<>
                <h2 className="text-lg font-semibold wrap-anywhere">
                  {card.model_weight_and_commercial_rights.license_code} · Version {card.model_weight_and_commercial_rights.license_version}
                </h2>
                {licence}{legacyLicence}
              </>}
              provenance={<ProvenanceRights listingId={listing.id} slug={listing.slug} hashCount={hashCount} card={{
                source_and_creation: card.source_and_creation,
                privacy_and_consent: card.privacy_and_consent,
                model_weight_and_commercial_rights: card.model_weight_and_commercial_rights,
                freshness_and_exposure: card.freshness_and_exposure,
                seller_declaration: {
                  attested_at: card.seller_declaration.attested_at,
                  rights_assurance_label: card.seller_declaration.rights_assurance_label,
                  seller_notes: card.seller_declaration.seller_notes,
                },
                platform_checked_facts: { ...card.platform_checked_facts, file_hashes: hashes.slice(0, DISPLAY_HASH_LIMIT) },
                completeness_state: card.completeness_state,
                enterprise_procurement_ready: card.enterprise_procurement_ready,
              }} />}
            />
          </> : <>{overview}{licence}{samples}</>}
        </div>

        {/* Sidebar */}
        <div className="min-w-0 space-y-6">
          <ListingInquiry
            listingId={listing.id}
            listingSlug={listing.slug}
            listingTitle={listing.title}
            schemaHref={schemaHref}
            documentationHref={documentationHref}
            showSample={!pendingSellerTerms}
          />

          {/* Price card */}
          <div className="rounded-xl border border-gray-200 p-6">
            <ListingPurchaseAdvisory
              price={listing.pricing.price}
              scanFindings={listing.scan_findings ?? null}
            />
            <p className="text-3xl font-bold text-gray-900 mb-1">{formatPrice(listing.pricing.price)}</p>
            {/* Retained purchase controls can show ownership and recover an accepted checkout. */}
            {pendingSellerTerms ? null : hidePurchasePanel ? !card && unavailableNotice : hasVersionRows ? (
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
            {evaluationEligible && <EvaluationButton />}
            {showEnterpriseRequest && <EnterpriseSettlementRequest listingId={listing.id} slug={listing.slug} />}
            {showCompanyPurchase && <CompanyPurchase title={listing.title} slug={listing.slug} />}
          </div>

          {/* Legacy license */}
          {!card && legacyLicence}

          {/* Publisher card */}
          <PublisherCard publisher={listing.publisher} />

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
      </BuyerListingDisplay>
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
