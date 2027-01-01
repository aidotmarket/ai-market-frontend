'use client';

import { Suspense, useState } from 'react';
import type { MouseEventHandler } from 'react';
import Link from 'next/link';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import NotificationCenter from '@/components/NotificationCenter';
import { TermsSignUpLink } from '@/components/TermsSignUpLink';
import NewsletterForm from '@/components/NewsletterForm';
import { isRequestId } from '@/lib/buyer-request-publication';
import { canonicalRequestResponsePath } from '@/lib/redirect';
import { MARKETPLACE_LISTING_COVENANT_PATH, STANDARD_DATA_LICENCE_PATH } from '@/lib/publicLegalDocuments';

const footerLinkSections = [
  {
    title: 'Marketplace',
    links: [
      { label: 'Find Data', href: '/find-data' },
      { label: 'Sell Data', href: '/sell-data' },
      { label: 'Pricing', href: '/pricing' },
      { label: 'Browse Data', href: '/listings' },
      { label: 'Buyer Requests', href: '/requests' },
      { label: 'Partner Program', href: '/partner' },
      { label: 'How we verify data', href: '/verified' },
      { label: 'Blog', href: '/blog' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { label: 'The Protocol', href: '/protocol' },
      { label: 'AIM Data', href: '/aim-data' },
      { label: 'vectorAIz', href: '/vectoraiz' },
    ],
  },
  {
    title: 'Support',
    links: [
      { label: 'Contact and Support', href: '/support' },
      { label: 'Become a Partner', href: '/partner' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'Management Team', href: '/management-team' },
      { label: 'Investors', href: '/investors' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Terms', href: '/legal/terms' },
      { label: 'Acceptance and disputes', href: '/legal/acceptance-and-disputes' },
      { label: 'Standard Data Licence', href: STANDARD_DATA_LICENCE_PATH },
      { label: 'Marketplace Listing Covenant', href: MARKETPLACE_LISTING_COVENANT_PATH },
      { label: 'Privacy Notice', href: '/legal/privacy' },
      { label: 'Cookie Policy', href: '/legal/cookies' },
    ],
  },
];

function SignUpAction({
  preserveTermsRedirect,
  className,
  onClick,
}: {
  preserveTermsRedirect: boolean;
  className: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const fallback = (
    <Link href="/register" className={className} onClick={onClick}>
      Sign up
    </Link>
  );

  if (!preserveTermsRedirect) return fallback;

  return (
    <Suspense fallback={fallback}>
      <TermsSignUpLink className={className} onClick={onClick} />
    </Suspense>
  );
}

type SignInLinkProps = {
  className: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
};

function RequestSignInLink({ requestId, ...props }: SignInLinkProps & { requestId: string }) {
  const searchParams = useSearchParams();
  const [responseId, duplicateResponseId] = searchParams?.getAll('response_id') ?? [];
  const returnPath = canonicalRequestResponsePath(requestId, duplicateResponseId === undefined ? responseId : undefined);
  const href = returnPath ? `/login?redirect=${encodeURIComponent(returnPath)}` : '/login';
  return <Link href={href} {...props}>Sign in</Link>;
}

function SignInAction({ requestId, ...props }: SignInLinkProps & { requestId?: string }) {
  const fallback = <Link href="/login" {...props}>Sign in</Link>;
  if (!requestId || !isRequestId(requestId)) return fallback;

  return (
    <Suspense fallback={fallback}>
      <RequestSignInLink requestId={requestId} {...props} />
    </Suspense>
  );
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, logout } = useAuthStore();
  const router = useRouter();
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isKeystatic = pathname?.startsWith("/keystatic");
  const preserveTermsRedirect = pathname === '/legal/terms';
  const requestId = pathname?.match(/^\/requests\/([^/]+)\/?$/)?.[1];
  const isAdminEmail = user?.email === 'max@ai.market';

  const handleLogout = async () => {
    await logout();
    router.push('/');
  };

  if (isKeystatic) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-gray-200 bg-white sticky top-0 z-40">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <Link href="/" aria-label="ai.market home">
              <img src="/logo.svg" alt="ai.market" className="h-8" />
            </Link>

            <nav className="hidden md:flex items-center gap-6">
              <Link href="/find-data" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Find Data</Link>
              {/* Use a document navigation so this entry point can reach the board without the client router. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/requests" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Buyer Requests</a>
              <Link href="/sell-data" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Sell Data</Link>
              <Link href="/pricing" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Pricing</Link>
              <Link href="/protocol" className="text-sm text-[#666666] hover:text-[#1A1A1A]">The Protocol</Link>
              <Link href="/blog" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Blog</Link>
              {isAdminEmail && (
                <Link href="/keystatic" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Admin</Link>
              )}
              {isAuthenticated && (
                <Link href="/dashboard" className="text-sm text-[#666666] hover:text-[#1A1A1A]">Dashboard</Link>
              )}
            </nav>

            <div className="hidden md:flex items-center gap-3">
              {isAuthenticated ? (
                <div className="flex items-center gap-3">
                  <NotificationCenter enabled={isAuthenticated} />
                  <span className="text-sm text-gray-600">{user?.first_name || user?.email}</span>
                  <button onClick={handleLogout} className="text-sm text-gray-500 hover:text-gray-700">Log out</button>
                </div>
              ) : (
                <>
                  <SignInAction requestId={requestId} className="text-sm text-gray-600 hover:text-gray-900" />
                  <SignUpAction
                    preserveTermsRedirect={preserveTermsRedirect}
                    className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] transition-colors"
                  />
                </>
              )}
            </div>

            <button
              className="md:hidden p-2 text-gray-600"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle menu"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-menu"
            >
              <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                {mobileMenuOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
          </div>

          {mobileMenuOpen && (
            <div id="mobile-nav-menu" className="md:hidden border-t border-gray-200 py-3 space-y-2">
              <Link href="/find-data" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Find Data</Link>
              <Link href="/requests" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Buyer Requests</Link>
              <Link href="/sell-data" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Sell Data</Link>
              <Link href="/pricing" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Pricing</Link>
              <Link href="/protocol" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>The Protocol</Link>
              <Link href="/blog" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Blog</Link>
              {isAdminEmail && (
                <Link href="/keystatic" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Admin</Link>
              )}
              {isAuthenticated ? (
                <>
                  <div className="px-2 py-2">
                    <NotificationCenter enabled={isAuthenticated} />
                  </div>
                  <Link href="/dashboard" className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)}>Dashboard</Link>
                  <button onClick={() => { handleLogout(); setMobileMenuOpen(false); }} className="block w-full text-left px-2 py-2 text-sm text-gray-500 hover:text-gray-700">Log out</button>
                </>
              ) : (
                <>
                  <SignInAction requestId={requestId} className="block px-2 py-2 text-sm text-gray-600 hover:text-gray-900" onClick={() => setMobileMenuOpen(false)} />
                  <SignUpAction
                    preserveTermsRedirect={preserveTermsRedirect}
                    className="block px-2 py-2 text-sm text-[#3F51B5] font-medium"
                    onClick={() => setMobileMenuOpen(false)}
                  />
                </>
              )}
            </div>
          )}
        </div>
      </header>

      <main className="marketplace-main flex-1">{children}</main>

      <footer className="bg-[#1b2332] text-[#c1c9d4]">
        <div className="mx-auto max-w-7xl px-6 lg:px-8 pt-12 pb-10">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            <Link href="/" aria-label="ai.market home" className="shrink-0">
              <img src="/logo.svg" alt="ai.market" className="h-7 brightness-0 invert" />
            </Link>
            <p className="text-sm text-[#96a0af] flex-1 sm:mx-8">
              Be the first to know about new data products and providers added to ai.market.
            </p>
            <NewsletterForm />
          </div>
        </div>
        <div className="mx-auto max-w-7xl px-6 lg:px-8"><div className="border-t border-[#2a3545]" /></div>
        <div className="mx-auto max-w-7xl px-6 lg:px-8 py-10">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-8 gap-y-10">
            {footerLinkSections.map((section) => (
              <div key={section.title}>
                <h4 className="text-[11px] font-bold tracking-[0.1em] uppercase text-[#e2e8f0] mb-4">{section.title}</h4>
                <ul className="space-y-2.5">
                  {section.links.map((link) => (
                    <li key={link.label}>
                      <Link href={link.href} className="text-sm text-[#96a0af] hover:text-white transition-colors">{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
        <div className="mx-auto max-w-7xl px-6 lg:px-8 pb-8">
          <div className="border-t border-[#2a3545] pt-6 flex flex-wrap items-center gap-y-2 text-[13px] text-[#6b7a8d]">
            <span>&copy; {new Date().getFullYear()} ai.market. All rights reserved.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
