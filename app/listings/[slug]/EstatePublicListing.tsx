import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import type {EstatePublicPresentation} from '@/api/listingAuthority';
import BuyButton from '@/components/BuyButton';
import {EstateCardView} from '@/components/seller-workspace/EstateAuthorityReview';
import {formatPrice} from '@/lib/format';
import {readEstateLicenseDetails} from '@/lib/listingLicense';
import {EstateSampleLink} from './SampleFiles';

export default function EstatePublicListing({projection, breadcrumbHref}: {projection: EstatePublicPresentation; breadcrumbHref: string}) {
  const {id, slug, public_fields: fields} = projection;
  const sample = fields.sample_decision === 'standalone' && (fields.sample_name === 'sample.txt' || fields.sample_name === 'sample.csv')
    ? fields.sample_name : null;
  const price = Number(fields.price);
  const licenseDetails = readEstateLicenseDetails(fields.license_terms);
  const licenseUnverified = fields.license_terms != null && !licenseDetails;
  return <main className="mx-auto max-w-5xl space-y-6 p-6">
    <Link href={breadcrumbHref} className="underline">Listings</Link>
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
