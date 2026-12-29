import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import PrePurchaseLicensor from '@/components/PrePurchaseLicensor';
import TechnicalDetails from '@/components/TechnicalDetails';
import {EVALUATION_ONLY_BUYER_SUMMARY, EVALUATION_ONLY_CUSTOM_ADDENDUM, EVALUATION_ONLY_CUSTOM_BUYER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {AI_USE_MODE_EVALUATION_ONLY, LICENSE_HASHES_EVALUATION_ONLY, aiUseParams} from '@/lib/licenseStock';
import {hashLicenseComponentBytes, sha256} from '@/lib/customLicenseVerification';

type Props = { params: Promise<{ parts: string[] }> };
type StockDocument = {
  code: string;
  version: string;
  variant: string | null;
  summary: string[];
  full_text: string;
  sha256: string;
};
type CustomNotice = { code: 'custom'; sha256: string; notice: string };

const hashPattern = /^[a-f0-9]{64}$/;
const termsReference = 'ai.market marketplace terms';
const FILE_HASH_EXPLANATION = 'This is the SHA-256 of the file you download. It is the value that shasum -a 256 gives for that file.';
const RECORD_HASH_EXPLANATION = 'This is the value that ai.market stores when a buyer or seller accepts this licence. It also covers the licence version and options, so it is different from the file\'s value.';
// The page computes the file value from the text it shows; it does not check a
// copy on your computer, so the line only says how to check one.
const CHECK_COPY_LINE = 'To check a copy you downloaded, compare it with the values under Technical details.';
const stockPaths = new Set([
  'standard/1.1/ai-training',
  'standard/1.1/ai-evaluation-only',
  'standard/1.1/no-ai-training',
  'marketplace-listing/1.1',
  'marketplace-listing/1.2',
  'standard/1.0/ai-training',
  'standard/1.0/no-ai-training',
  'marketplace-listing/1.0',
  'ai-training-rider/1.0/permitted',
  'ai-training-rider/1.0/evaluation-only',
  'ai-training-rider/1.0/not-permitted',
]);

function getApiBase(): string {
  const apiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL;
  if (!apiUrl) throw new Error('API_URL is required for public licence pages');
  return apiUrl.replace(/\/$/, '');
}

async function getDocument(parts: string[]): Promise<StockDocument | CustomNotice> {
  const path = parts.join('/');
  const custom = parts.length === 2 && parts[0] === 'custom' && hashPattern.test(parts[1]);
  if (!custom && !stockPaths.has(path)) notFound();
  const apiBase = getApiBase();
  const suffix = custom ? '' : '?format=json';
  const standardEvaluation = path === 'standard/1.1/ai-evaluation-only';
  const riderEvaluation = path === 'ai-training-rider/1.0/evaluation-only';
  const evaluationOnly = standardEvaluation || riderEvaluation;
  const response = await fetch(`${apiBase}/api/v1/licenses/${path}${suffix}`,
    evaluationOnly ? {cache: 'no-store'} : {next: {revalidate: 3600}});
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error('The licence document is unavailable');
  const data: unknown = await response.json();
  if (custom) {
    if (!isRecord(data) || data.code !== 'custom' || data.sha256 !== parts[1] || typeof data.notice !== 'string') {
      throw new Error('Invalid custom licence notice response');
    }
    return data as CustomNotice;
  }
  if (!isRecord(data) || data.code !== parts[0] || data.version !== parts[1] ||
      data.variant !== (parts[2] ?? null) || !Array.isArray(data.summary) ||
      !data.summary.every((line: unknown) => typeof line === 'string') ||
      typeof data.full_text !== 'string' || typeof data.sha256 !== 'string' || !hashPattern.test(data.sha256)) {
    throw new Error('Invalid licence document response');
  }
  if (evaluationOnly) {
    const expected = standardEvaluation ? LICENSE_HASHES_EVALUATION_ONLY.standard_1_1 : LICENSE_HASHES_EVALUATION_ONLY.rider_1_0;
    const params = aiUseParams(false, AI_USE_MODE_EVALUATION_ONLY);
    if (response.status !== 200 || data.sha256 !== expected || response.headers.get('x-license-sha256') !== expected ||
        !isRecord(data.parameters) || Object.keys(data.parameters).length !== 2 ||
        data.parameters.ai_training !== false || data.parameters.ai_use_mode !== AI_USE_MODE_EVALUATION_ONLY ||
        await hashLicenseComponentBytes(new TextEncoder().encode(data.full_text), {
          kind: standardEvaluation ? 'license' : 'rider',
          code: standardEvaluation ? 'standard' : 'ai-training', version: parts[1], params,
        }) !== expected) throw new Error('Invalid licence document response');
    const summary = riderEvaluation ? [EVALUATION_ONLY_CUSTOM_ADDENDUM, EVALUATION_ONLY_CUSTOM_BUYER_SUMMARY] :
      [EVALUATION_ONLY_BUYER_SUMMARY];
    return {...data, summary} as StockDocument;
  }
  return data as StockDocument;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function TermsLink({ children }: { children: string }) {
  return <Link href="/legal/terms" className="text-indigo-700 underline">{children}</Link>;
}

function renderStandardLicenceText(text: string) {
  const section = /^11\. Notices and marketplace role\.[\s\S]*?(?=^\d+\. )/m.exec(text);
  if (!section) return text;

  const sectionEnd = section.index + section[0].length;
  if (!text.startsWith('12. General.', sectionEnd)) return text;

  return <>
    {text.slice(0, section.index)}
    {section[0].split(/(\bmarketplace[ \t]+terms\b)/i).map((part, index) =>
      index % 2 === 0 ? part : <TermsLink key={index}>{part}</TermsLink>)}
    {text.slice(sectionEnd)}
  </>;
}

function renderLicenceText({ code, version, full_text: text }: StockDocument) {
  if (version !== '1.1') return text;
  if (code === 'standard') return renderStandardLicenceText(text);
  if (code !== 'marketplace-listing') return text;

  const termsIndex = text.indexOf(termsReference);
  if (termsIndex < 0) return text;

  return <>
    {text.slice(0, termsIndex)}
    <TermsLink>{termsReference}</TermsLink>
    {text.slice(termsIndex + termsReference.length)}
  </>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { parts } = await params;
  const document = await getDocument(parts);
  const title = 'notice' in document ? "Seller's own licence notice" : `${document.code === 'standard' ? 'Standard Data Licence' : document.code === 'marketplace-listing' ? 'Marketplace Listing Covenant' : 'AI-Training Rider'} v${document.version}`;
  return { title: `${title} — ai.market`, alternates: { canonical: `https://ai.market/licenses/${parts.join('/')}` } };
}

export default async function LicencePage({ params }: Props) {
  const { parts } = await params;
  const document = await getDocument(parts);
  if ('notice' in document) {
    return <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-3xl font-bold text-gray-900">Seller&apos;s own licence</h1>
      <p className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-5 text-amber-950">{document.notice}</p>
      <p className="mt-6 text-sm text-gray-700">This notice is for one exact licence document.</p>
      <TechnicalDetails className="mt-2" items={[{label: 'Licence SHA-256', value: document.sha256}]} />
      <p className="mt-4 text-sm text-gray-700">Read the full document from the listing, subject to its visibility and access rules.</p>
    </main>;
  }
  const title = document.code === 'standard' ? 'ai.market Standard Data Licence' : document.code === 'marketplace-listing' ? 'ai.market Marketplace Listing Covenant' : 'ai.market AI-Training Rider';
  const apiBase = getApiBase();
  const fileSha256 = await sha256(new TextEncoder().encode(document.full_text));
  return <main className="mx-auto max-w-3xl px-6 py-16">
    <h1 className="text-3xl font-bold text-gray-900">{title}</h1>
    <p className="mt-2 text-sm text-gray-600">Version {document.version}{document.variant ? ` · ${document.variant.replaceAll('-', ' ')}` : ''}</p>
    {document.code === 'standard' && <div className="mt-4"><PrePurchaseLicensor /></div>}
    <section className="mt-8 rounded-xl border border-gray-200 bg-gray-50 p-6" aria-label="Licence summary">
      <h2 className="text-xl font-semibold text-gray-900">Major points</h2>
      <ul className="mt-4 list-disc space-y-2 pl-5 text-gray-700">{document.summary.map((line) => <li key={line}>{line}</li>)}</ul>
    </section>
    <section className="mt-10" aria-label="Full licence text">
      <h2 className="text-xl font-semibold text-gray-900">Full text</h2>
      <pre dir="auto" className="mt-4 whitespace-pre-wrap break-words [tab-size:4] font-sans leading-7 text-gray-700">{renderLicenceText(document)}</pre>
    </section>
    <a className="mt-8 inline-block text-indigo-700 underline" href={`${apiBase}/api/v1/licenses/${parts.join('/')}?download=1`}>Download exact document</a>
    <p className="mt-4 text-sm text-gray-700">{CHECK_COPY_LINE}</p>
    <details className="mt-2 text-sm text-gray-600">
      <summary className="cursor-pointer font-medium text-gray-700">Technical details</summary>
      <dl className="mt-2 space-y-4">
        <div>
          <dt className="font-medium text-gray-900">Downloaded file SHA-256</dt>
          <dd className="break-all"><code>{fileSha256}</code></dd>
          <dd>{FILE_HASH_EXPLANATION}</dd>
        </div>
        <div>
          <dt className="font-medium text-gray-900">Licence record SHA-256</dt>
          <dd className="break-all"><code>{document.sha256}</code></dd>
          <dd>{RECORD_HASH_EXPLANATION}</dd>
        </div>
      </dl>
    </details>
  </main>;
}
