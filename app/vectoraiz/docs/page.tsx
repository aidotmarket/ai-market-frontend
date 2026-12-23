import type { Metadata } from 'next';
import Link from 'next/link';
import {
  bodyClassName, cardClassName, Eyebrow, textLinkClassName, VectoraizShell,
} from '@/components/vectoraiz/VectoraizShell';
import { NETWORK_ITEMS, NO_TRACKING, NOT_IN_PUBLIC_APP, PROXY_NOTE, SEARCH_MODEL_SIZE, STAYS_ON_MAC } from '@/lib/vectoraiz/copy';

const title = 'vectorAIz docs: setup, storage and privacy | ai.market';
const description =
  'Set up vectorAIz on your Mac. See which files it reads, where it keeps your library, which models it uses and what leaves your Mac.';

export const metadata: Metadata = {
  alternates: { canonical: '/vectoraiz/docs' },
  title: { absolute: title },
  description,
  openGraph: { title, description, url: 'https://ai.market/vectoraiz/docs', siteName: 'ai.market', images: ['/og/home.png'], type: 'website' },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/home.png'] },
};

const headingClassName = 'text-2xl font-semibold text-gray-900';

export default function VectoraizDocsPage() {
  return (
    <VectoraizShell current="/vectoraiz/docs">
      <Eyebrow>vectorAIz docs</Eyebrow>
      <h1 className="mt-3 text-4xl font-bold text-gray-900">Set up and use vectorAIz</h1>
      <p className="mt-6 text-lg leading-8 text-gray-600">
        Everything you need to install vectorAIz, index a folder and search it on your Mac.
      </p>

      <nav aria-label="On this page" className="mt-8">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {[
            ['#quick-start', 'Quick start'], ['#files', 'Files it reads'], ['#models', 'Models'],
            ['#storage', 'Where your library lives'], ['#network', 'Network activity'],
            ['#claude-desktop', 'Claude Desktop'], ['#faq', 'Questions'],
          ].map(([href, label]) => <li key={href}><a href={href} className={textLinkClassName}>{label}</a></li>)}
        </ul>
      </nav>

      <section id="quick-start" aria-labelledby="quick-start-heading" className="mt-12 scroll-mt-20">
        <h2 id="quick-start-heading" className={headingClassName}>Quick start</h2>
        <ol className={`mt-4 list-decimal space-y-3 pl-5 ${bodyClassName}`}>
          <li>Check that your Mac has Apple Silicon (M1 or later) and macOS 13 or later.</li>
          <li><Link href="/vectoraiz/download" className={textLinkClassName}>Download vectorAIz</Link> and open it. The download page shows how to open the beta the first time.</li>
          <li>Download the search model ({SEARCH_MODEL_SIZE}) when the app asks.</li>
          <li>Go to <strong>Library</strong>, enter the full path of the folder you want to search, for example /Users/you/Documents, and choose <strong>Index folder</strong>.</li>
          <li>Go to <strong>Ask</strong>. Type a question or a few words and choose <strong>Search</strong>.</li>
        </ol>
        <p className={`mt-4 ${bodyClassName}`}>
          To check the install, open <strong>Settings</strong>, then <strong>Network activity and diagnostics</strong>, and choose <strong>Run self-test</strong>. The result should say OK and show your version.
        </p>
      </section>

      <section id="files" aria-labelledby="files-heading" className={`mt-10 scroll-mt-20 ${cardClassName}`}>
        <h2 id="files-heading" className={headingClassName}>Files it reads</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          vectorAIz indexes PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), Markdown, HTML and plain text files in the folder you choose.
          Pages in scanned PDFs are read with Apple’s text recognition on your Mac.
        </p>
        <p className={`mt-3 ${bodyClassName}`}>
          Files are read by a separate helper that has no network access.
        </p>
      </section>

      <section id="models" aria-labelledby="models-heading" className={`mt-6 scroll-mt-20 ${cardClassName}`}>
        <h2 id="models-heading" className={headingClassName}>Models</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          Search needs one model. It is {SEARCH_MODEL_SIZE} (634,553,760 bytes). You download it once, from Hugging Face, when you click.
          The app checks its size and fingerprint before it uses it.
        </p>
        <p className={`mt-3 ${bodyClassName}`}>
          Written answers on your Mac are optional. They need an answer model of 2.5 GB to 20.4 GB.
          The app offers the models that fit your Mac’s memory and shows the size before you download.
          Search keeps working without one.
        </p>
        <p className={`mt-3 ${bodyClassName}`}>
          No internet access on that Mac? Copy the model files into a folder on it and choose <strong>Import from a folder</strong>.
          The app checks each file before it uses it.
        </p>
      </section>

      <section id="storage" aria-labelledby="storage-heading" className={`mt-6 scroll-mt-20 ${cardClassName}`}>
        <h2 id="storage-heading" className={headingClassName}>Where your library lives</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          Your index, models and settings are stored in the vectorAIz folder in your home folder. Updates keep this folder.
          Removing the app keeps it too. Delete it yourself if you want to remove your data.
        </p>
      </section>

      <section id="network" aria-labelledby="network-heading" className="mt-6 scroll-mt-20 rounded-2xl bg-[#F7FCFA] p-6">
        <h2 id="network-heading" className={headingClassName}>Network activity</h2>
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
          The app lists the same connections in <strong>Settings</strong>, under <strong>Network activity and diagnostics</strong>.
        </p>
      </section>

      <section id="claude-desktop" aria-labelledby="claude-heading" className={`mt-6 scroll-mt-20 ${cardClassName}`}>
        <h2 id="claude-heading" className={headingClassName}>Connect Claude Desktop</h2>
        <ol className={`mt-3 list-decimal space-y-3 pl-5 ${bodyClassName}`}>
          <li>In vectorAIz, open <strong>AI apps</strong> and choose <strong>Connect Claude Desktop</strong>.</li>
          <li>Claude Desktop shows an install screen. Select <strong>Install</strong>, then <strong>Install</strong> again in the box that follows.</li>
          <li>Ask in Claude. Claude searches your library in vectorAIz.</li>
        </ol>
        <p className={`mt-3 ${bodyClassName}`}>
          Claude can read whole documents in your library, and Anthropic handles what it reads. You can disconnect it in <strong>AI apps</strong>.
        </p>
      </section>

      <section id="faq" aria-labelledby="faq-heading" className="mt-10 scroll-mt-20">
        <h2 id="faq-heading" className={headingClassName}>Questions</h2>
        <dl className="mt-4 space-y-5">
          <div>
            <dt className="font-semibold text-gray-900">Do I need an account?</dt>
            <dd className={`mt-1 ${bodyClassName}`}>No. Indexing and search work without an account.</dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-900">Does it work offline?</dt>
            <dd className={`mt-1 ${bodyClassName}`}>Yes, once the search model is on your Mac. An answer model on your Mac also works offline. Answers with your own API key need the internet.</dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-900">Can I sell data from vectorAIz?</dt>
            <dd className={`mt-1 ${bodyClassName}`}>
              Not yet. {NOT_IN_PUBLIC_APP} To sell data on ai.market today, see{' '}
              <Link href="/sell-data" className={textLinkClassName}>Sell Data</Link>.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-900">Is it open source?</dt>
            <dd className={`mt-1 ${bodyClassName}`}>
              It is source-available under the <Link href="/legal/vectoraiz-license" className={textLinkClassName}>Elastic License 2.0</Link>.
              {' '}The source is on <a href="https://github.com/aidotmarket/vectoraiz" className={textLinkClassName}>GitHub</a>.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-900">Does it run on Windows or Intel Macs?</dt>
            <dd className={`mt-1 ${bodyClassName}`}>No. vectorAIz runs on Macs with Apple Silicon only.</dd>
          </div>
        </dl>
      </section>
    </VectoraizShell>
  );
}
