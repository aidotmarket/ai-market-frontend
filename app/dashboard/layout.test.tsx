// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from '@/types';
import { sellerLicenseRecordPath } from '@/lib/licenseRecordRoutes';
import DashboardLayout from './layout';
import * as agents from '@/lib/agent-pages';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { reportSellerWorkspaceCrash, SellerWorkspaceCrashAccess } from '@/lib/seller-workspace-crash';
import { WorkspacePanel } from '@/components/seller-workspace/WorkspacePanel';
import { SellerListingDraftProvider, useSellerListingDraft } from '@/components/seller-workspace/SellerListingDraftStore';

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  pathname: '/dashboard/stripe-return',
}));

const capabilitiesApi = vi.hoisted(() => ({
  getCapabilities: vi.fn(),
}));

const sellerWorkspaceApi = vi.hoisted(() => ({
  getSellerWorkspaceCapabilities: vi.fn(),
}));
const gatewaysApi = vi.hoisted(() => ({ listSellerGateways: vi.fn() }));

vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('notFound'); },
  useRouter: () => ({
    push: navigation.push,
    replace: navigation.replace,
  }),
  usePathname: () => navigation.pathname,
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const ownerListings = vi.hoisted(() => ({hasOwnerListings: vi.fn(async () => false)}));
vi.mock('@/api/sellerListingPublication', () => ownerListings);

vi.mock('@/api/capabilities', () => ({
  getCapabilities: capabilitiesApi.getCapabilities,
}));

vi.mock('@/api/sellerWorkspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sellerWorkspace')>()),
  getSellerWorkspaceCapabilities: sellerWorkspaceApi.getSellerWorkspaceCapabilities,
}));
vi.mock('@/api/sellerGateways', () => ({ listSellerGateways: gatewaysApi.listSellerGateways }));
const draftApi = vi.hoisted(() => ({ readListingDraft: vi.fn() }));
vi.mock('@/api/sellerListingDraft', () => draftApi);

vi.mock('@/components/onboarding/SellerSetupProgressBar', () => ({
  default: () => <div>seller setup progress</div>,
}));

const user: User = {
  id: 'user-1',
  email: 'buyer@example.com',
  first_name: 'Buyer',
  last_name: null,
  company_name: null,
  role: 'buyer',
  status: 'active',
  created_at: '2026-06-17T00:00:00Z',
  email_verified_at: '2026-06-17T00:00:00Z',
  totp_enabled: false,
  auth_methods: ['password'],
  primary_auth: 'password',
};

const enabledWorkspaceCapabilities = {
  master: { enabled: true, status: 'available' as const, reason: 'enabled' },
  providers: {
    aws: {
      connect: { enabled: true, status: 'available' as const, reason: 'enabled' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
    r2: {
      connect: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
  },
};

describe('DashboardLayout hydration guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    navigation.pathname = '/dashboard/stripe-return';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'inactive', effective_status: 'inactive' },
    });
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(
      enabledWorkspaceCapabilities
    );
    gatewaysApi.listSellerGateways.mockResolvedValue([]);
    useAuthStore.setState({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      hydrated: false,
      pendingTwoFactor: null,
    });
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it.each([false, true])('shows the agent link only when enabled (%s)', enabled => {
    const gate = vi.spyOn(agents, 'agentPagesEnabled').mockReturnValue(enabled);
    try {
      navigation.pathname = '/dashboard';
      useAuthStore.setState({ user, token: 'token', isAuthenticated: true, hydrated: true });
      const tree = render(<DashboardLayout>dashboard child</DashboardLayout>);
      expect(screen.queryByRole('link', { name: 'AI agents' })?.getAttribute('href')).toBe(enabled ? '/dashboard/agents' : undefined);
      navigation.pathname = '/dashboard/agents';
      if (enabled) {
        tree.rerender(<DashboardLayout>agent child</DashboardLayout>);
        expect(screen.getByText('agent child')).toBeTruthy();
      } else {
        expect(() => tree.rerender(<DashboardLayout>agent child</DashboardLayout>)).toThrow('notFound');
      }
    } finally {
      gate.mockRestore();
    }
  });

  it.each(['/dashboard/promotions', '/dashboard/promotions/'])('returns not found without reads for disabled %s', pathname => {
    vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'false');
    navigation.pathname = pathname;
    useAuthStore.setState({ user, token: 'token', isAuthenticated: true, hydrated: true });
    expect(() => render(<DashboardLayout>dashboard child</DashboardLayout>)).toThrow('notFound');
    expect(capabilitiesApi.getCapabilities).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it.each([
    { hydrated: false, isLoading: false },
    { hydrated: true, isLoading: true },
  ])('shows the spinner without navigating when hydrated=$hydrated and isLoading=$isLoading', async (auth) => {
    useAuthStore.setState(auth);
    const { container } = render(
      <DashboardLayout>
        <div>dashboard child</div>
      </DashboardLayout>
    );

    expect(container.querySelector('.animate-spin')).not.toBeNull();
    expect(screen.queryByText('dashboard child')).toBeNull();
    await act(async () => {});
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it.each([
    ['/dashboard/stripe-return', ''],
    [sellerLicenseRecordPath('order-1'), ''],
    [
      '/dashboard/data-verification/payment-method/return',
      '?attempt=9bd1c6b2-1472-4a6c-9d6c-e61d14023163&session_id=cs_test_a1AbCdEf',
    ],
  ])('replaces history with the login redirect for %s%s after unauthenticated hydration', async (pathname, search) => {
    navigation.pathname = pathname;
    window.history.replaceState(null, '', pathname + search);
    render(
      <DashboardLayout>
        <div>dashboard child</div>
      </DashboardLayout>
    );

    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: false });
    });

    await waitFor(() => {
      expect(navigation.replace).toHaveBeenCalledWith(
        `/login?redirect=${encodeURIComponent(pathname + search)}`
      );
    });
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it('renders children after hydrate resolves authenticated', async () => {
    navigation.pathname = '/dashboard';

    render(
      <DashboardLayout>
        <div>dashboard child</div>
      </DashboardLayout>
    );

    act(() => {
      useAuthStore.setState({
        user,
        token: 'access-token',
        isAuthenticated: true,
        isLoading: false,
        hydrated: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByText('dashboard child')).not.toBeNull();
    });
    const nav = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(nav.classList.contains('flex-wrap')).toBe(true);
    expect(nav.classList.contains('overflow-x-auto')).toBe(false);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it('uses a neutral title and overview navigation for a buyer without a display name', async () => {
    navigation.pathname = '/dashboard';
    useAuthStore.setState({
      user: { ...user, first_name: null, company_name: null, role: 'seller' },
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(
      <DashboardLayout>
        <div>buyer dashboard child</div>
      </DashboardLayout>
    );

    await waitFor(() => {
      expect(screen.getByText('buyer dashboard child')).not.toBeNull();
    });

    expect(screen.getByText('Dashboard')).not.toBeNull();
    expect(screen.queryByText('Seller Dashboard')).toBeNull();
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe('/dashboard');
  });

  it('uses buyer purchase context for a provisioning seller-capable user without a display name', async () => {
    navigation.pathname = '/dashboard/orders';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'provisioning', effective_status: 'provisioning' },
    });
    useAuthStore.setState({
      user: { ...user, first_name: null, company_name: null, role: 'seller' },
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(
      <DashboardLayout>
        <div>buyer orders child</div>
      </DashboardLayout>
    );

    await waitFor(() => {
      expect(screen.getByText('buyer orders child')).not.toBeNull();
    });

    expect(screen.getByText('Dashboard')).not.toBeNull();
    expect(screen.queryByText('Seller Dashboard')).toBeNull();
    expect(screen.queryByText('seller setup progress')).toBeNull();
  });

  it.each(['active', 'provisioning'] as const)(
    'shows an owned request in buyer context for a %s seller-capable user',
    async (status) => {
      navigation.pathname = '/dashboard/requests';
      capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { persisted_status: status, effective_status: status } });
      useAuthStore.setState({
        user: { ...user, first_name: null, company_name: null },
        token: 'access-token',
        isAuthenticated: true,
        isLoading: false,
        hydrated: true,
      });

      render(<DashboardLayout><div>owned requests child</div></DashboardLayout>);

      await screen.findByText('owned requests child');
      await screen.findByRole('link', { name: 'Listings' });
      expect(screen.getByRole('link', { name: 'My Requests' }).getAttribute('href')).toBe('/dashboard/requests');
      expect(screen.getByText('Dashboard')).not.toBeNull();
      expect(screen.queryByText('Seller Dashboard')).toBeNull();
      expect(screen.queryByText('seller setup progress')).toBeNull();
      expect(navigation.replace).not.toHaveBeenCalledWith('/dashboard/inquiries');
    }
  );

  it('keeps seller context on a seller route for a provisioning seller-capable user', async () => {
    navigation.pathname = '/dashboard/listings';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'provisioning', effective_status: 'provisioning' },
    });
    useAuthStore.setState({
      user: { ...user, first_name: null, company_name: null, role: 'seller' },
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(
      <DashboardLayout>
        <div>seller listings child</div>
      </DashboardLayout>
    );

    await waitFor(() => {
      expect(screen.getByText('seller listings child')).not.toBeNull();
    });

    expect(screen.getByText('Seller Dashboard')).not.toBeNull();
    expect(screen.getByText('seller setup progress')).not.toBeNull();
  });

  it('renders exact active seller navigation', async () => {
    navigation.pathname = '/dashboard';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'active', effective_status: 'active' },
    });
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>active seller child</div></DashboardLayout>);

    await screen.findByText('active seller child');
    await waitFor(() => {
      expect(screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
        ['Overview', '/dashboard'],
        ['Listings', '/dashboard/listings'],
        ['Seller Workspace', '/dashboard/seller-workspace'],
        ['Gateways', '/dashboard/gateways'],
        ['Sales', '/dashboard/sales'],
        ['Purchases', '/dashboard/orders'],
        ['My Requests', '/dashboard/requests'],
        ['Inquiries', '/dashboard/seller/inquiries'],
        ['Settings', '/dashboard/settings'],
        ...(agents.agentPagesEnabled() ? [['AI agents', '/dashboard/agents']] : []),
      ]);
    });
  });

  it('omits Sales for provisioning sellers but keeps Purchases and My Requests', async () => {
    navigation.pathname = '/dashboard/listings';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'provisioning', effective_status: 'provisioning' },
    });
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>provisioning seller child</div></DashboardLayout>);

    await screen.findByText('provisioning seller child');
    await waitFor(() => {
      expect(screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
        ['Overview', '/dashboard'],
        ['Listings', '/dashboard/listings'],
        ['Gateways', '/dashboard/gateways'],
        ['Purchases', '/dashboard/orders'],
        ['My Requests', '/dashboard/requests'],
        ['Inquiries', '/dashboard/seller/inquiries'],
        ['Settings', '/dashboard/settings'],
        ...(agents.agentPagesEnabled() ? [['AI agents', '/dashboard/agents']] : []),
      ]);
    });
    expect(screen.queryByRole('link', { name: 'Sales' })).toBeNull();
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the master is default-off',
      {
        ...enabledWorkspaceCapabilities,
        master: { enabled: false, status: 'disabled' as const, reason: 'disabled_by_default' },
      },
    ],
    [
      'AWS connect is unavailable',
      {
        ...enabledWorkspaceCapabilities,
        providers: {
          ...enabledWorkspaceCapabilities.providers,
          aws: {
            ...enabledWorkspaceCapabilities.providers.aws,
            connect: { enabled: true, status: 'unavailable' as const, reason: 'not_configured' },
          },
        },
      },
    ],
  ])('omits Seller Workspace when %s', async (_scenario, workspaceCapabilities) => {
    navigation.pathname = '/dashboard';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'active', effective_status: 'active' },
    });
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(workspaceCapabilities);
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>default-off seller child</div></DashboardLayout>);

    await screen.findByText('default-off seller child');
    await waitFor(() => {
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('link', { name: 'Seller Workspace' })).toBeNull();
  });

  it('removes a stale Seller Workspace link when the capability request fails', async () => {
    navigation.pathname = '/dashboard';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'active', effective_status: 'active' },
    });
    sellerWorkspaceApi.getSellerWorkspaceCapabilities
      .mockResolvedValueOnce(enabledWorkspaceCapabilities)
      .mockRejectedValueOnce(new Error('capability unavailable'));
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>active seller child</div></DashboardLayout>);
    await screen.findByRole('link', { name: 'Seller Workspace' });

    await act(async () => {
      useAuthStore.setState({ user: { ...user, id: 'user-2' } });
    });

    await waitFor(() => {
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('link', { name: 'Seller Workspace' })).toBeNull();
    });
  });

  it('renders exact buyer navigation', async () => {
    navigation.pathname = '/dashboard/requests';
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'not_requested', effective_status: 'not_requested' },
    });
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>buyer child</div></DashboardLayout>);

    await screen.findByText('buyer child');
    await waitFor(() => {
      expect(screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
        ['Overview', '/dashboard'],
        ['My Inquiries', '/dashboard/inquiries'],
        ['Purchases', '/dashboard/orders'],
        ['My Requests', '/dashboard/requests'],
        ['Settings', '/dashboard/settings'],
        ...(agents.agentPagesEnabled() ? [['AI agents', '/dashboard/agents']] : []),
      ]);
    });
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalledWith('/dashboard/inquiries');
  });

  it.each(['/dashboard/settings', '/dashboard/settings/connected-apps'])(
    'allows a buyer direct visit to %s before and after capabilities resolve', async (pathname) => {
      navigation.pathname = pathname;
      let resolveCapabilities!: (value: { seller: { persisted_status: string; effective_status: string } }) => void;
      capabilitiesApi.getCapabilities.mockReturnValue(new Promise((resolve) => {
        resolveCapabilities = resolve;
      }));
      useAuthStore.setState({ user, token: 'access-token', isAuthenticated: true, isLoading: false, hydrated: true });

      render(<DashboardLayout><div>buyer settings child</div></DashboardLayout>);

      await screen.findByText('buyer settings child');
      expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/dashboard/settings');
      expect(navigation.replace).not.toHaveBeenCalled();

      await act(async () => {
        resolveCapabilities({ seller: { persisted_status: 'not_requested', effective_status: 'not_requested' } });
      });
      expect(screen.getByText('buyer settings child')).toBeTruthy();
      expect(navigation.replace).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    }
  );

  it('keeps My Requests available during capability loading and failure', async () => {
    navigation.pathname = '/dashboard/requests';
    let rejectCapabilities!: (reason: Error) => void;
    capabilitiesApi.getCapabilities.mockReturnValue(new Promise((_resolve, reject) => {
      rejectCapabilities = reject;
    }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.setState({
      user: { ...user, role: 'seller' },
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    try {
      render(<DashboardLayout><div>requests during capability load</div></DashboardLayout>);
      await screen.findByText('requests during capability load');
      expect(screen.getByRole('link', { name: 'My Requests' })).not.toBeNull();

      await act(async () => rejectCapabilities(new Error('capability unavailable')));
      expect(screen.getByRole('link', { name: 'My Requests' })).not.toBeNull();
      expect(navigation.replace).not.toHaveBeenCalledWith('/dashboard/inquiries');
      const nav = screen.getByRole('navigation', { name: 'Dashboard' });
      expect(within(nav).getByRole('alert').textContent).toBe('Unable to check seller access.');
      expect(screen.getByText('requests during capability load')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
      capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'active' } });
      fireEvent.click(within(nav).getByRole('button', { name: 'Retry seller access' }));
      await screen.findByRole('link', { name: 'Listings' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('requests during capability load')).toBeTruthy();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('drops a stale seller capability result after an account change', async () => {
    navigation.pathname = '/dashboard/requests';
    let resolveOldCapabilities!: (value: { seller: { persisted_status: string; effective_status: string } }) => void;
    capabilitiesApi.getCapabilities
      .mockReturnValueOnce(new Promise((resolve) => { resolveOldCapabilities = resolve; }))
      .mockResolvedValueOnce({ seller: { persisted_status: 'not_requested', effective_status: 'not_requested' } });
    useAuthStore.setState({
      user: { ...user, role: 'seller' },
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>account requests child</div></DashboardLayout>);
    // A legacy seller role grants no navigation while canonical readiness is pending.
    expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    expect(screen.getByRole('link', { name: 'My Requests' })).not.toBeNull();

    await act(async () => {
      useAuthStore.setState({ user: { ...user, id: 'user-2' } });
    });
    await screen.findByRole('link', { name: 'My Inquiries' });
    await act(async () => resolveOldCapabilities({ seller: { persisted_status: 'active', effective_status: 'active' } }));

    expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    expect(screen.getByRole('link', { name: 'My Requests' })).not.toBeNull();
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
  });

  it('redirects a signed-out direct visit to My Requests with its query intact', async () => {
    navigation.pathname = '/dashboard/requests';
    window.history.replaceState(null, '', '/dashboard/requests?from=account');
    useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: false });

    render(<DashboardLayout><div>private requests child</div></DashboardLayout>);

    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(
      `/login?redirect=${encodeURIComponent('/dashboard/requests?from=account')}`
    ));
    expect(screen.queryByText('private requests child')).toBeNull();
    expect(screen.queryByRole('link', { name: 'My Requests' })).toBeNull();
  });

  it.each([
    ['active', 'provisioning', 'capability_required', true],
    ['provisioning', 'provisioning', 'capability_required', true],
    ['active', 'active', 'network_error', true],
    ['active', 'provisioning', 'gateway_disabled', false],
    ['not_requested', 'not_requested', 'capability_required', false],
    ['suspended', 'suspended', 'capability_required', false],
  ])('Gateways navigation for persisted %s, effective %s and %s', async (persisted_status, effective_status, code, visible) => {
    navigation.pathname = '/dashboard';
    capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { persisted_status, effective_status, missing_steps: ['totp_enabled', 'stripe_payouts_live'] } });
    gatewaysApi.listSellerGateways.mockRejectedValue({ response: { data: { error: { code } } } });
    useAuthStore.setState({ user, token: 'token', isAuthenticated: true, isLoading: false, hydrated: true });
    render(<DashboardLayout>Seller dashboard</DashboardLayout>);
    await screen.findByText('Seller dashboard');
    if (visible) await screen.findByRole('link', { name: 'Gateways' });
    else {
      await waitFor(() => expect(capabilitiesApi.getCapabilities).toHaveBeenCalled());
      expect(screen.queryByRole('link', { name: 'Gateways' })).toBeNull();
    }
  });

  it.each(['gateway_disabled'])('hides Gateways after %s', async (code) => {
    navigation.pathname = '/dashboard';
    capabilitiesApi.getCapabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'active' } });
    gatewaysApi.listSellerGateways.mockRejectedValue({ response: { data: { error: { code } } } });
    useAuthStore.setState({ user: { ...user, role: 'seller' }, token: 'token', isAuthenticated: true, isLoading: false, hydrated: true });
    render(<DashboardLayout>Seller dashboard</DashboardLayout>);
    await screen.findByText('Seller dashboard');
    await waitFor(() => expect(gatewaysApi.listSellerGateways).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Gateways' })).toBeNull();
  });

  it.each([
    ['/dashboard/sales', 'Sales'],
    ['/dashboard/listings', 'Listings'],
    ['/dashboard/seller-workspace', 'Seller Workspace'],
  ])('redirects a buyer direct visit to %s', async (pathname, childLabel) => {
    navigation.pathname = pathname;
    capabilitiesApi.getCapabilities.mockResolvedValue({
      seller: { persisted_status: 'not_requested', effective_status: 'not_requested' },
    });
    useAuthStore.setState({
      user,
      token: 'access-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    render(<DashboardLayout><div>{childLabel} child must not render</div></DashboardLayout>);

    await waitFor(() => {
      expect(navigation.replace).toHaveBeenCalledWith('/dashboard');
    });
    expect(screen.queryByText(`${childLabel} child must not render`)).toBeNull();
  });
});

// Controlled transports make every pending and superseded request observable.
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const capability = (effective_status: string) => ({ seller: { persisted_status: effective_status, effective_status } });
const signIn = (overrides: Partial<User> = {}) => useAuthStore.setState({
  user: { ...user, ...overrides }, token: 'access-token',
  isAuthenticated: true, isLoading: false, hydrated: true,
});
const changed = () => window.dispatchEvent(new Event('capabilities:changed'));

describe('DashboardLayout canonical capability ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    navigation.pathname = '/dashboard/listings';
    window.history.replaceState(null, '', '/');
    capabilitiesApi.getCapabilities.mockResolvedValue(capability('not_requested'));
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(enabledWorkspaceCapabilities);
    gatewaysApi.listSellerGateways.mockResolvedValue([]);
    signIn();
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it.each(['buyer', 'pending'] as const)('waits for canonical readiness for legacy %s direct visits', async (role) => {
    for (const pathname of ['/dashboard/listings', '/dashboard/seller-workspace']) {
      for (const status of ['active', 'provisioning']) {
        navigation.pathname = pathname;
        navigation.replace.mockClear();
        // Exercise the legacy wire value even though UserRole excludes pending.
        signIn({ role: role as User['role'] });
        const read = deferred<ReturnType<typeof capability>>();
        capabilitiesApi.getCapabilities.mockReturnValueOnce(read.promise);
        const mounted = render(<DashboardLayout><div>guarded child</div></DashboardLayout>);
        expect(screen.queryByText('guarded child')).toBeNull();
        expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
        expect(navigation.replace).not.toHaveBeenCalled();
        await act(async () => read.resolve(capability(status)));
        expect(screen.getByText('guarded child')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Listings' })).toBeTruthy();
        expect(navigation.replace).not.toHaveBeenCalled();
        mounted.unmount();
      }
    }
  });

  it.each(['buyer', 'pending'] as const)('reports once for an active seller with the legacy %s label', async role => {
    navigation.pathname = '/dashboard/seller-workspace';
    window.history.replaceState(null, '', navigation.pathname);
    signIn({ role: role as User['role'] });
    capabilitiesApi.getCapabilities.mockResolvedValue(capability('active'));
    vi.stubEnv('FRONTEND_BUILD_REVISION', 'a'.repeat(40));
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.ai.market');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const draftUuid = '11111111-aaaa-4333-8444-555555555555';
    draftApi.readListingDraft.mockReset().mockResolvedValue(role === 'buyer' ? {
      draft_id: draftUuid, version: 1, content: { title: 'synthetic private draft content' },
      authority_version_id: '22222222-aaaa-4333-8444-555555555555',
    } : null);
    function Panel() {
      const { loaded } = useSellerListingDraft();
      if (loaded) throw new Error('synthetic detail');
      return null;
    }
    try {
      render(
        <DashboardLayout>
          <SellerListingDraftProvider enabled sampleCapability={false}>
            <WorkspacePanel active showReloadOnError crashPanel="SavedLicenseStep"><Panel /></WorkspacePanel>
          </SellerListingDraftProvider>
        </DashboardLayout>,
        { onCaughtError: vi.fn() },
      );
      expect((await screen.findByRole('alert')).textContent).toContain('Reload the page');
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
      expect(draftApi.readListingDraft).toHaveBeenCalledOnce();
      const [target, request] = fetchMock.mock.calls[0];
      expect(target).toBe('https://api.ai.market/api/v1/seller-workspace/client-crash');
      expect(request?.headers).toMatchObject({ Authorization: 'Bearer access-token' });
      expect(JSON.parse(request!.body as string)).toEqual({
        schema_version: 1, route: 'seller_workspace', step: 'license', error_name: 'Error',
        error_code: 'unknown', react_code: null, component_frames: ['WorkspacePanel', 'SavedLicenseStep'],
        build_revision: 'a'.repeat(40), browser_family: expect.any(String), browser_major: null,
        ...(role === 'buyer' ? { draft_uuid: draftUuid } : {}),
      });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it.each(['session generation', 'user', 'token', 'capability'] as const)(
    'invalidates captured crash proof when %s changes before dispatch',
    async replacement => {
      navigation.pathname = '/dashboard/seller-workspace';
      window.history.replaceState(null, '', navigation.pathname);
      capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('active'));
      vi.stubEnv('FRONTEND_BUILD_REVISION', 'a'.repeat(40));
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.ai.market');
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);
      function CaptureProof() {
        const getCrashToken = useContext(SellerWorkspaceCrashAccess);
        return <button type="button" onClick={() => {
          expect(getCrashToken?.()?.token).toBe('access-token');
          void reportSellerWorkspaceCrash('WorkspaceData', new Error('synthetic detail'), getCrashToken);
          if (replacement === 'session generation') advanceAuthSessionOwner(false);
          if (replacement === 'user') signIn({ id: 'user-2' });
          if (replacement === 'token') useAuthStore.setState({ token: 'replacement-token' });
          if (replacement === 'capability') changed();
        }}>Simulate error</button>;
      }
      try {
        render(<DashboardLayout><CaptureProof /></DashboardLayout>);
        fireEvent.click(await screen.findByRole('button', { name: 'Simulate error' }));
        await act(async () => {});
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    },
  );

  it('keeps a provisioning seller panel usable without starting a crash report', async () => {
    navigation.pathname = '/dashboard/seller-workspace';
    window.history.replaceState(null, '', navigation.pathname);
    signIn({ role: 'seller' });
    capabilitiesApi.getCapabilities.mockResolvedValue(capability('provisioning'));
    vi.stubEnv('FRONTEND_BUILD_REVISION', 'a'.repeat(40));
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.ai.market');
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    function BrokenPanel(): never { throw new Error('synthetic detail'); }
    try {
      render(
        <DashboardLayout>
          <WorkspacePanel active showReloadOnError crashPanel="WorkspaceData"><BrokenPanel /></WorkspacePanel>
        </DashboardLayout>,
        { onCaughtError: vi.fn() },
      );
      expect((await screen.findByRole('alert')).textContent).toContain('Reload the page');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('refreshes the same persistent layout on the actual opt-in event, then allows a seller link', async () => {
    navigation.pathname = '/dashboard';
    const read = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('not_requested')).mockReturnValueOnce(read.promise);
    const view = render(<DashboardLayout><div>persistent child</div></DashboardLayout>);
    await act(async () => {});
    expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    act(changed);
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
    expect(screen.getByText('persistent child')).toBeTruthy();
    await act(async () => read.resolve(capability('provisioning')));
    expect(screen.getByRole('link', { name: 'Listings' }).getAttribute('href')).toBe('/dashboard/listings');
    navigation.pathname = '/dashboard/listings';
    view.rerender(<DashboardLayout><div>listing setup child</div></DashboardLayout>);
    expect(screen.getByText('listing setup child')).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
    expect(gatewaysApi.listSellerGateways).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Gateways' })).toBeTruthy();
  });

  it('offers one explicit retry per click after a failed read without redirecting or mounting seller content', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = deferred<ReturnType<typeof capability>>();
    const retry = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    render(<DashboardLayout><div>private child</div></DashboardLayout>);
    await act(async () => first.reject(new Error('offline')));
    expect(screen.getByRole('alert').textContent).toContain('Unable to check seller access');
    expect(screen.queryByText('private child')).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry seller access' }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('private child')).toBeNull();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
    await act(async () => retry.resolve(capability('provisioning')));
    expect(screen.getByText('private child')).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it.each(['not_requested', 'suspended'])('denies %s even for an admin with the admin email', async (status) => {
    signIn({ role: 'admin', email: 'max@ai.market' });
    const read = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(read.promise);
    render(<DashboardLayout><div>denied child</div></DashboardLayout>);
    expect(screen.queryByText('denied child')).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
    await act(async () => read.resolve(capability(status)));
    expect(navigation.replace).toHaveBeenCalledWith(status === 'not_requested' ? '/dashboard' : '/dashboard/inquiries');
    expect(screen.queryByText('denied child')).toBeNull();
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
    expect(gatewaysApi.listSellerGateways).not.toHaveBeenCalled();
  });

  it.each(['not_requested', 'suspended'])('admits a seller licence record for %s capability', async (status) => {
    navigation.pathname = sellerLicenseRecordPath('order-1');
    signIn({ role: 'seller' });
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability(status));

    await act(async () => {
      render(<DashboardLayout><div>seller licence record</div></DashboardLayout>);
    });

    expect(screen.getByText('seller licence record')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sales' })).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it.each([
    ['/dashboard/seller-workspace', 'not_requested', '/dashboard'],
    ['/dashboard/gateways', 'not_requested', '/dashboard'],
    ['/dashboard/listings', 'not_requested', '/dashboard'],
    ['/dashboard/seller-workspace', 'suspended', '/dashboard/inquiries'],
    ['/dashboard/gateways', 'suspended', '/dashboard/inquiries'],
    ['/dashboard/listings', 'suspended', '/dashboard/inquiries'],
    ['/dashboard/sales', 'suspended', '/dashboard/inquiries'],
  ])('replaces a direct visit to %s for %s with %s without mounting guarded children', async (pathname, status, destination) => {
    navigation.pathname = pathname;
    const read = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(read.promise);
    const view = render(<DashboardLayout><div>guarded entry child</div></DashboardLayout>);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(screen.queryByText('guarded entry child')).toBeNull();

    await act(async () => read.resolve(capability(status)));
    expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination);
    expect(navigation.push).not.toHaveBeenCalled();
    expect(screen.queryByText('guarded entry child')).toBeNull();
    navigation.pathname = destination;
    view.rerender(<DashboardLayout><div>existing destination child</div></DashboardLayout>);
    expect(screen.getByText('existing destination child')).toBeTruthy();
    expect(screen.queryByText('guarded entry child')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    expect(screen.queryByText('seller setup progress')).toBeNull();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
    expect(gatewaysApi.listSellerGateways).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toEqual(user);
  });

  it('allows only the Workspace route through the owner listing read when seller setup is unavailable', async () => {
    navigation.pathname = '/dashboard/seller-workspace';
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('not_requested'));
    ownerListings.hasOwnerListings.mockResolvedValueOnce(true);
    render(<DashboardLayout><div>owner listing controls</div></DashboardLayout>);
    await screen.findByText('owner listing controls');
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', {name: 'Listings'})).toBeNull();
  });

  it.each([
    {response: {status: 503, data: {detail: {code: 'READ_UNCERTAIN'}}}},
    new Error('Network error'),
  ])('retries an uncertain owner read and admits in place', async error => {
    navigation.pathname = '/dashboard/seller-workspace';
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('not_requested'));
    ownerListings.hasOwnerListings.mockRejectedValueOnce(error).mockResolvedValueOnce(true);
    render(<DashboardLayout><div>owner listing controls</div></DashboardLayout>);
    expect((await screen.findByRole('alert')).textContent).toContain('Unable to check your Workspace listings');
    expect(screen.queryByText('owner listing controls')).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Retry'}));
    await screen.findByText('owner listing controls');
    expect(ownerListings.hasOwnerListings).toHaveBeenCalledTimes(2);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('denies Workspace after a confirmed empty owner admission result', async () => {
    navigation.pathname = '/dashboard/seller-workspace';
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('not_requested'));
    ownerListings.hasOwnerListings.mockResolvedValueOnce(false);
    render(<DashboardLayout><div>owner listing controls</div></DashboardLayout>);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/dashboard'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('owner listing controls')).toBeNull();
  });

  it.each(['unknown', undefined, null, { status: 'not_requested' }])(
    'fails closed for malformed or unknown canonical status %s', async (status) => {
      capabilitiesApi.getCapabilities.mockResolvedValueOnce({ seller: { persisted_status: status, effective_status: status } });
      render(<DashboardLayout><div>unknown status child</div></DashboardLayout>);
      await act(async () => {});
      expect(navigation.replace.mock.calls).toEqual([['/dashboard/inquiries']]);
      expect(screen.queryByText('unknown status child')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
      expect(gatewaysApi.listSellerGateways).not.toHaveBeenCalled();
    }
  );

  it.each(['/dashboard', '/dashboard/inquiries/thread', '/dashboard/orders/item', '/dashboard/requests/item', '/dashboard/settings/profile'])(
    'keeps %s available through capability loading and failure', async (pathname) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      navigation.pathname = pathname;
      const read = deferred<ReturnType<typeof capability>>();
      capabilitiesApi.getCapabilities.mockReturnValueOnce(read.promise);
      render(<DashboardLayout><div>buyer route child</div></DashboardLayout>);
      expect(screen.getByText('buyer route child')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      await act(async () => read.reject(new Error('offline')));
      expect(screen.getByText('buyer route child')).toBeTruthy();
      expect(navigation.replace).not.toHaveBeenCalled();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
    }
  );

  it('hides ready seller children immediately on account change, until the new owner resolves', async () => {
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('active'));
    const next = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(next.promise);
    render(<DashboardLayout><div>seller private child</div></DashboardLayout>);
    await screen.findByRole('link', { name: 'Seller Workspace' });
    act(() => signIn({ id: 'user-2' }));
    expect(screen.queryByText('seller private child')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
    expect(navigation.replace).not.toHaveBeenCalled();
    await act(async () => next.resolve(capability('not_requested')));
    expect(screen.queryByText('seller private child')).toBeNull();
    expect(navigation.replace).toHaveBeenCalledWith('/dashboard');
  });

  it.each(['account change', 'token change', 'signout', 'newer refresh'])(
    'rejects a stale capability completion after %s', async (transition) => {
      const old = deferred<ReturnType<typeof capability>>();
      const next = deferred<ReturnType<typeof capability>>();
      capabilitiesApi.getCapabilities.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
      render(<DashboardLayout><div>seller private child</div></DashboardLayout>);
      act(() => {
        if (transition === 'account change') signIn({ id: 'user-2' });
        else if (transition === 'token change') useAuthStore.setState({ token: 'replacement-token' });
        else if (transition === 'signout') useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
        else changed();
      });
      await act(async () => old.resolve(capability('active')));
      expect(screen.queryByText('seller private child')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
      expect(gatewaysApi.listSellerGateways).not.toHaveBeenCalled();
      if (transition !== 'signout') {
        expect(navigation.replace).not.toHaveBeenCalled();
        await act(async () => next.resolve(capability('provisioning')));
        expect(screen.getByText('seller private child')).toBeTruthy();
      } else {
        expect(navigation.replace).toHaveBeenCalledWith('/login?redirect=%2Fdashboard%2Flistings');
        expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
      }
    }
  );

  it('keeps the newest refresh when older reads finish out of order (including rejection)', async () => {
    const older = deferred<ReturnType<typeof capability>>();
    const middle = deferred<ReturnType<typeof capability>>();
    const newest = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(older.promise).mockReturnValueOnce(middle.promise).mockReturnValueOnce(newest.promise);
    render(<DashboardLayout><div>newest child</div></DashboardLayout>);
    act(changed);
    act(changed);
    await act(async () => newest.resolve(capability('provisioning')));
    expect(screen.getByText('newest child')).toBeTruthy();
    await act(async () => {
      older.resolve(capability('not_requested'));
      middle.reject(new Error('stale error'));
    });
    expect(screen.getByText('newest child')).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(3);
  });

  it.each(['account change', 'token change', 'signout', 'newer refresh'])(
    'rejects old workspace/gateway subreads after %s', async (transition) => {
      const workspace = deferred<typeof enabledWorkspaceCapabilities>();
      const gateways = deferred<never[]>();
      const next = deferred<ReturnType<typeof capability>>();
      capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('active')).mockReturnValueOnce(next.promise);
      sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockReturnValueOnce(workspace.promise);
      gatewaysApi.listSellerGateways.mockReturnValueOnce(gateways.promise).mockRejectedValueOnce({ response: { status: 404, data: { error: { code: 'gateway_disabled' } } } });
      render(<DashboardLayout><div>subread child</div></DashboardLayout>);
      await act(async () => {});
      expect(screen.getByText('subread child')).toBeTruthy();
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).toHaveBeenCalledTimes(1);
      act(() => {
        if (transition === 'account change') signIn({ id: 'user-2' });
        else if (transition === 'token change') useAuthStore.setState({ token: 'replacement-token' });
        else if (transition === 'signout') useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
        else changed();
      });
      // A ready same-owner view survives revalidation; auth loss still hides it.
      if (transition === 'token change' || transition === 'newer refresh') {
        expect(screen.getByText('subread child')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Listings' })).toBeTruthy();
      } else {
        expect(screen.queryByText('subread child')).toBeNull();
        expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      }
      if (transition !== 'signout') await act(async () => next.resolve(capability('provisioning')));
      await act(async () => { workspace.resolve(enabledWorkspaceCapabilities); gateways.resolve([]); });
      expect(screen.queryByRole('link', { name: 'Seller Workspace' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Gateways' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Sales' })).toBeNull();
      if (transition !== 'signout') {
        expect(screen.getByText('subread child')).toBeTruthy();
        expect(navigation.replace).not.toHaveBeenCalled();
      } else expect(screen.queryByText('subread child')).toBeNull();
    }
  );

  const refreshCases = ['event', 'rotation'] as const;
  const revalidate = (trigger: typeof refreshCases[number]) => {
    if (trigger === 'event') changed();
    else useAuthStore.setState({ token: 'replacement-token' });
  };

  it.each(refreshCases.flatMap((trigger) =>
    ['active', 'provisioning'].flatMap((initial) =>
      ['active', 'provisioning', 'not_requested', 'suspended', 'failure'].map((result) =>
        ({ trigger, initial, result }))))
  )('preserves local publish state during $trigger ($initial → $result), then applies the owned result', async ({ trigger, initial, result }) => {
    let mounts = 0;
    // The capability read resolves outside act(), so the input can be in the DOM before React
    // runs its passive mount effect. Wait for the effect, then flush once more so an extra
    // remount would still be counted.
    const expectMountsSettledAt = async (count: number) => {
      await waitFor(() => expect(mounts).toBe(count));
      await act(async () => {});
      expect(mounts).toBe(count);
    };
    function PublicationStep() {
      const [draft, setDraft] = useState('');
      useEffect(() => { mounts += 1; }, []);
      return <input aria-label="Unsaved publication" value={draft} onChange={(event) => setDraft(event.target.value)} />;
    }
    navigation.pathname = '/dashboard/seller-workspace';
    const next = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability(initial)).mockReturnValueOnce(next.promise);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<DashboardLayout><PublicationStep /></DashboardLayout>);
      const input = await screen.findByRole('textbox', { name: 'Unsaved publication' });
      await expectMountsSettledAt(1);
      fireEvent.change(input, { target: { value: 'publish step: unsaved title' } });
      act(() => revalidate(trigger));
      expect(screen.getByRole('textbox', { name: 'Unsaved publication' })).toBe(input);
      expect((input as HTMLInputElement).value).toBe('publish step: unsaved title');
      expect(mounts).toBe(1);
      expect(navigation.replace).not.toHaveBeenCalled();
      expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
      if (result === 'failure') await act(async () => next.reject(new Error('latest read failed')));
      else await act(async () => next.resolve(capability(result)));
      if (result === 'active' || result === 'provisioning') {
        expect(screen.getByRole('textbox', { name: 'Unsaved publication' })).toBe(input);
        expect((input as HTMLInputElement).value).toBe('publish step: unsaved title');
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(screen.queryByRole('link', { name: 'Sales' }) !== null).toBe(result === 'active');
      } else {
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
        if (result === 'failure') {
          expect(screen.getByRole('alert')).toBeTruthy();
          expect(navigation.replace).not.toHaveBeenCalled();
          await act(async () => {});
          expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(2);
          capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('provisioning'));
          fireEvent.click(screen.getByRole('button', { name: 'Retry seller access' }));
          const remounted = await screen.findByRole('textbox', { name: 'Unsaved publication' });
          expect(remounted).not.toBe(input);
          expect((remounted as HTMLInputElement).value).toBe('');
          await expectMountsSettledAt(2);
          expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(3);
          return;
        }
        expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(result === 'not_requested' ? '/dashboard' : '/dashboard/inquiries');
      }
      expect(mounts).toBe(1);
    } finally { error.mockRestore(); }
  });

  it.each(['success', 'error'])(
    'rejects an in-flight old-token %s after same-owner rotation resolves a denial', async (completion) => {
      const old = deferred<ReturnType<typeof capability>>();
      const latest = deferred<ReturnType<typeof capability>>();
      capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('active'))
        .mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
      render(<DashboardLayout><div>rotation child</div></DashboardLayout>);
      await screen.findByRole('link', { name: 'Seller Workspace' });
      act(changed);
      act(() => useAuthStore.setState({ token: 'replacement-token' }));
      expect(screen.getByText('rotation child')).toBeTruthy();
      await act(async () => latest.resolve(capability('suspended')));
      expect(screen.queryByText('rotation child')).toBeNull();
      await act(async () => {
        if (completion === 'success') old.resolve(capability('active'));
        else old.reject(new Error('superseded credential error'));
      });
      expect(screen.queryByText('rotation child')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/dashboard/inquiries');
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).toHaveBeenCalledTimes(1);
      expect(gatewaysApi.listSellerGateways).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['account change', 'signout', 'missing token', 'loading auth', 'unhydrated'])(
    'immediately hides a ready snapshot during refresh on %s', async (transition) => {
      const read = deferred<ReturnType<typeof capability>>();
      capabilitiesApi.getCapabilities.mockResolvedValueOnce(capability('active')).mockReturnValueOnce(read.promise);
      render(<DashboardLayout><div>private publish step</div></DashboardLayout>);
      await screen.findByRole('link', { name: 'Seller Workspace' });
      act(changed);
      expect(screen.getByText('private publish step')).toBeTruthy();
      act(() => {
        if (transition === 'account change') signIn({ id: 'user-2' });
        else if (transition === 'signout') useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
        else if (transition === 'missing token') useAuthStore.setState({ token: null });
        else if (transition === 'loading auth') useAuthStore.setState({ isLoading: true });
        else useAuthStore.setState({ hydrated: false });
      });
      expect(screen.queryByText('private publish step')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Listings' })).toBeNull();
      await act(async () => read.resolve(capability('active')));
      expect(screen.queryByText('private publish step')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Seller Workspace' })).toBeNull();
      expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).toHaveBeenCalledTimes(1);
      expect(gatewaysApi.listSellerGateways).toHaveBeenCalledTimes(1);
    }
  );

  it('cleans up the event listener and rejects late completions on unmount', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const read = deferred<ReturnType<typeof capability>>();
    capabilitiesApi.getCapabilities.mockReturnValueOnce(read.promise);
    const view = render(<DashboardLayout><div>unmounted child</div></DashboardLayout>);
    const listener = add.mock.calls.find(([name]) => name === 'capabilities:changed')?.[1];
    expect(listener).toBeTypeOf('function');
    view.unmount();
    expect(remove).toHaveBeenCalledWith('capabilities:changed', listener);
    act(changed);
    await act(async () => read.resolve(capability('active')));
    expect(capabilitiesApi.getCapabilities).toHaveBeenCalledTimes(1);
    expect(sellerWorkspaceApi.getSellerWorkspaceCapabilities).not.toHaveBeenCalled();
    expect(gatewaysApi.listSellerGateways).not.toHaveBeenCalled();
  });
});
