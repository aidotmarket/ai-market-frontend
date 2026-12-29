import Link from 'next/link';
import type { ReactNode } from 'react';
import { sellerPrimaryClassName, sellerSecondaryClassName } from '@/components/SellerMarketingCta';

export const primaryButtonClassName = sellerPrimaryClassName;
export const secondaryButtonClassName = sellerSecondaryClassName;
export const textLinkClassName = 'font-semibold text-[#0F6E56] underline focus:outline-none focus:ring-2 focus:ring-[#0F6E56] focus:ring-offset-2';
export const cardClassName = 'rounded-2xl border border-gray-200 p-6';
export const bodyClassName = 'leading-7 text-gray-600';

const PAGES = [
  { href: '/vectoraiz', label: 'Overview' },
  { href: '/vectoraiz/download', label: 'Download' },
  { href: '/vectoraiz/docs', label: 'Docs' },
  { href: '/vectoraiz/estates', label: 'Estates' },
] as const;

export type VectoraizPage = (typeof PAGES)[number]['href'];

export function VectoraizShell({ current, children }: { current: VectoraizPage; children: ReactNode }) {
  return (
    <main className="bg-white">
      <nav aria-label="vectorAIz" className="border-b border-gray-200">
        <ul className="mx-auto flex max-w-4xl flex-wrap gap-x-6 gap-y-2 px-4 py-3 text-sm sm:px-6">
          {PAGES.map(page => (
            <li key={page.href}>
              <Link
                href={page.href}
                aria-current={page.href === current ? 'page' : undefined}
                className={`${page.href === current ? 'font-semibold text-[#0F6E56]' : 'text-gray-600 hover:text-gray-900'} rounded focus:outline-none focus:ring-2 focus:ring-[#0F6E56] focus:ring-offset-2`}
              >
                {page.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 sm:py-24">
        {children}
        <section aria-labelledby="vectoraiz-help" className="mt-12 rounded-2xl bg-[#F7FCFA] p-6">
          <h2 id="vectoraiz-help" className="text-xl font-semibold text-gray-900">Questions?</h2>
          <p className={`mt-3 ${bodyClassName}`}>
            Chat with allAI using the chat icon in the bottom-right corner of this page. Or email{' '}
            <a href="mailto:support@ai.market" className={textLinkClassName}>support@ai.market</a>.
          </p>
          <p className={`mt-3 text-sm ${bodyClassName}`}>
            vectorAIz is made by ai.market. It is free and source-available under the{' '}
            <Link href="/legal/vectoraiz-license" className={textLinkClassName}>Elastic License 2.0</Link>.
            {' '}See how the app handles your data in the{' '}
            <Link href="/legal/privacy#vectoraiz" className={textLinkClassName}>privacy notice</Link>.
          </p>
        </section>
      </div>
    </main>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-sm font-semibold uppercase tracking-wider text-[#0F6E56]">{children}</p>;
}
