import type { Metadata } from 'next';
import Link from 'next/link';
import {
  bodyClassName, cardClassName, Eyebrow, primaryButtonClassName, textLinkClassName, VectoraizShell,
} from '@/components/vectoraiz/VectoraizShell';
import { SEARCH_MODEL_SIZE } from '@/lib/vectoraiz/copy';
import {
  FALLBACK_RELEASE_URL, FIRST_APPLE_SIGNED_VERSION, formatDownloadSize, isAppleSigned, loadNativeRelease,
} from '@/lib/vectoraiz/release';

export const revalidate = 900;

const title = 'Download vectorAIz for Mac | ai.market';
const description =
  'Download the free vectorAIz beta for Macs with Apple Silicon and macOS 13 or later. See how to open it the first time.';

export const metadata: Metadata = {
  alternates: { canonical: '/vectoraiz/download' },
  title: { absolute: title },
  description,
  openGraph: { title, description, url: 'https://ai.market/vectoraiz/download', siteName: 'ai.market', images: ['/og/home.png'], type: 'website' },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/home.png'] },
};

export default async function VectoraizDownloadPage() {
  const release = await loadNativeRelease();
  const signed = release && isAppleSigned(release.version);
  return (
    <VectoraizShell current="/vectoraiz/download">
      <Eyebrow>vectorAIz by ai.market</Eyebrow>
      <h1 className="mt-3 text-4xl font-bold text-gray-900">Download vectorAIz for Mac</h1>
      <p className="mt-6 text-lg leading-8 text-gray-600">
        For Macs with Apple Silicon (M1 or later) running macOS 13 or later.
        Free and source-available under the{' '}
        <Link href="/legal/vectoraiz-license" className={textLinkClassName}>Elastic License 2.0</Link>.
      </p>

      <section aria-labelledby="beta-heading" className="mt-8 rounded-2xl border border-amber-300 bg-amber-50 p-6">
        <h2 id="beta-heading" className="text-xl font-semibold text-gray-900">This is a beta</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          {signed ? (
            'This beta is signed with an Apple Developer ID and notarized by Apple.'
          ) : release ? (
            'This beta is not yet signed with an Apple Developer ID or notarized by Apple. macOS will warn you the first time you open it. The steps below show how to open it.'
          ) : (
            'If macOS says it can’t verify the developer, follow the steps below.'
          )}
        </p>
      </section>

      <div className="mt-8">
        {release ? (
          <>
            <a href={release.dmgUrl} className={primaryButtonClassName} data-testid="vectoraiz-dmg">
              Download for Mac (Apple Silicon)
            </a>
            <p className="mt-3 text-sm text-gray-600">
              Version {release.version} · Disk image, {formatDownloadSize(release.dmgBytes)} · From GitHub
            </p>
            <p className="mt-2 text-sm text-gray-600">
              <a href={release.releaseUrl} className={textLinkClassName}>See all files for this version on GitHub</a>
            </p>
          </>
        ) : (
          <>
            <a href={FALLBACK_RELEASE_URL} className={primaryButtonClassName} data-testid="vectoraiz-release-page">
              Download from GitHub
            </a>
            <p className="mt-3 text-sm text-gray-600">
              We couldn’t check for the newest version just now. This opens a vectorAIz Mac release on GitHub.
              Download the file ending in .dmg. The app offers newer versions when it starts.
            </p>
          </>
        )}
      </div>

      <section id="first-open" aria-labelledby="first-open-heading" className={`mt-10 scroll-mt-20 ${cardClassName}`}>
        <h2 id="first-open-heading" className="text-xl font-semibold text-gray-900">First time opening vectorAIz</h2>
        <ol className={`mt-3 list-decimal space-y-3 pl-5 ${bodyClassName}`}>
          <li>Open the downloaded .dmg file and drag vectorAIz to <strong>Applications</strong>.</li>
          <li>
            Open vectorAIz from <strong>Applications</strong>.{' '}
            {signed ? (
              <>macOS may ask once whether to open an app downloaded from the internet. Choose <strong>Open</strong>.</>
            ) : (
              <>
                If macOS says it can’t verify the developer, follow the steps for your version of macOS.
                <ul className="mt-2 list-disc space-y-2 pl-5">
                  <li>
                    <strong>macOS 15 Sequoia or later.</strong> Click <strong>Done</strong>. Open <strong>System Settings</strong>, then <strong>Privacy &amp; Security</strong>.
                    Scroll down and click <strong>Open Anyway</strong> next to the vectorAIz message.
                    Click <strong>Open Anyway</strong> again, then enter an administrator name and password.
                  </li>
                  <li>
                    <strong>macOS 13 or 14.</strong> Control-click vectorAIz in <strong>Applications</strong> and choose <strong>Open</strong>, then <strong>Open</strong> again.
                  </li>
                </ul>
              </>
            )}
          </li>
          <li>In vectorAIz, download the search model ({SEARCH_MODEL_SIZE}) when asked.</li>
          <li>Go to <strong>Library</strong>, enter the folder you want to search and choose <strong>Index folder</strong>.</li>
        </ol>
        {!signed && <p className={`mt-4 ${bodyClassName}`}>Only do this for a copy you downloaded from this page.</p>}
      </section>

      <section id="updates" aria-labelledby="updates-heading" className={`mt-6 scroll-mt-20 ${cardClassName}`}>
        <h2 id="updates-heading" className="text-xl font-semibold text-gray-900">Updates</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          vectorAIz checks for a new version when it starts. When one is available, choose <strong>Install and restart</strong>.
          Nothing downloads or installs until you click. The app checks the update’s signature before it installs it.
        </p>
        <p className={`mt-3 ${bodyClassName}`}>
          {signed ? `If you update from a version before ${FIRST_APPLE_SIGNED_VERSION},` : 'After an update,'}{' '}
          macOS may ask whether vectorAIz can read its saved keys. Choose <strong>Always Allow</strong>.
        </p>
      </section>

      <section id="uninstall" aria-labelledby="uninstall-heading" className={`mt-6 scroll-mt-20 ${cardClassName}`}>
        <h2 id="uninstall-heading" className="text-xl font-semibold text-gray-900">Uninstall</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          Quit vectorAIz and move it from Applications to the Trash. Your library, models and settings stay in the vectorAIz folder in your home folder.
          Delete that folder yourself if you want to remove them.
        </p>
      </section>

      <section id="windows" aria-labelledby="windows-heading" className="mt-6 scroll-mt-20 rounded-2xl bg-[#F7FCFA] p-6">
        <h2 id="windows-heading" className="text-xl font-semibold text-gray-900">Windows and Intel Macs</h2>
        <p className={`mt-3 ${bodyClassName}`}>
          vectorAIz runs on Macs with Apple Silicon only. Working with a Windows estate or team?{' '}
          <Link href="/vectoraiz/estates#windows" className={textLinkClassName}>Ask us about a managed pilot</Link>.
        </p>
      </section>
    </VectoraizShell>
  );
}
