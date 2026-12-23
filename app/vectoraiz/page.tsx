import type { Metadata } from 'next';
import Link from 'next/link';
import {
  bodyClassName, cardClassName, Eyebrow, primaryButtonClassName, secondaryButtonClassName,
  textLinkClassName, VectoraizShell,
} from '@/components/vectoraiz/VectoraizShell';
import { VECTORAIZ_JSONLD, vectoraizMetadata } from '@/lib/vectoraiz/seo';
import { NETWORK_ITEMS, NO_TRACKING, NOT_IN_PUBLIC_APP, PROXY_NOTE, SEARCH_MODEL_SIZE, STAYS_ON_MAC } from '@/lib/vectoraiz/copy';

export const metadata: Metadata = vectoraizMetadata;

export default function VectoraizPage() {
  return (
    <VectoraizShell current="/vectoraiz">
      <script type="application/ld+json">{JSON.stringify(VECTORAIZ_JSONLD)}</script>
      <Eyebrow>vectorAIz by ai.market</Eyebrow>
      <h1 className="mt-3 text-4xl font-bold text-gray-900">Private local search for messy folders on your Mac</h1>
      <p className="mt-6 text-lg leading-8 text-gray-600">
        Point vectorAIz at a folder of PDF, Word, Excel, PowerPoint, Markdown, HTML or text files.
        Search by meaning or by exact keyword, right on your Mac.
        Your documents and the search index stay on your Mac unless you connect an AI app or service.
      </p>
      <p className="mt-3 text-gray-600">Free beta for Macs with Apple Silicon and macOS 13 or later.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/vectoraiz/download" className={primaryButtonClassName}>Download for Mac (Apple Silicon)</Link>
        <Link href="/vectoraiz/docs" className={secondaryButtonClassName}>Read the docs</Link>
      </div>
      <p className="mt-6 text-gray-600">
        <Link href="/vectoraiz/estates" className={textLinkClassName}>Using this for a wind-down or estate?</Link>
      </p>

      <section id="features" aria-labelledby="features-heading" className="mt-16 scroll-mt-20">
        <h2 id="features-heading" className="text-2xl font-semibold text-gray-900">What vectorAIz does</h2>
        <div className="mt-6 grid gap-6 md:grid-cols-3">
          <section className={cardClassName}>
            <h3 className="text-xl font-semibold text-gray-900">Stays on your Mac</h3>
            <p className={`mt-3 ${bodyClassName}`}>
              vectorAIz indexes your folders on your Mac. You don’t need an account to search.
              On first run you download the search model ({SEARCH_MODEL_SIZE}) once.
              Pages in scanned PDFs are read with Apple’s text recognition on your Mac.
            </p>
          </section>
          <section id="allai" className={`${cardClassName} scroll-mt-20`}>
            <h3 className="text-xl font-semibold text-gray-900">Search, then ask</h3>
            <p className={`mt-3 ${bodyClassName}`}>
              Find passages by meaning or by exact keyword. Want written answers?
              Download an answer model that runs on your Mac, or use your own Anthropic or OpenAI API key.
              You can also connect Claude Desktop and ask in Claude.
            </p>
          </section>
          <section className={cardClassName}>
            <h3 className="text-xl font-semibold text-gray-900">Free and source-available</h3>
            <p className={`mt-3 ${bodyClassName}`}>
              vectorAIz is free. Its source is on{' '}
              <a href="https://github.com/aidotmarket/vectoraiz" className={textLinkClassName}>GitHub</a>{' '}
              under the <Link href="/legal/vectoraiz-license" className={textLinkClassName}>Elastic License 2.0</Link>.
              {' '}{NOT_IN_PUBLIC_APP}
            </p>
          </section>
        </div>
      </section>

      <section id="privacy" aria-labelledby="privacy-heading" className="mt-16 scroll-mt-20 rounded-2xl bg-[#F7FCFA] p-6">
        <h2 id="privacy-heading" className="text-2xl font-semibold text-gray-900">What leaves your Mac</h2>
        <p className={`mt-3 ${bodyClassName}`}>{STAYS_ON_MAC}</p>
        <ul className="mt-4 space-y-4">
          {NETWORK_ITEMS.map(item => (
            <li key={item.id}>
              <h3 className="font-semibold text-gray-900">{item.title}</h3>
              <p className={`mt-1 ${bodyClassName}`}>{item.text.join(' ')}</p>
            </li>
          ))}
        </ul>
        <p className={`mt-4 ${bodyClassName}`}>{PROXY_NOTE} {NO_TRACKING}</p>
        <p className={`mt-4 ${bodyClassName}`}>
          In vectorAIz, see Settings, then Network activity and diagnostics. Full details are in the{' '}
          <Link href="/legal/privacy#vectoraiz" className={textLinkClassName}>privacy notice</Link>.
        </p>
      </section>

      <section aria-labelledby="needs-heading" className={`mt-10 ${cardClassName}`}>
        <h2 id="needs-heading" className="text-xl font-semibold text-gray-900">What you need</h2>
        <ul className={`mt-3 list-disc space-y-2 pl-5 ${bodyClassName}`}>
          <li>A Mac with Apple Silicon (M1 or later).</li>
          <li>macOS 13 or later.</li>
          <li>{SEARCH_MODEL_SIZE} of disk space for the search model, plus space for your index.</li>
        </ul>
        <p className={`mt-3 ${bodyClassName}`}>There is no Windows or Intel Mac version.</p>
      </section>
    </VectoraizShell>
  );
}
