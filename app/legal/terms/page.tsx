import type { Metadata } from 'next';
import { createHash } from 'node:crypto';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import type { ReactNode } from 'react';
import { MARKETPLACE_LISTING_COVENANT_PATH, STANDARD_DATA_LICENCE_PATH } from '@/lib/publicLegalDocuments';
import { CARD_PAYOUT_EXAMPLE } from '@/components/legal/terms12Copy';
import { VectoraizTermsSection } from '@/components/vectoraiz/VectoraizLegalSections';
import { isTermsVersion, usesCardProceedsTerms, type TermsVersion } from '@/lib/termsVersion';

const privacyUrl = 'https://ai.market/legal/privacy';

export const dynamic = 'force-dynamic';

function linkPhrase(text: string, phrase: string, href: string): ReactNode {
  const start = text.indexOf(phrase);
  if (start === -1) return text;
  return <>{text.slice(0, start)}<a href={href} className="text-indigo-700 underline">{phrase}</a>{text.slice(start + phrase.length)}</>;
}

export const metadata: Metadata = {
  title: 'Terms and Conditions — ai.market',
  description: 'Terms and Conditions — ai.market',
  alternates: { canonical: '/legal/terms' },
};

export default async function TermsAndConditionsPage() {
  const terms = await loadVerifiedTerms();
  if (!terms) {
    return <main className="mx-auto max-w-3xl space-y-3 px-6 py-16 lg:py-24">
      <h1 className="text-3xl font-semibold text-gray-900">Terms and Conditions</h1>
      <p className="text-gray-700">Terms temporarily unavailable. Please reload this page to try again.</p>
      <VectoraizTermsSection />
    </main>;
  }
  const { markdown, version } = terms;

  return <main className="mx-auto max-w-3xl px-6 py-16 lg:py-24">
    <article className="prose max-w-none text-gray-700">
      <ReactMarkdown rehypePlugins={[rehypeSanitize]} components={{
        // Presentation only: keep the verified markdown and its acceptance hash intact.
        p: ({ children }) => {
          if (children === 'Listings without a chosen licence are offered under the ai.market Standard Data Licence with AI training permitted, and the seller accepts the ai.market Marketplace Listing Covenant for them.') {
            return <p>Listings without a chosen licence are offered under the ai.market <a href={STANDARD_DATA_LICENCE_PATH}>Standard Data Licence</a> with AI training permitted, and the seller accepts the ai.market <a href={MARKETPLACE_LISTING_COVENANT_PATH}>Marketplace Listing Covenant</a> for them.</p>;
          }
          if (typeof children !== 'string') return <p>{children}</p>;
          if (children.startsWith('Disputes are yours to sort out.')) {
            return <p>{linkPhrase(children, 'Disputes are yours to sort out', '#disputes')}</p>;
          }
          if (children.startsWith('Buyers and sellers resolve Data quality and licence disputes between themselves.')) {
            return <p>{linkPhrase(children, 'Data quality and licence disputes', '#disputes')}</p>;
          }
          if (children.startsWith('9.4 Reporting and takedown.')) {
            return <p>{linkPhrase(children, 'contact channels we publish', '/support')}</p>;
          }
          if (children.startsWith('10.4 Copyright / DMCA.')) {
            return <p>{linkPhrase(children, 'designated Copyright Agent', '#copyright-agent')}</p>;
          }
          if (children === 'Copyright Agent, AIMARKET LLC') {
            return <p id="copyright-agent" className="scroll-mt-24">{children}</p>;
          }
          if (children.startsWith('5.3 Card proceeds and seller payout.')) {
            return <p id="card-proceeds" className="scroll-mt-24">{children}</p>;
          }
          if (children.startsWith('12.1 ')) {
            return <p>{linkPhrase(children, 'Sections 5.3 and 5.4', '#card-proceeds')}</p>;
          }
          return <p>{linkPhrase(children, privacyUrl, privacyUrl)}</p>;
        },
        h2: ({ children }) => {
          if (children === '5. Commission, transaction costs, payment, and tax') {
            return <h2 id="fees" className="scroll-mt-24">{children}</h2>;
          }
          if (children === '12. Disputes between Buyers and Sellers') {
            return <h2 id="disputes" className="scroll-mt-24">{children}</h2>;
          }
          return <h2>{children}</h2>;
        },
      }}>{markdown}</ReactMarkdown>
    </article>
    {usesCardProceedsTerms(version) && (
      <aside aria-labelledby="fee-explanation-heading" className="mt-8 space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-6 text-gray-700">
        <h2 id="fee-explanation-heading" className="text-lg font-semibold text-gray-900">Fees explained (not part of the Terms)</h2>
        <p><a className="text-indigo-700 underline" href="https://stripe.com/pricing" target="_blank" rel="noopener noreferrer">Stripe pricing</a></p>
        <p>{CARD_PAYOUT_EXAMPLE}</p>
      </aside>
    )}
    <VectoraizTermsSection />
  </main>;
}

async function loadVerifiedTerms() {
  const apiUrl = (process.env.API_URL || process.env.NEXT_PUBLIC_API_URL)?.replace(/\/$/, '');
  if (!apiUrl) return null;

  try {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(5000) } as const;
    const response = await fetch(`${apiUrl}/api/v1/legal/terms/current`, options);
    if (!response.ok) return null;
    const config: unknown = await response.json();
    if (!isTermsConfig(config)) return null;

    const document = await fetch(`${apiUrl}${config.text_url}`, options);
    if (!document.ok) return null;
    const markdown = await document.text();
    if (createHash('sha256').update(markdown, 'utf8').digest('hex') !== config.terms_hash_sha256) return null;
    if (!markdown.startsWith(`# ai.market — Terms and Conditions\n\nEffective date: ${config.effective_at} · Version ${config.terms_version}\n`)) return null;

    return { markdown, version: config.terms_version };
  } catch {
    return null;
  }
}

function isTermsConfig(value: unknown): value is {
  terms_version: Exclude<TermsVersion, '1.0'>;
  terms_hash_sha256: string;
  effective_at: string;
  text_url: '/api/v1/legal/terms/document';
} {
  if (!value || typeof value !== 'object') return false;
  const config = value as Record<string, unknown>;
  return isTermsVersion(config.terms_version) && config.terms_version !== '1.0' &&
    typeof config.terms_hash_sha256 === 'string' && /^[a-f0-9]{64}$/.test(config.terms_hash_sha256) &&
    typeof config.effective_at === 'string' && config.effective_at.length > 0 &&
    config.text_url === '/api/v1/legal/terms/document';
}
