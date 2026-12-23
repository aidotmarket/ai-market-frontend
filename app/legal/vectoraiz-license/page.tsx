import type { Metadata } from 'next';
import Link from 'next/link';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { VECTORAIZ_LICENSE_SOURCE, VECTORAIZ_LICENSE_TEXT } from '@/lib/vectoraiz/license';

const title = 'vectorAIz licence: Elastic License 2.0 | ai.market';
const description = 'The full text of the Elastic License 2.0, the licence for the vectorAIz desktop app.';

export const metadata: Metadata = {
  alternates: { canonical: '/legal/vectoraiz-license' },
  title: { absolute: title },
  description,
  openGraph: { title, description, url: 'https://ai.market/legal/vectoraiz-license', siteName: 'ai.market', type: 'website' },
};

// Presentation only: the LICENSE text is rendered from its own markdown, word for word.
const linkClassName = 'font-medium text-[#0F6E56] underline';
const licenseComponents: Components = {
  h2: ({ children }) => <h2 className="mb-3 mt-10 text-xl font-semibold text-gray-900 first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-2 mt-6 font-semibold text-gray-900">{children}</h3>,
  p: ({ children }) => <p className="mb-4 last:mb-0">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-gray-900">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  ul: ({ children }) => <ul className="mb-4 list-disc space-y-1 pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="mb-4 list-decimal space-y-1 pl-6">{children}</ol>,
  a: ({ children, href }) => <a href={href} className={linkClassName}>{children}</a>,
};

export default function VectoraizLicensePage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 lg:py-24">
      <h1 className="mb-3 text-3xl font-bold text-gray-900">vectorAIz licence</h1>
      <p className="mb-10 text-gray-600">
        <Link href="/vectoraiz" className="font-medium text-[#0F6E56] underline">vectorAIz</Link> is licensed under the Elastic License 2.0.
        This is the exact text of the LICENSE file in the{' '}
        <a href={VECTORAIZ_LICENSE_SOURCE} className="font-medium text-[#0F6E56] underline">vectorAIz source code</a>.
      </p>
      <article
        id="license-text"
        aria-label="Elastic License 2.0 text"
        className="break-words rounded-2xl border border-gray-200 bg-gray-50 p-6 leading-7 text-gray-700 sm:p-8"
      >
        <ReactMarkdown rehypePlugins={[rehypeSanitize]} components={licenseComponents}>{VECTORAIZ_LICENSE_TEXT}</ReactMarkdown>
      </article>
    </main>
  );
}
