import type { Metadata } from 'next';
import Link from 'next/link';
import { VECTORAIZ_LICENSE_SOURCE, VECTORAIZ_LICENSE_TEXT } from '@/lib/vectoraiz/license';

const title = 'vectorAIz licence: Elastic License 2.0 | ai.market';
const description = 'The full text of the Elastic License 2.0, the licence for the vectorAIz desktop app.';

export const metadata: Metadata = {
  alternates: { canonical: '/legal/vectoraiz-license' },
  title: { absolute: title },
  description,
  openGraph: { title, description, url: 'https://ai.market/legal/vectoraiz-license', siteName: 'ai.market', type: 'website' },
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
      <pre
        id="license-text"
        tabIndex={0}
        aria-label="Elastic License 2.0 text"
        className="whitespace-pre-wrap break-words rounded-2xl border border-gray-200 bg-gray-50 p-6 font-mono text-sm leading-6 text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#0F6E56]"
      >{VECTORAIZ_LICENSE_TEXT}</pre>
    </main>
  );
}
