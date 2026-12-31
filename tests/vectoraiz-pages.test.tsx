// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { deflateRawSync } from 'node:zlib';
import { Blob as NodeBlob } from 'node:buffer';
import { DecompressionStream as NodeDecompressionStream } from 'node:stream/web';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import VectoraizPage, { metadata as homeMetadata } from '@/app/vectoraiz/page';
import SellDataPage from '@/app/sell-data/page';
import ForDataProvidersPage from '@/app/for-data-providers/page';
import VectoraizDownloadPage, { metadata as downloadMetadata, revalidate } from '@/app/vectoraiz/download/page';
import VectoraizDocsPage, { metadata as docsMetadata } from '@/app/vectoraiz/docs/page';
import VectoraizEstatesPage, { metadata as estatesMetadata } from '@/app/vectoraiz/estates/page';
import VectoraizLicensePage, { metadata as licenseMetadata } from '@/app/legal/vectoraiz-license/page';
import PrivacyNoticePage from '@/app/legal/privacy/page';
import TermsAndConditionsPage from '@/app/legal/terms/page';
import { VECTORAIZ_LICENSE_SHA256, VECTORAIZ_LICENSE_TEXT } from '@/lib/vectoraiz/license';
import {
  FALLBACK_NATIVE_TAG, FALLBACK_RELEASE_URL, isAppleSigned, selectNativeRelease, VECTORAIZ_RELEASES_API,
} from '@/lib/vectoraiz/release';
import { captureHandoff, clearHandoff, consumeHandoff } from '@/lib/vectoraizHandoff';

vi.mock('next/font/local', () => ({ default: () => ({ className: 'font' }) }));
vi.mock('@/lib/publicTermsVersion', () => ({ getPublicTermsVersion: async () => '1.3' }));
vi.mock('@/components/SupportPrivateBoundary', () => ({ SupportPrivateBoundary: ({ children }: { children: React.ReactNode }) => children }));
import RootLayout from '@/app/layout';

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function nativeRelease(version: string, extra: Record<string, unknown> = {}) {
  const tag = `native-v${version}`;
  return {
    tag_name: tag, draft: false, prerelease: false,
    html_url: `https://github.com/aidotmarket/vectoraiz/releases/tag/${tag}`,
    published_at: '2026-12-18T05:31:24Z',
    assets: [
      { name: 'latest.json', size: 809, browser_download_url: `https://github.com/aidotmarket/vectoraiz/releases/download/${tag}/latest.json` },
      { name: `vectorAIz_${version}_aarch64.dmg`, size: 185989475, browser_download_url: `https://github.com/aidotmarket/vectoraiz/releases/download/${tag}/vectorAIz_${version}_aarch64.dmg` },
    ],
    ...extra,
  };
}
// Mirrors the real release list order: Docker v1.20 releases sit around the native one.
const dockerRelease = (tag: string, prerelease = false) => ({
  tag_name: tag, draft: false, prerelease,
  html_url: `https://github.com/aidotmarket/vectoraiz/releases/tag/${tag}`,
  published_at: '2027-01-01T00:00:00Z',
  assets: [{ name: 'install-mac.sh', size: 100, browser_download_url: `https://github.com/aidotmarket/vectoraiz/releases/download/${tag}/install-mac.sh` }],
});
const REAL_SHAPED_LIST = [
  dockerRelease('v1.20.42-rc.6', true),
  nativeRelease('0.0.32'),
  dockerRelease('v1.20.49'),
  dockerRelease('v1.20.48'),
];

function mockGitHub(body: unknown, ok = true) {
  const fetchMock = vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 503, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderAsync(node: Promise<React.ReactElement> | React.ReactElement) {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(await node);
  return container;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('links to vectorAIz for data providers', () => {
  it('links from Sell Data', async () => {
    const page = await renderAsync(SellDataPage());
    expect(page.querySelector('a[href="/vectoraiz"]')?.textContent).toBe('vectorAIz');
  });

  it('links from For data providers', async () => {
    const page = await renderAsync(<ForDataProvidersPage />);
    expect(page.querySelector('a[href="/vectoraiz"]')?.textContent).toBe('vectorAIz');
  });
});

describe('vectorAIz routes are served on ai.market', () => {
  it.each(['/vectoraiz', '/vectoraiz/download', '/vectoraiz/docs', '/vectoraiz/estates', '/legal/vectoraiz-license'])(
    '%s answers 200 without a redirect', async (path) => {
      const { default: nextConfig } = await import('@/next.config');
      const response = await unstable_getResponseFromNextConfig({ url: `https://ai.market${path}`, nextConfig });
      expect(response.status).toBe(200);
      expect(response.headers.get('location')).toBeNull();
    });

  it('sends /vectoraiz/ to /vectoraiz on ai.market itself, not to vectoraiz.com', async () => {
    const { default: nextConfig } = await import('@/next.config');
    const response = await unstable_getResponseFromNextConfig({ url: 'https://ai.market/vectoraiz/', nextConfig });
    expect(response.status).toBe(308);
    expect(new URL(response.headers.get('location')!, 'https://ai.market').href).toBe('https://ai.market/vectoraiz');
  });

  it('has no redirect to vectoraiz.com left in the config', async () => {
    const { default: nextConfig } = await import('@/next.config');
    const redirects = await nextConfig.redirects!();
    expect(JSON.stringify(redirects)).not.toMatch(/vectoraiz/i);
  });
});

describe('metadata', () => {
  it.each([
    ['/vectoraiz', homeMetadata, 'vectorAIz by ai.market | Private Local File Search for Mac'],
    ['/vectoraiz/download', downloadMetadata, 'Download vectorAIz for Mac | ai.market'],
    ['/vectoraiz/docs', docsMetadata, 'vectorAIz docs: setup, storage and privacy | ai.market'],
    ['/vectoraiz/estates', estatesMetadata, 'Recover Value from Estate and Company Data | vectorAIz by ai.market'],
    ['/legal/vectoraiz-license', licenseMetadata, 'vectorAIz licence: Elastic License 2.0 | ai.market'],
  ] as const)('%s has title, description, canonical and Open Graph', (path, metadata, title) => {
    expect(metadata.title).toEqual({ absolute: title });
    expect(typeof metadata.description).toBe('string');
    expect((metadata.description as string).length).toBeGreaterThan(50);
    expect((metadata.description as string).length).toBeLessThanOrEqual(170);
    expect(metadata.alternates?.canonical).toBe(path);
    expect(metadata.openGraph?.url).toBe(`https://ai.market${path}`);
    expect(metadata.openGraph?.title).toBe(title);
    expect(metadata.openGraph?.description).toBe(metadata.description);
  });

  it('caches the download page for 15 minutes so a new release shows up without a deploy', () => {
    expect(revalidate).toBe(900);
  });
});

describe('overview page', () => {
  it('publishes SoftwareApplication JSON-LD that matches the visible page', () => {
    const { container } = render(<VectoraizPage />);
    const scripts = [...container.querySelectorAll('script[type="application/ld+json"]')];
    expect(scripts).toHaveLength(1);
    const [app, breadcrumbs] = JSON.parse(scripts[0].textContent!);
    expect(app).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'vectorAIz',
      url: 'https://ai.market/vectoraiz',
      downloadUrl: 'https://ai.market/vectoraiz/download',
      operatingSystem: 'macOS 13 or later (Apple Silicon)',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      license: 'https://ai.market/legal/vectoraiz-license',
      softwareHelp: 'https://ai.market/vectoraiz/docs',
      publisher: { '@type': 'Organization', name: 'AIMARKET LLC', url: 'https://ai.market' },
    });
    expect(app.description).toBe(homeMetadata.description);
    expect(JSON.stringify(app)).not.toMatch(/notari|App Store|softwareVersion/i);
    expect(breadcrumbs['@type']).toBe('BreadcrumbList');
  });

  it('keeps the anchors the old vectoraiz.com routes map to', () => {
    const { container } = render(<VectoraizPage />);
    for (const id of ['features', 'allai', 'privacy']) expect(container.querySelector(`#${id}`)).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('Private local search for messy folders on your Mac');
    const download = [...container.querySelectorAll('a')].find(a => a.textContent === 'Download for Mac (Apple Silicon)');
    expect(download?.getAttribute('href')).toBe('/vectoraiz/download');
  });

  it('says exactly what leaves the Mac instead of "nothing is uploaded"', () => {
    const { container } = render(<VectoraizPage />);
    const privacy = container.querySelector('#privacy')!.textContent!;
    for (const host of ['huggingface.co', 'github.com', 'api.anthropic.com', 'api.openai.com']) expect(privacy).toContain(host);
    expect(privacy).toContain('It sends nothing to ai.market.');
    expect(container.textContent).not.toMatch(/nothing is uploaded/i);
  });
});

describe('download link', () => {
  it.each([
    ['0.0.9', false], ['0.0.32', false], ['0.0.33', true], ['0.0.34', true], ['0.1.0', true],
  ] as const)('compares %s numerically against the first Apple-signed version', (version, signed) => {
    expect(isAppleSigned(version)).toBe(signed);
  });

  it('picks the native release and never an old v1.20 Docker release', () => {
    const release = selectNativeRelease(REAL_SHAPED_LIST)!;
    expect(release.tag).toBe('native-v0.0.32');
    expect(release.dmgUrl).toBe('https://github.com/aidotmarket/vectoraiz/releases/download/native-v0.0.32/vectorAIz_0.0.32_aarch64.dmg');
  });

  it('prefers the highest published native version and skips drafts, prereleases and odd assets', () => {
    const list = [
      nativeRelease('0.0.40', { draft: true }),
      nativeRelease('0.0.39', { prerelease: true }),
      nativeRelease('0.0.38', { assets: [] }),
      nativeRelease('0.0.37', { html_url: 'https://example.com/fake' }),
      nativeRelease('0.0.36', { assets: [{ name: 'vectorAIz_0.0.36_aarch64.dmg', size: 1, browser_download_url: 'https://example.com/evil.dmg' }] }),
      nativeRelease('0.0.33-rc.1'),
      nativeRelease('0.0.32'),
      nativeRelease('0.0.34'),
      dockerRelease('v1.20.99'),
    ];
    expect(selectNativeRelease(list)?.tag).toBe('native-v0.0.34');
    expect(selectNativeRelease([dockerRelease('v1.20.49')])).toBeNull();
    expect(selectNativeRelease({ message: 'API rate limit exceeded' })).toBeNull();
  });

  it('links the disk image found on GitHub', async () => {
    const fetchMock = mockGitHub(REAL_SHAPED_LIST);
    const container = await renderAsync(VectoraizDownloadPage());
    expect(fetchMock).toHaveBeenCalledWith(VECTORAIZ_RELEASES_API, expect.objectContaining({ next: { revalidate: 900 } }));
    const button = container.querySelector('[data-testid="vectoraiz-dmg"]')!;
    expect(button.textContent).toBe('Download for Mac (Apple Silicon)');
    expect(button.getAttribute('href')).toBe('https://github.com/aidotmarket/vectoraiz/releases/download/native-v0.0.32/vectorAIz_0.0.32_aarch64.dmg');
    expect(container.textContent).toContain('Version 0.0.32 · Disk image, 186 MB · From GitHub');
    expect(container.innerHTML).not.toMatch(/v1\.20|releases\/latest/);
  });

  it.each([
    ['GitHub is down', () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))],
    ['GitHub refuses', () => mockGitHub({}, false)],
    ['no releases', () => mockGitHub([])],
    ['only Docker releases', () => mockGitHub([dockerRelease('v1.20.49')])],
  ])('falls back to a native release page when %s', async (_label, setup) => {
    setup();
    const container = await renderAsync(VectoraizDownloadPage());
    const link = container.querySelector('[data-testid="vectoraiz-release-page"]')!;
    expect(link.getAttribute('href')).toBe(FALLBACK_RELEASE_URL);
    expect(FALLBACK_RELEASE_URL).toBe(`https://github.com/aidotmarket/vectoraiz/releases/tag/${FALLBACK_NATIVE_TAG}`);
    expect(FALLBACK_NATIVE_TAG).toBe('native-v0.0.33');
    expect(container.innerHTML).not.toMatch(/v1\.20|releases\/latest/);
    const text = container.textContent!;
    expect(text).toContain('This is a beta');
    expect(text).toContain('This beta is signed with an Apple Developer ID and notarized by Apple.');
    expect(text).toContain('Open vectorAIz from Applications. macOS may ask once whether to open an app downloaded from the internet. Choose Open.');
    expect(text).not.toMatch(/not yet signed|macOS will warn|verify the developer|Open Anyway|Privacy & Security|Control-click|Only do this|Version 0\./i);
  });

  it.each(['0.0.9', '0.0.32'])('keeps the unsigned beta instructions for %s', async version => {
    mockGitHub([nativeRelease(version)]);
    const container = await renderAsync(VectoraizDownloadPage());
    const text = container.textContent!;
    expect(text).toContain('This is a beta');
    expect(text).toContain('This beta is not yet signed with an Apple Developer ID or notarized by Apple.');
    expect(text).toContain('macOS will warn you the first time you open it.');
    expect(text).toContain('Open Anyway');
    expect(text).toContain('Control-click vectorAIz');
    expect(text).toContain('Only do this for a copy you downloaded from this page.');
    expect(text).not.toMatch(/is signed|downloaded from the internet/i);
    expect(text.replace('not yet signed with an Apple Developer ID or notarized by Apple', '')).not.toMatch(/notari/i);
    expect(text).not.toMatch(/App Store/i);
  });

  it.each(['0.0.33', '0.0.34', '0.1.0'])('shows only the signed beta instructions for %s', async version => {
    mockGitHub([...REAL_SHAPED_LIST, nativeRelease(version)]);
    const container = await renderAsync(VectoraizDownloadPage());
    const text = container.textContent!;
    expect(text).toContain(`Version ${version} ·`);
    expect(text).toContain('This is a beta');
    expect(text.match(/This beta is signed with an Apple Developer ID and notarized by Apple\./g)).toHaveLength(1);
    expect(text).toContain('Open the downloaded .dmg file and drag vectorAIz to Applications.');
    expect(text).toContain('Open vectorAIz from Applications. macOS may ask once whether to open an app downloaded from the internet. Choose Open.');
    expect(text).not.toMatch(/unsigned|not yet signed|macOS will warn|verify the developer|Open Anyway|Privacy & Security|Control-click|Only do this/i);
    expect(text).toContain('If you update from a version before 0.0.33, macOS may ask whether vectorAIz can read its saved keys. Choose Always Allow.');
  });
});

describe('copy rules on every vectorAIz page', () => {
  async function allPages() {
    mockGitHub(REAL_SHAPED_LIST);
    return [
      ['overview', await renderAsync(<VectoraizPage />)],
      ['download', await renderAsync(VectoraizDownloadPage())],
      ['docs', await renderAsync(<VectoraizDocsPage />)],
      ['estates', await renderAsync(<VectoraizEstatesPage />)],
    ] as const;
  }

  it('has no em-dashes, semicolons or forbidden claims', async () => {
    for (const [name, page] of await allPages()) {
      const text = page.textContent!;
      expect(text, name).not.toContain('—');
      expect(text, name).not.toContain(';');
      expect(text, name).not.toMatch(/Spirit|GDPR|HIPAA|anonymi[sz]|App Store|guarantee|buyers are waiting/i);
      expect(text, name).not.toMatch(/\bleverage|seamless|robust|unlock|empower|streamline\b/i);
    }
  });

  it('marks the estate tools as a pilot that is not in the public download', () => {
    const { container } = render(<VectoraizEstatesPage />);
    const pilot = container.querySelector('#pilot')!.textContent!;
    expect(pilot).toContain('Estate tools are a pilot. They are not in the public download.');
    expect(container.querySelector('#windows')).not.toBeNull();
  });

  it('keeps the docs anchors', () => {
    const { container } = render(<VectoraizDocsPage />);
    for (const id of ['quick-start', 'files', 'models', 'storage', 'network', 'claude-desktop', 'faq']) {
      expect(container.querySelector(`#${id}`), id).not.toBeNull();
    }
    expect(container.textContent).toContain('634,553,760 bytes');
  });
});

describe('licence page', () => {
  it('shows exactly the stored copy of LICENSE from the app repository', () => {
    const stored = readFileSync('lib/vectoraiz/LICENSE.native-v0.0.32.txt');
    expect(sha256(stored)).toBe(VECTORAIZ_LICENSE_SHA256);
    expect(VECTORAIZ_LICENSE_TEXT).toBe(stored.toString('utf8'));
    expect(VECTORAIZ_LICENSE_TEXT.startsWith('Elastic License 2.0 (ELv2)\n')).toBe(true);
    // The only markdown marks in this LICENSE are headings, bold and italics: no links or lists.
    expect(VECTORAIZ_LICENSE_TEXT).not.toMatch(/\[[^\]]*\]\(|^\s*([-+]|\d+\.)\s|^#{3,}\s|^>|`|_/m);
    const withoutMarks = VECTORAIZ_LICENSE_TEXT.replace(/^## /gm, '').replace(/\*\*/g, '').replace(/\*/g, '');
    const { container } = render(<VectoraizLicensePage />);
    const license = container.querySelector('#license-text')!;
    const blocks = Array.from(license.children);
    expect(blocks.map(block => block.textContent).join('\n\n') + '\n').toBe(withoutMarks);
    expect(license.textContent).not.toMatch(/[#*]/);
    expect(blocks.every(block => ['H2', 'P'].includes(block.tagName))).toBe(true);
    expect(Array.from(license.querySelectorAll('h2'), heading => heading.textContent)).toEqual([
      'Acceptance', 'Copyright License', 'Limitations', 'Patents', 'Notices', 'No Other Rights',
      'Termination', 'No Liability', 'Definitions',
    ]);
    expect(blocks[0].tagName).toBe('P');
    expect(blocks[0].textContent).toBe('Elastic License 2.0 (ELv2)');
    expect(Array.from(license.querySelectorAll('strong'), term => term.textContent)).toEqual([
      'licensor', 'software', 'you', 'your company', 'control', 'your licenses', 'use', 'trademark',
    ]);
    expect(license.querySelectorAll('em')).toHaveLength(1);
    expect(license.querySelector('em')!.textContent).toMatch(/^As far as the law allows,[\s\S]*legal claim\.$/);
    expect(license.querySelector('h2')!.closest('main')!.querySelectorAll('h1')).toHaveLength(1);
  });
});

describe('legal sections sit outside the versioned texts', () => {
  it('adds #vectoraiz after the dated Privacy Notice and leaves the notice byte-identical', () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', '');
    const { container } = render(<PrivacyNoticePage />);
    const section = container.querySelector('section#vectoraiz')!;
    expect(section).not.toBeNull();
    expect(container.textContent).toContain('Last Updated: December 24, 2026');
    expect(section.closest('.prose')).toBeNull();
    expect(section.textContent).toContain('It is separate from the Privacy Notice above.');
    section.remove();
    // S2217 added only the screenshot section and the new date; take both back out.
    const screenshots = container.querySelector('h2#support-screenshots')!;
    screenshots.nextElementSibling!.remove();
    screenshots.remove();
    const dated = Array.from(container.querySelectorAll('p')).find(p => p.textContent === 'Last Updated: December 24, 2026')!;
    dated.textContent = 'Last Updated: December 11, 2026';
    // Hash of the same render on main (51d692686) before this change.
    expect(sha256(container.firstElementChild!.innerHTML)).toBe('e4a52f02921688766a40a712e061cd9e1bbd5d867d54acfd1fe9e1b1cef05d32');
  });

  it('privacy section names every connection the app makes', () => {
    const { container } = render(<PrivacyNoticePage />);
    const text = container.querySelector('#vectoraiz')!.textContent!;
    for (const fact of ['huggingface.co', 'github.com', 'api.anthropic.com', 'api.openai.com', 'keychain', 'local channel',
      'When you save the key, vectorAIz checks it with that provider.',
      'You can also connect another app on your Mac that runs a local MCP server.',
      'That app can read whole documents in your library, and its provider handles what it reads.',
      'It sends nothing to ai.market.', 'We receive no information from the app.',
      'Preparing data for sale on ai.market is not part of the public download of vectorAIz.']) expect(text).toContain(fact);
    // The overview and the docs show the same list, including other AI apps.
    cleanup();
    const overview = render(<VectoraizPage />).container.querySelector('#privacy')!.textContent!;
    cleanup();
    const docs = render(<VectoraizDocsPage />).container.querySelector('#network')!.textContent!;
    for (const surface of [overview, docs]) {
      expect(surface).toContain('AI apps (optional)');
      expect(surface).toContain('You can also connect another app on your Mac that runs a local MCP server.');
      expect(surface).toContain('When you save the key, vectorAIz checks it with that provider.');
    }
  });

  it('leaves the versioned terms documents and their hashes unchanged', () => {
    expect(sha256(readFileSync('app/legal/terms/terms_v1_1.test.md'))).toBe('1f2c9c8c9f22bc510623d5c91c86c01e5f48ed2afbd8d96701e1417d4d1b69eb');
    expect(sha256(readFileSync('app/legal/terms/terms_v1_2.test.md'))).toBe('44e09f69faeee3611f47f72b16c97ded8414d2fec1dea52f13eac23a00135cdd');
    expect(sha256(readFileSync('app/legal/terms/terms_v1_3.test.md'))).toBe('b508d1cf58946ccdc55e26e2c9d8d6175fe3f54f6663d65892ee77be23c41922');
  });

  it('renders the verified terms unchanged and puts #vectoraiz outside the article', async () => {
    const markdown = readFileSync('app/legal/terms/terms_v1_3.test.md', 'utf8').replace('{{TERMS_1_3_EFFECTIVE_AT}}', '2026-12-01T00:00:00Z');
    const effective = /Effective date: (\S+) · Version 1\.3/.exec(markdown)?.[1];
    vi.stubEnv('API_URL', 'https://api.example');
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ terms_version: '1.3', terms_hash_sha256: sha256(markdown), effective_at: effective, text_url: '/api/v1/legal/terms/document' }) })
      .mockResolvedValueOnce({ ok: true, text: async () => markdown }));
    const container = await renderAsync(TermsAndConditionsPage());
    const article = container.querySelector('article')!;
    expect(article).not.toBeNull();
    expect(article.querySelector('#vectoraiz')).toBeNull();
    expect(article.textContent).not.toMatch(/vectorAIz/);
    const section = container.querySelector('section#vectoraiz')!;
    expect(section.textContent).toContain('It is not part of the versioned Terms and Conditions above and does not change them.');
    expect(section.querySelector('a[href="/legal/vectoraiz-license"]')).not.toBeNull();
  });

  it('keeps #vectoraiz on the terms page while the versioned terms cannot load', async () => {
    vi.stubEnv('API_URL', '');
    vi.stubEnv('NEXT_PUBLIC_API_URL', '');
    const container = await renderAsync(TermsAndConditionsPage());
    expect(container.textContent).toContain('Terms temporarily unavailable.');
    expect(container.querySelector('section#vectoraiz')).not.toBeNull();
  });
});

describe('app-to-website handoff', () => {
  it('pins the handoff code including the private agent route exclusions', () => {
    expect(sha256(readFileSync('lib/vectoraizHandoff.ts'))).toBe('3481ab22fd2028372c933ca7d9698ade0b5898a3295146b8cf0bffe88eca4892');
    expect(sha256(readFileSync('components/seller-workspace/VectoraizImport.tsx'))).toBe('1cc87d5079aec6c2b322fe0a01b8568f838c3c4bc315b8127b76ca3ca9cc06dd');
    expect(sha256(readFileSync('app/layout.tsx'))).toBe('dac8f6ac984d85549472408d772d53c438a176aa5d684838268973cfb13d9a3b');
    expect(sha256(readFileSync('components/SupportPrivateBoundary.tsx'))).toBe('d31ec131a6245deddfe6864d38a8e8c39bf564289012216d8ecb3e69466016bc');
  });

  describe('on the new pages', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { version: 1, pack_id: id, draft: { title: 'Pack', brief: '', description: '', category: '', tags: '' }, files: [{ size: 1, sha256: 'a'.repeat(64) }] };
    const encoded = deflateRawSync(JSON.stringify(payload)).toString('base64url');
    beforeEach(() => {
      sessionStorage.clear(); clearHandoff();
      vi.stubGlobal('Blob', NodeBlob); vi.stubGlobal('DecompressionStream', NodeDecompressionStream);
    });
    afterEach(() => { delete window.__vectoraizEntry; });

    it.each(['/agent-claims/' + id, '/dashboard/agents'])('ignores the query and fragment on %s', async path => {
      const html = renderToStaticMarkup(RootLayout({ children: <p>Page</p> }));
      const script = new DOMParser().parseFromString(html, 'text/html').querySelector('head script')!;
      const location = path + '?keep=yes#vz=' + encoded;
      window.history.replaceState(null, '', location);
      new Function('window', 'location', 'history', script.textContent!)(window, window.location, window.history);
      await captureHandoff();
      expect(window.__vectoraizEntry).toBeUndefined();
      expect(window.location.pathname + window.location.search + window.location.hash).toBe(location);
      expect(sessionStorage.length).toBe(0);
    });

    it.each(['/vectoraiz', '/vectoraiz/download', '/vectoraiz/docs', '/vectoraiz/estates'])(
      'strips a #vz= fragment on %s and keeps nothing, as on any other public page', async (path) => {
        const html = renderToStaticMarkup(RootLayout({ children: <p>Page</p> }));
        const script = new DOMParser().parseFromString(html, 'text/html').querySelector('head script')!;
        window.history.replaceState({ __NA: true }, '', `${path}?keep=yes#vz=${encoded}`);
        new Function('window', 'location', 'history', script.textContent!)(window, window.location, window.history);
        expect(window.location.hash).toBe('');
        expect(window.location.search).toBe('?keep=yes');
        await captureHandoff();
        expect(await consumeHandoff(id, path)).toBeNull();
        expect(sessionStorage.length).toBe(0);
      });
  });
});
