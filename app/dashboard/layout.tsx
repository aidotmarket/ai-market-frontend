'use client';

import {hasStorageConnectors} from '@/lib/workspaceStorage';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { notFound, usePathname, useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { SellerWorkspaceCrashAccess } from '@/lib/seller-workspace-crash';
import {
  captureSellerCrashSession, getSellerWorkspaceCrashProof, mountSellerWorkspaceCrashVisit,
  observeRootSellerCrashAccess, retireRootSellerCrashAccess,
} from '@/lib/seller-workspace-crash-access';
import { getCapabilities, type CapabilityStatus } from '@/api/capabilities';
import {
  getSellerWorkspaceCapabilities,
  isAWSConnectionAvailable,
} from '@/api/sellerWorkspace';
import SellerSetupProgressBar from '@/components/onboarding/SellerSetupProgressBar';
import { RespondSettingsDeparture, useRespondSetupReturn } from '@/components/onboarding/RespondSetupReturn';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { listSellerGateways } from '@/api/sellerGateways';
import { isSponsoredSlotsEnabled } from '@/lib/sponsoredSlots';
import { agentPagesEnabled } from '@/lib/agent-pages';

const isBuyerActivityRoute = (pathname: string) =>
  pathname === '/dashboard/orders' || pathname.startsWith('/dashboard/orders/') ||
  pathname === '/dashboard/requests' || pathname.startsWith('/dashboard/requests/');

type CapabilitySnapshot = {
  session: ReturnType<typeof captureSellerCrashSession>;
  version: number;
  phase: 'loading' | 'ready' | 'error';
  sellerStatus: CapabilityStatus | null;
  sellerPersistedStatus: CapabilityStatus | null;
  workspace: boolean;
  gateways: boolean;
};

const buyerAllowedRoutes = ['/dashboard', '/dashboard/inquiries', '/dashboard/orders', '/dashboard/requests', '/dashboard/settings'];

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname?.replace(/\/$/, '') === '/dashboard/agents' && !agentPagesEnabled()) notFound();
  if ((pathname === '/dashboard/promotions' || pathname === '/dashboard/promotions/') && !isSponsoredSlotsEnabled()) {
    notFound();
  }
  return <Dashboard pathname={pathname}>{children}</Dashboard>;
}

function Dashboard({ children, pathname }: { children: React.ReactNode; pathname: string }) {
  const { user, token, isAuthenticated, isLoading, hydrated } = useAuthStore();
  const router = useRouter();
  const { returnControl, notice, openSettings } = useRespondSetupReturn(pathname);
  const owner = user?.id;
  const agents = pathname.replace(/\/$/, '') === '/dashboard/agents';
  const request = useRef(0);
  const [snapshot, setSnapshot] = useState<CapabilitySnapshot | null>(null);

  const refreshCapabilities = useCallback(async () => {
    // Invalidate in-flight reads even when authentication is no longer usable.
    const version = ++request.current;
    retireRootSellerCrashAccess();
    if (agents || isLoading || !hydrated || !isAuthenticated || !owner || !token) {
      setSnapshot(null);
      return;
    }

    // Check the live store as well as request ownership: auth may change before
    // React has run the previous effect's cleanup.
    const session = captureSellerCrashSession(owner, token);
    const isCurrent = () => {
      const auth = useAuthStore.getState();
      return request.current === version && auth.user?.id === owner &&
        auth.token === token && auth.isAuthenticated && auth.hydrated && !auth.isLoading;
    };
    if (!isCurrent()) return;
    const pending: CapabilitySnapshot = {
      session, version, phase: 'loading',
      sellerStatus: null, sellerPersistedStatus: null, workspace: false, gateways: false,
    };
    // Credentials own requests; a ready view belongs to the stable action owner.
    // Revalidation must not remount the seller page and discard unsaved state.
    setSnapshot((previous) => previous?.session.owner === owner && previous.phase === 'ready'
      ? previous : pending);
    try {
      // The shared API client already refreshes and retries a 401 once.
      const capabilities = await getCapabilities();
      if (!isCurrent()) return;
      const status = capabilities.seller.effective_status;
      const ready: CapabilitySnapshot = { ...pending, phase: 'ready', sellerStatus: status, sellerPersistedStatus: capabilities.seller.persisted_status };
      setSnapshot(ready);
      if (!['active', 'provisioning'].includes(capabilities.seller.persisted_status)) return;

      const [workspace, gateways] = await Promise.allSettled([
        status === 'active' ? getSellerWorkspaceCapabilities() : Promise.resolve(null), listSellerGateways(),
      ]);
      if (!isCurrent()) return;
      setSnapshot({
        ...ready,
        workspace: workspace.status === 'fulfilled' && workspace.value !== null && (isAWSConnectionAvailable(workspace.value) ||
          hasStorageConnectors(workspace.value)),
        gateways: gateways.status === 'fulfilled' || gatewayErrorCode(gateways.reason) !== 'gateway_disabled',
      });
    } catch (err) {
      if (!isCurrent()) return;
      console.error('Failed to fetch dashboard capabilities', err);
      setSnapshot({ ...pending, phase: 'error' });
    }
  }, [agents, hydrated, isAuthenticated, isLoading, owner, token]);

  useEffect(() => {
    void refreshCapabilities();
    const onCapabilitiesChanged = () => { void refreshCapabilities(); };
    window.addEventListener('capabilities:changed', onCapabilitiesChanged);
    return () => {
      ++request.current;
      window.removeEventListener('capabilities:changed', onCapabilitiesChanged);
    };
  }, [refreshCapabilities]);

  // Derive access during render so a previous owner's ready state can never
  // render seller navigation or children while an identity change is pending.
  const current = !isLoading && hydrated && isAuthenticated && !!token &&
    snapshot?.session.owner === owner ? snapshot : null;
  const capabilitiesResolved = current?.phase === 'ready';
  const isSeller = capabilitiesResolved &&
    (current.sellerPersistedStatus === 'active' || current.sellerPersistedStatus === 'provisioning');
  const isSellerActive = capabilitiesResolved && current.sellerStatus === 'active';
  // Navigation may keep a ready view during revalidation to preserve edits.
  // Reporting requires proof from the current request and authenticated session.
  const getCrashProof = pathname === '/dashboard/seller-workspace' && isSellerActive
    ? () => request.current === current.version ? getSellerWorkspaceCrashProof(current.session) : null
    : null;
  const crashVersion = isSellerActive ? current.version : null;
  const sellerWorkspaceAvailable = current?.workspace === true;
  const gatewaysAvailable = current?.gateways === true;
  // The licence-record endpoint authorizes the recorded buyer and seller.
  const allowsSignedInUsers = agents || /^\/dashboard\/sales\/[^/]+\/license-record\/?$/.test(pathname) ||
    buyerAllowedRoutes.some((p) => pathname === p || (p !== '/dashboard' && pathname.startsWith(`${p}/`)));
  const authenticated = !isLoading && hydrated && isAuthenticated && !!owner && !!token;
  const checkOwnerListings = authenticated && pathname === '/dashboard/seller-workspace' &&
    !isSeller && (capabilitiesResolved || current?.phase === 'error');
  const ownerGeneration = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const [ownerAdmission, setOwnerAdmission] = useState<{owner: string; generation: number; result: 'allowed' | 'denied' | 'error'} | null>(null);
  const [ownerRetry, setOwnerRetry] = useState(0);
  useEffect(() => {
    if (!checkOwnerListings || !owner) return;
    const request = new AbortController();
    const apply = (result: 'allowed' | 'denied' | 'error') => {
      if (!request.signal.aborted && authSessionOwner() === ownerGeneration && useAuthStore.getState().user?.id === owner) {
        setOwnerAdmission({owner, generation: ownerGeneration, result});
      }
    };
    void import('@/api/sellerListingPublication').then(({hasOwnerListings}) => {
      if (!request.signal.aborted && authSessionOwner() === ownerGeneration && useAuthStore.getState().user?.id === owner) {
        return hasOwnerListings(request.signal).then(allowed => apply(allowed ? 'allowed' : 'denied'));
      }
    }).catch(() => apply('error'));
    return () => request.abort();
  }, [checkOwnerListings, owner, ownerGeneration, current, ownerRetry]);
  const ownerAccess = checkOwnerListings && ownerAdmission?.owner === owner &&
    ownerAdmission?.generation === ownerGeneration ? ownerAdmission.result : undefined;
  const checkingOwnerAccess = checkOwnerListings && ownerAccess === undefined;
  const routeReady = authenticated && (allowsSignedInUsers || isSeller || ownerAccess === 'allowed');
  const visitOwner = routeReady ? owner ?? null : null;
  useLayoutEffect(() => mountSellerWorkspaceCrashVisit(pathname, visitOwner, ownerGeneration),
    [pathname, visitOwner, ownerGeneration]);

  const crashSession = routeReady && isSellerActive ? current.session : null;
  useLayoutEffect(() => {
    observeRootSellerCrashAccess(crashVersion === request.current ? crashSession : null);
  }, [crashSession, crashVersion, pathname, visitOwner, ownerGeneration]);

  useEffect(() => {
    if (isLoading || !hydrated) return;
    if (!isAuthenticated) {
      router.replace(`/login?redirect=${encodeURIComponent(pathname + (!agents && typeof window !== 'undefined' ? window.location.search : ''))}`);
    } else if (owner && !allowsSignedInUsers && capabilitiesResolved && !isSeller && (!checkOwnerListings || ownerAccess === 'denied')) {
      router.replace(current?.sellerStatus === 'not_requested' ? '/dashboard' : '/dashboard/inquiries');
    }
  }, [agents, allowsSignedInUsers, capabilitiesResolved, checkOwnerListings, ownerAccess, current?.sellerStatus, hydrated, isAuthenticated, isLoading, isSeller, owner, pathname, router]);

  if (ownerAccess === 'error') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <p role="alert">Unable to check your Workspace listings. Please try again.</p>
        <button type="button" onClick={() => { setOwnerAdmission(null); setOwnerRetry(value => value + 1); }}
          className="rounded-md bg-[#3F51B5] px-4 py-2 text-white">
          Retry
        </button>
        <Link href="/dashboard">Back to Overview</Link>
      </div>
    );
  }

  if (authenticated && !allowsSignedInUsers && current?.phase === 'error' && !checkingOwnerAccess && ownerAccess !== 'allowed') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <p role="alert">Unable to check seller access. Please try again.</p>
        <button type="button" onClick={() => { void refreshCapabilities(); }}
          className="rounded-md bg-[#3F51B5] px-4 py-2 text-white">
          Retry seller access
        </button>
        <Link href="/dashboard">Back to Overview</Link>
      </div>
    );
  }

  if (!routeReady) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent"></div>
      </div>
    );
  }

  const isAdminEmail = user?.email === 'max@ai.market';
  const usesBuyerActivityContext = isBuyerActivityRoute(pathname);

  const navLinks = [
    ...(isSeller
      ? [
        { name: 'Overview', href: '/dashboard' },
        { name: 'Listings', href: '/dashboard/listings' },
        ...(isSellerActive && sellerWorkspaceAvailable
          ? [{ name: 'Seller Workspace', href: '/dashboard/seller-workspace' }]
          : []),
        ...(isSeller && gatewaysAvailable
          ? [{ name: 'Gateways', href: '/dashboard/gateways' }]
          : []),
        ...(isSellerActive ? [{ name: 'Sales', href: '/dashboard/sales' }] : []),
        { name: 'Purchases', href: '/dashboard/orders' },
        { name: 'My Requests', href: '/dashboard/requests' },
        { name: 'Inquiries', href: '/dashboard/seller/inquiries' },
        { name: 'Settings', href: '/dashboard/settings' },
      ]
      : [
        { name: 'Overview', href: '/dashboard' },
        { name: 'My Inquiries', href: '/dashboard/inquiries' },
        { name: 'Purchases', href: '/dashboard/orders' },
        { name: 'My Requests', href: '/dashboard/requests' },
        { name: 'Settings', href: '/dashboard/settings' },
      ]),
    ...(agentPagesEnabled() ? [{ name: 'AI agents', href: '/dashboard/agents' }] : []),
    ...(isAdminEmail ? [{ name: 'Blog Admin', href: '/keystatic' }] : []),
  ];

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 md:flex-row">
      {/* Sidebar */}
      <aside className="flex w-full shrink-0 flex-col border-b border-gray-200 bg-white md:w-56 md:border-b-0 md:border-r lg:w-64">
        <div className="h-16 flex items-center px-6 border-b border-gray-200">
          <span className="text-lg font-semibold text-gray-900 truncate">
            {user?.company_name || user?.first_name || (capabilitiesResolved && isSeller && !usesBuyerActivityContext ? 'Seller Dashboard' : 'Dashboard')}
          </span>
        </div>
        <nav aria-label="Dashboard" className="flex flex-wrap gap-1 px-4 py-3 md:block md:flex-1 md:space-y-1 md:py-6">
          {current?.phase === 'error' && (
            <div className="shrink-0 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <p role="alert">Unable to check seller access.</p>
              <button type="button" onClick={() => { void refreshCapabilities(); }}
                className="mt-2 font-medium underline">
                Retry seller access
              </button>
            </div>
          )}
          {navLinks.map((link) => {
            const isActive = pathname === link.href || (link.href !== '/dashboard' && pathname.startsWith(link.href));
            return (
              <Link
                key={link.name}
                href={link.href}
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-11 items-center px-3 py-2 text-sm font-medium rounded-md transition-colors md:min-h-0 md:whitespace-nowrap ${
                  isActive
                    ? 'bg-[#E8EAF6] text-[#3F51B5]'
                    : 'text-gray-700 hover:bg-gray-100 hover:text-gray-900'
                }`}
              >
                {link.name}
              </Link>
            );
          })}
        </nav>
      </aside>

      <RespondSettingsDeparture.Provider value={openSettings}>
        {/* Main content */}
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
            <div className="max-w-6xl mx-auto">
              <SellerWorkspaceCrashAccess.Provider value={getCrashProof}>
                {returnControl}
                {children}
              </SellerWorkspaceCrashAccess.Provider>
            </div>
          </div>
        </main>
        {!agents && !usesBuyerActivityContext && isSeller && <SellerSetupProgressBar />}
        {notice}
      </RespondSettingsDeparture.Provider>
    </div>
  );
}
