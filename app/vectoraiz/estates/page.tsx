import type { Metadata } from 'next';
import Link from 'next/link';
import {
  bodyClassName, cardClassName, Eyebrow, primaryButtonClassName, secondaryButtonClassName,
  textLinkClassName, VectoraizShell,
} from '@/components/vectoraiz/VectoraizShell';

const title = 'Recover Value from Estate and Company Data | vectorAIz by ai.market';
const description =
  'For trustees, restructuring advisers and data owners. Search and review a company’s files on a Mac before anything is shared. Estate tools run as a pilot with our team.';

export const metadata: Metadata = {
  alternates: { canonical: '/vectoraiz/estates' },
  title: { absolute: title },
  description,
  openGraph: { title, description, url: 'https://ai.market/vectoraiz/estates', siteName: 'ai.market', images: ['/og/home.png'], type: 'website' },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/home.png'] },
};

const PILOT_EMAIL = 'mailto:support@ai.market?subject=vectorAIz%20estate%20pilot';

export default function VectoraizEstatesPage() {
  return (
    <VectoraizShell current="/vectoraiz/estates">
      <Eyebrow>vectorAIz for estates</Eyebrow>
      <h1 className="mt-3 text-4xl font-bold text-gray-900">Recover value from estate data before the servers go dark</h1>
      <p className="mt-6 text-lg leading-8 text-gray-600">
        vectorAIz helps trustees, restructuring advisers and data owners see what is in a company’s files.
        It indexes and searches them on a Mac, before anything is shared.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <a href={PILOT_EMAIL} className={primaryButtonClassName}>Ask about a pilot</a>
        <Link href="/vectoraiz/download" className={secondaryButtonClassName}>Download for Mac</Link>
      </div>

      <div className="mt-12 grid gap-6 md:grid-cols-2">
        <section aria-labelledby="today-heading" className={cardClassName}>
          <h2 id="today-heading" className="text-xl font-semibold text-gray-900">What you can do today</h2>
          <p className={`mt-3 ${bodyClassName}`}>
            Download vectorAIz free on a Mac with Apple Silicon. Index a copy of the company’s documents and search them by meaning or keyword.
            The files and the index stay on that Mac unless you connect an AI app or service.
          </p>
          <p className={`mt-3 ${bodyClassName}`}>
            <Link href="/vectoraiz#privacy" className={textLinkClassName}>See what leaves your Mac</Link>
          </p>
        </section>
        <section id="pilot" aria-labelledby="pilot-heading" className={`${cardClassName} scroll-mt-20`}>
          <h2 id="pilot-heading" className="text-xl font-semibold text-gray-900">The estate pilot</h2>
          <p className={`mt-3 ${bodyClassName}`}>
            Estate tools are a pilot. They are not in the public download.
            That includes the estate inventory, the personal-data scan and estate packaging for ai.market.
          </p>
          <p className={`mt-3 ${bodyClassName}`}>
            In the pilot, we work through your first estate with you, at no setup cost.
            You review the files and decide what is included. You set the price.
          </p>
        </section>
      </div>

      <section aria-labelledby="listing-heading" className={`mt-6 ${cardClassName}`}>
        <h2 id="listing-heading" className="text-xl font-semibold text-gray-900">Listing on ai.market</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          Listing is free. We charge a 5% commission when a sale completes.
          See <Link href="/pricing" className={textLinkClassName}>Pricing</Link> for card fees and the full terms.
        </p>
      </section>

      <section id="windows" aria-labelledby="windows-heading" className="mt-6 scroll-mt-20 rounded-2xl bg-[#F7FCFA] p-6">
        <h2 id="windows-heading" className="text-xl font-semibold text-gray-900">Working on Windows?</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          Many insolvency and legal teams work on Windows. vectorAIz runs on Macs with Apple Silicon only.
          For a Windows estate, we can run the indexing with you as a managed pilot.
        </p>
        <p className={`mt-3 ${bodyClassName}`}>
          Email <a href={PILOT_EMAIL} className={textLinkClassName}>support@ai.market</a> to look at one estate together.
        </p>
      </section>
    </VectoraizShell>
  );
}
