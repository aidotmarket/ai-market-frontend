// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { afterEach, expect, it, vi } from 'vitest';
import TermsAndConditionsPage from './page';
import PricingPage from '@/app/pricing/page';

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const normalizedLegalText = (html: string) => {
  const container = document.createElement('div');
  container.innerHTML = html;
  return (container.textContent ?? '').replace(/\s+/gu, ' ').trim();
};
const effectiveAt = '2026-10-01T00:00:00Z';
const backendDocument = readFileSync('app/legal/terms/terms_v1_1.test.md', 'utf8')
  .replace('{{TERMS_1_1_EFFECTIVE_AT}}', effectiveAt);

function expectLegalLinks(container: ParentNode, disputeSummary: string) {
  const links = [...container.querySelectorAll('a')];
  const privacyUrl = 'https://ai.market/legal/privacy';
  expect(links.filter((link) => link.textContent === privacyUrl).map((link) => link.getAttribute('href')))
    .toEqual([privacyUrl, privacyUrl]);
  for (const [text, href] of [
    ['contact channels we publish', '/support'],
    ['designated Copyright Agent', '#copyright-agent'],
    [disputeSummary, '#disputes'],
  ]) {
    expect(links.find((link) => link.textContent === text)?.getAttribute('href')).toBe(href);
    if (href.startsWith('#')) expect(container.querySelector(href)).not.toBeNull();
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function expectUnavailable() {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(await TermsAndConditionsPage());
  expect(container.textContent).toContain('Terms temporarily unavailable. Please reload this page to try again.');
  expect(container.querySelector('article')).toBeNull();
  expect(container.textContent).not.toContain('Version 1.0');
}

it.each([404, 503])('shows the retry state when /current responds %s', async (status) => {
  vi.stubEnv('API_URL', 'https://api.example');
  const fetchMock = vi.fn().mockResolvedValue({ status, ok: false });
  vi.stubGlobal('fetch', fetchMock);
  await expectUnavailable();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('shows the retry state when the metadata request fails', async () => {
  vi.stubEnv('API_URL', 'https://api.example');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
  await expectUnavailable();
});

it('renders the verified backend marketplace 1.1 document once', async () => {
  vi.stubEnv('API_URL', 'https://api.example');
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.1', terms_hash_sha256: hash(backendDocument), effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' }) })
    .mockResolvedValueOnce({ ok: true, text: async () => backendDocument });
  vi.stubGlobal('fetch', fetchMock);
  const html = renderToStaticMarkup(await TermsAndConditionsPage());
  expect(html.match(/ai.market — Terms and Conditions/g)).toHaveLength(1);
  expect(html.match(/Effective date: 2026-10-01T00:00:00Z · Version 1.1/g)).toHaveLength(1);
  expect(normalizedLegalText(html)).toContain('Listings without a chosen licence are offered under the ai.market Standard Data Licence with AI training permitted, and the seller accepts the ai.market Marketplace Listing Covenant for them.');
  expect(normalizedLegalText(html)).toContain('Privacy Policy: https://ai.market/legal/privacy');
  expect(html).toContain('<h2 id="fees" class="scroll-mt-24">5. Commission, transaction costs, payment, and tax</h2>');
  expect(html.match(/id="fees"/g)).toHaveLength(1);
  expect(html).toContain('<h2>4. What the Platform is, and what it is not</h2>');
  expect(html).not.toContain('fee-explanation-heading');
  expect(html).not.toContain('https://stripe.com/pricing');
  expect(fetchMock.mock.calls[1][0]).toBe('https://api.example/api/v1/legal/terms/document');
});

it('shows the retry state when the current document endpoint fails', async () => {
  vi.stubEnv('API_URL', 'https://api.example');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.1', terms_hash_sha256: hash(backendDocument), effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' }) })
    .mockResolvedValueOnce({ status: 503, ok: false }));
  await expectUnavailable();
});

// ai-market-backend main ffd304083ce921155f3f8efe80ac2ae00cb903cc:app/legal/terms_v1_2.md
const terms12Source = readFileSync('app/legal/terms/terms_v1_2.test.md', 'utf8');
const backendDocument12 = terms12Source.replace('{{TERMS_1_2_EFFECTIVE_AT}}', effectiveAt);
// Point this at app/legal/terms_v1_3.md in the private C1 backend checkout.
const canonicalTerms13Path = process.env.TERMS_1_3_CANONICAL_PATH;

async function expectCanonicalArticle(version: string, markdown: string, documentHash = hash(markdown)) {
  const config = { terms_version: version, terms_hash_sha256: documentHash, effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' };
  vi.stubEnv('API_URL', 'https://api.example');
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => config })
    .mockResolvedValueOnce({ ok: true, text: async () => markdown });
  vi.stubGlobal('fetch', fetchMock);

  const html = renderToStaticMarkup(await TermsAndConditionsPage());
  expect(fetchMock.mock.calls).toEqual([
    ['https://api.example/api/v1/legal/terms/current', { cache: 'no-store', signal: expect.any(AbortSignal) }],
    ['https://api.example/api/v1/legal/terms/document', { cache: 'no-store', signal: expect.any(AbortSignal) }],
  ]);
  const container = document.createElement('div');
  container.innerHTML = html;
  const [article] = container.querySelectorAll('article');
  expect(container.querySelectorAll('article')).toHaveLength(1);
  const originalHtml = renderToStaticMarkup(<ReactMarkdown rehypePlugins={[rehypeSanitize]}>{markdown}</ReactMarkdown>);
  const originalArticle = document.createElement('article');
  originalArticle.innerHTML = originalHtml;
  expect(article.textContent).toBe(originalArticle.textContent);
  expectLegalLinks(article, version === '1.1' ? 'Disputes are yours to sort out' : 'Data quality and licence disputes');
  if (version !== '1.1') {
    const cardDisputeLink = article.querySelector('a[href="#card-proceeds"]');
    expect(cardDisputeLink?.textContent).toBe('Sections 5.3 and 5.4');
    expect(article.querySelector('#card-proceeds')?.textContent).toMatch(/^5\.3 Card proceeds/);
  }

  const licenceTerms = [...article.querySelectorAll('p')].find(p => p.textContent?.startsWith('7.2 '));
  const licenceLinks = [...licenceTerms!.nextElementSibling!.querySelectorAll('a')];
  expect(licenceLinks.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Standard Data Licence', '/licenses/standard/1.1/ai-training'],
    ['Marketplace Listing Covenant', '/licenses/marketplace-listing/1.1'],
  ]);
  expect(article.textContent).toContain(`Effective date: ${effectiveAt} · Version ${version}`);
  return article;
}

it('matches the complete 1.1 article to the canonical fixture', async () => {
  expect(hash(readFileSync('app/legal/terms/terms_v1_1.test.md', 'utf8'))).toBe('1f2c9c8c9f22bc510623d5c91c86c01e5f48ed2afbd8d96701e1417d4d1b69eb');
  await expectCanonicalArticle('1.1', backendDocument);
});

it('matches the complete 1.2 article to the canonical backend document', async () => {
  expect(hash(terms12Source)).toBe('44e09f69faeee3611f47f72b16c97ded8414d2fec1dea52f13eac23a00135cdd');
  // Hash produced by the backend's canonical_terms_document for effectiveAt.
  const article = await expectCanonicalArticle('1.2', backendDocument12, '335029c150ce0603a43887b71b092d2c12a6c956b2c4fdb457465ac2f72ade56');
  expect(article.textContent).toContain('6.1 If you are introduced to a counterparty through ai.market, you must transact through ai.market.');
  expect(article.textContent).toContain('☐ Box 2 — Staying on the platform. I understand that if I am introduced to a counterparty through ai.market');
});

it.skipIf(!canonicalTerms13Path)('matches the complete 1.3 article to the private C1 canonical backend document', async () => {
  const source = readFileSync(canonicalTerms13Path!, 'utf8');
  // ai-market-backend build/terms-v1-3-c1 at 41352e89f183137a0d8ac3e8beef33a1917aabed.
  expect(hash(source)).toBe('b508d1cf58946ccdc55e26e2c9d8d6175fe3f54f6663d65892ee77be23c41922');
  const markdown = source.replace('{{TERMS_1_3_EFFECTIVE_AT}}', effectiveAt).replaceAll('[effective date]', effectiveAt);
  const article = await expectCanonicalArticle('1.3', markdown, '71ab68c637403062ad636bd3fec57d60aac52387cdce3c77b81fac53e2c6f097');
  expect(article.textContent?.split(effectiveAt)).toHaveLength(3);
  const section61 = [...article.querySelectorAll('p')].find(node => node.textContent?.startsWith('6.1 '))?.textContent?.split('\n')[0];
  const box2 = [...article.querySelectorAll('li')].map(node => node.textContent?.trim()).find(text => text?.startsWith('☐ Box 2 '));
  // Hashes of the heading and Box 2 in APPROVED-WORDING.md (SHA-256 prefix 06ae0527).
  expect(hash(section61 ?? '')).toBe('8f6a000be88b59f608414c2225fe6b746de6725c270a55d851206bf7c9bbbf3c');
  expect(hash(box2 ?? '')).toBe('7a1a57c81419379bbebe10335fe9289adcff015788d6ca2aca9451259e92362f');
});

it('shows the same approved fee example after the Terms 1.2 article and on Pricing', async () => {
  vi.stubEnv('API_URL', 'https://api.example');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.2', terms_hash_sha256: hash(backendDocument12), effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' }) })
    .mockResolvedValueOnce({ ok: true, text: async () => backendDocument12 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.2' }) }));

  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(await TermsAndConditionsPage());
  const note = container.querySelector('article + aside')!;
  const heading = note.querySelector('h2');
  expect(heading?.textContent).toBe('Fees explained (not part of the Terms)');
  expect(note.getAttribute('aria-labelledby')).toBe(heading?.id);

  const [pricing, example] = note.querySelectorAll('p');
  expect(pricing.textContent).toBe('Stripe pricing');
  const stripeLink = pricing.querySelector('a');
  expect(stripeLink?.getAttribute('href')).toBe('https://stripe.com/pricing');
  expect(stripeLink?.target).toBe('_blank');
  expect(stripeLink?.rel).toBe('noopener noreferrer');
  expect(example.textContent).toBe("Example: on a $1,000 sale, ai.market's 5% commission is $50 and the card fee is about 2.9% + 30¢ (about $29), so the seller receives about $921. This is an example; the actual card fee varies.");
  const pricingPage = document.createElement('div');
  pricingPage.innerHTML = renderToStaticMarkup(await PricingPage());
  expect([...pricingPage.querySelectorAll('p')].map((paragraph) => paragraph.textContent)).toContain(example.textContent);
});

it('renders the hash-verified 1.2 document without old fee or hold wording', async () => {
  vi.stubEnv('API_URL', 'https://api.example');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.2', terms_hash_sha256: hash(backendDocument12), effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' }) })
    .mockResolvedValueOnce({ ok: true, text: async () => backendDocument12 }));
  const html = renderToStaticMarkup(await TermsAndConditionsPage());
  expect(html).toContain('Version 1.2');
  expect(html).toContain('48-hour post-confirmation hold');
  expect(html).toContain('seller pays the actual Stripe card processing fee');
  expect(html).toContain('<h2 id="fees" class="scroll-mt-24">5. Commission, transaction costs, payment, and tax</h2>');
  expect(html.match(/id="fees"/g)).toHaveLength(1);
  expect(html).not.toContain('The buyer pays the transaction costs.');
  expect(html).not.toContain('Card money is held until the refund window closes');
});

it.each(['tampered', 'old document', 'old heading'])('shows the retry state for 1.2 with %s', async (scenario) => {
  vi.stubEnv('API_URL', 'https://api.example');
  const text = scenario === 'old document' ? backendDocument : scenario === 'old heading' ? backendDocument12.replace('Version 1.2', 'Version 1.1') : backendDocument12 + 'changed';
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.2', terms_hash_sha256: scenario === 'tampered' ? hash(backendDocument12) : hash(text), effective_at: effectiveAt, text_url: '/api/v1/legal/terms/document' }) })
    .mockResolvedValueOnce({ ok: true, text: async () => text }));
  await expectUnavailable();
});
