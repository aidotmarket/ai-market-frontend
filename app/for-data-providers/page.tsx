import type { Metadata } from 'next';
import Link from 'next/link';
import {
  SellerMarketingCta,
  sellerPrimaryClassName,
  sellerSecondaryClassName,
  sellerSignUpHref,
} from '@/components/SellerMarketingCta';

const title = 'For data providers | ai.market';
const description = 'List your data on ai.market. Free to list; 5% only when it sells. Your data stays in your own storage.';

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: '/for-data-providers' },
  robots: { index: true, follow: true },
  openGraph: { title, description, url: '/for-data-providers', siteName: 'ai.market', type: 'website' },
  twitter: { title, description },
};

const fee = 'Free to list; 5% only when it sells.';

const benefits = [
  {
    id: 'reach-buyers',
    heading: 'Reach buyers beyond one marketplace',
    details: [
      'Listings are non-exclusive: you may list the same data elsewhere, including the marketplaces you already use.',
      'SEO for data: every listing is published in formats AI assistants and search engines read.',
      'ai.market makes your offering discoverable inside AI search and tools like Claude and OpenAI.',
      'Buyers can post what data they are looking for. Requests are shown anonymized.',
    ],
  },
  {
    id: 'storage',
    heading: 'Your data stays where it is',
    details: [
      "You don't have to move your data: it stays in your own storage.",
      'We handle the listing, not the data.',
      'Keep it in your own AWS S3 bucket, your own Cloudflare R2 bucket, or self-hosted on your own infrastructure with the AIM Data Gateway.',
    ],
  },
];

const steps = [
  'Create your seller account.',
  'Connect your storage: an AWS S3 or Cloudflare R2 bucket, or the AIM Data Gateway on your own infrastructure.',
  'Describe your listing. allAI, our AI assistant, helps you through the steps. A listing must contain real data; samples or previews are optional.',
  'Publish. Your listing goes live on ai.market.',
];

const examples = [
  {
    name: 'Snowflake',
    code: [
      "COPY INTO 's3://your-bucket/your-dataset/'",
      '  FROM your_database.your_schema.your_table',
      '  STORAGE_INTEGRATION = your_s3_integration',
      '  FILE_FORMAT = (TYPE = PARQUET)',
      '  HEADER = TRUE;',
    ].join('\n'),
  },
  {
    name: 'Databricks',
    code: [
      'spark.table("your_catalog.your_schema.your_table") \\',
      '  .write.parquet("s3://your-bucket/your-new-dataset-folder/")',
    ].join('\n'),
  },
];

const containerClassName = 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8';
const sectionHeadingClassName = 'text-3xl font-extrabold tracking-tight text-gray-900';

export default function ForDataProvidersPage() {
  return (
    <div className="bg-white">
      <section className="bg-gradient-to-b from-[#F7FCFA] to-white" aria-labelledby="data-providers-heading">
        <div className={`${containerClassName} py-12 sm:py-16`}>
          <div className="max-w-4xl">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-[#0F6E56]">
              FOR DATA PROVIDERS
            </p>
            <h1 id="data-providers-heading" className="mt-3 text-4xl font-extrabold tracking-tight text-gray-900 sm:text-5xl">
              More exposure, zero cloud lock-in
            </h1>
            <p className="mt-5 max-w-3xl text-lg leading-8 text-gray-600">
              Think of ai.market as a search engine for data. AI teams around the world come to find data they can license, on ai.market, through search engines, and from inside AI apps through our connector. That gives your dataset global exposure.
            </p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center">
              <Link href={sellerSignUpHref} className={sellerPrimaryClassName}>
                List your data
              </Link>
              <a href="#how-it-works" className={sellerSecondaryClassName}>
                See how it works
              </a>
            </div>
          </div>
        </div>
      </section>

      <div className="bg-gray-50 py-12 sm:py-16">
        <div className={`${containerClassName} grid gap-6 md:grid-cols-2`}>
          {benefits.map(({ id, heading, details }) => (
            <section key={id} aria-labelledby={id} className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
              <h2 id={id} className="text-2xl font-bold tracking-tight text-gray-900">{heading}</h2>
              <ul className="mt-4 list-disc space-y-3 pl-5 text-base leading-7 text-gray-600 marker:text-[#0F6E56]">
                {details.map((detail) => <li key={detail}>{detail}</li>)}
              </ul>
            </section>
          ))}
        </div>
      </div>

      <section className="py-12 sm:py-16" aria-labelledby="simple-terms-heading">
        <div className={containerClassName}>
          <h2 id="simple-terms-heading" className={sectionHeadingClassName}>Simple terms</h2>
          <ul className="mt-5 max-w-3xl list-disc space-y-3 pl-5 text-base leading-7 text-gray-600 marker:text-[#0F6E56]">
            <li className="font-semibold text-gray-900">{fee}</li>
            <li>Checkout and license signing are arranged through ai.market, with payment processed by Stripe.</li>
            <li>Once a listing is live, it opens communication between the seller and interested buyers on ai.market, so when a buyer messages for a custom lot or terms, they discuss what they need and the seller puts up a custom listing for that buyer.</li>
          </ul>
        </div>
      </section>

      <section id="how-it-works" className="scroll-mt-16 bg-gray-50 py-12 sm:py-16" aria-labelledby="how-it-works-heading">
        <div className={containerClassName}>
          <h2 id="how-it-works-heading" className={sectionHeadingClassName}>How to get started</h2>
          <p className="mt-6 max-w-3xl text-base leading-7 text-gray-600">
            Want to see what’s in your folders before you choose files?{' '}
            <Link href="/vectoraiz" className="font-semibold text-[#3F51B5] underline hover:text-[#303F9F]">
              vectorAIz
            </Link>{' '}
            is a free beta for Macs with Apple Silicon. You can search folders of documents on your Mac without an account.
          </p>
          <ol className="mt-6 grid gap-4 sm:grid-cols-2" role="list">
            {steps.map((step, index) => (
              <li key={step} className="flex items-start gap-4 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E1F5EE] text-sm font-bold text-[#0F6E56]">
                  {index + 1}
                </span>
                <p className="pt-1 text-base leading-7 text-gray-600">{step}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 max-w-3xl text-base leading-7 text-gray-600">
            The whole process can be done using our MCP connector in Claude, or you can manage the entire process using our MCP connector straight from your own LLM.
          </p>
        </div>
      </section>

      <section className="py-12 sm:py-16" aria-labelledby="export-heading">
        <div className={containerClassName}>
          <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
            <h2 id="export-heading" className="text-2xl font-bold tracking-tight text-gray-900">
              Already in Snowflake or Databricks?
            </h2>
            <p className="mt-4 text-base leading-7 text-gray-600">
              Export the table you want to list as Parquet files into your own bucket, then connect that bucket. For example:
            </p>
            <div className="mt-6 grid gap-5 lg:grid-cols-2">
              {examples.map(({ name, code }) => (
                <figure key={name} className="min-w-0">
                  <figcaption id={`export-${name.toLowerCase()}`} className="mb-2 text-sm font-semibold text-gray-900">
                    {name}
                  </figcaption>
                  <pre tabIndex={0} aria-labelledby={`export-${name.toLowerCase()}`} className="overflow-x-auto rounded-lg bg-[#1b2332] p-4 text-sm leading-6 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3F51B5]">
                    <code>{code}</code>
                  </pre>
                </figure>
              ))}
            </div>
            <p className="mt-4 text-sm leading-6 text-gray-600">
              Commands are examples; adjust names, credentials and paths for your account, and export to a new, empty folder.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-gray-50 py-12 sm:py-16" aria-labelledby="final-cta-heading">
        <div className={containerClassName}>
          <SellerMarketingCta heading="List your data on ai.market" description={fee}>
            <Link href={sellerSignUpHref} className={`mt-6 ${sellerPrimaryClassName}`}>
              List your data
            </Link>
          </SellerMarketingCta>
        </div>
      </section>
    </div>
  );
}
