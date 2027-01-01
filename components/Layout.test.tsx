// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { Layout } from './Layout';

const navigation = vi.hoisted(() => ({
  pathname: '/legal/terms',
  search: '',
  push: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  user: null,
  isAuthenticated: false,
  logout: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: () => auth,
}));

vi.mock('@/components/NotificationCenter', () => ({
  default: () => null,
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { children: ReactNode; href: string }) => (
    <a href={href} data-next-link="true" {...props}>
      {children}
    </a>
  ),
}));

function renderSignedOutLayout() {
  render(<Layout><div>Page content</div></Layout>);
  fireEvent.click(screen.getByRole('button', { name: 'Toggle menu' }));
  return screen.getAllByRole('link', { name: 'Sign up' });
}

describe('Layout registration links', () => {
  beforeEach(() => {
    navigation.pathname = '/legal/terms';
    navigation.search = '';
    navigation.push.mockClear();
  });

  it('names the header and footer logo links on listing detail', () => {
    navigation.pathname = '/listings/retail-data';
    render(<Layout><div>Dataset details</div></Layout>);

    for (const landmark of ['banner', 'contentinfo']) {
      const link = within(screen.getByRole(landmark)).getByRole('link', { name: 'ai.market home' });
      expect(link.getAttribute('aria-label')).toBe('ai.market home');
      expect(link.getAttribute('href')).toBe('/');
    }
  });

  it('renders one on-site newsletter form in the signed-out footer with existing legal links', () => {
    render(<Layout><div>Page content</div></Layout>);
    expect(screen.getByRole('link', { name: 'How we verify data' }).getAttribute('href')).toBe('/verified');
    const form = screen.getByRole('form', { name: 'Newsletter subscription' });
    expect(form.closest('footer')).not.toBeNull();
    expect(screen.getAllByRole('textbox', { name: 'Newsletter email' })).toHaveLength(1);
    expect(document.querySelector('a[href^="mailto:support@ai.market?subject=Newsletter"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Terms' }).getAttribute('href')).toBe('/legal/terms');
    for (const link of screen.getAllByRole('link', { name: 'Privacy Notice' })) {
      expect(link.getAttribute('href')).toBe('/legal/privacy');
    }
  });

  it('links both current licence documents from the legal footer menu', () => {
    render(<Layout><div>Page content</div></Layout>);
    const legal = within(screen.getByRole('heading', { name: 'Legal' }).parentElement!);
    expect(legal.getByRole('link', { name: 'Acceptance and disputes' }).getAttribute('href')).toBe('/legal/acceptance-and-disputes');
    expect(legal.getByRole('link', { name: 'Standard Data Licence' }).getAttribute('href')).toBe('/licenses/standard/1.1/ai-training');
    expect(legal.getByRole('link', { name: 'Marketplace Listing Covenant' }).getAttribute('href')).toBe('/licenses/marketplace-listing/1.1');
  });

  it('restores a validated listing redirect from both desktop and mobile terms Sign up actions', () => {
    const listingRedirect = '/listings/new-york-city-vehicle-collisions-281a2b31';
    navigation.search = new URLSearchParams({ redirect: listingRedirect }).toString();

    const signUpLinks = renderSignedOutLayout();

    expect(signUpLinks).toHaveLength(2);
    for (const link of signUpLinks) {
      expect(link.getAttribute('href')).toBe(
        `/register?redirect=${encodeURIComponent(listingRedirect)}`
      );
    }
  });

  it.each([
    ['an ordinary terms visit', ''],
    ['an external redirect', new URLSearchParams({ redirect: 'https://evil.example/listings/stolen' }).toString()],
    ['a protocol-relative redirect', new URLSearchParams({ redirect: '//evil.example/listings/stolen' }).toString()],
    ['a malformed redirect', 'redirect=%E0%A4%A'],
    ['a valid non-listing redirect', new URLSearchParams({ redirect: '/dashboard?tab=orders' }).toString()],
    ['a non-detail listing redirect', new URLSearchParams({ redirect: '/listings' }).toString()],
    ['a nested listing path', new URLSearchParams({ redirect: '/listings/safe/extra' }).toString()],
  ])('keeps both terms Sign up actions generic for %s', (_label, search) => {
    navigation.search = search;

    const signUpLinks = renderSignedOutLayout();

    expect(signUpLinks).toHaveLength(2);
    for (const link of signUpLinks) {
      expect(link.getAttribute('href')).toBe('/register');
    }
  });

  it.each([
    '/pricing',
    '/legal/terms/accept',
    '/legal/terms/',
  ])('keeps global Sign up actions generic on the exact path %s', (pathname) => {
    navigation.pathname = pathname;
    navigation.search = new URLSearchParams({ redirect: '/listings/ignored' }).toString();

    const signUpLinks = renderSignedOutLayout();

    expect(signUpLinks).toHaveLength(2);
    for (const link of signUpLinks) {
      expect(link.getAttribute('href')).toBe('/register');
    }
  });
});

const requestId = '00000000-0000-4000-8000-000000000001';
const responseId = '00000000-0000-4000-8000-000000000002';

it.each([
  [`response_id=${responseId}&search=50%25+discount`, `/requests/${requestId}?response_id=${responseId}`],
  [`response_id=${responseId}&response_id=${responseId}`, null],
  ['response_id=invalid', null],
])('uses the canonical redirect in both header sign-in links for %s', (search, returnPath) => {
  navigation.pathname = `/requests/${requestId}`;
  navigation.search = search;
  renderSignedOutLayout();

  const signInLinks = screen.getAllByRole('link', { name: 'Sign in' });
  expect(signInLinks).toHaveLength(2);
  for (const link of signInLinks) {
    expect(link.getAttribute('href')).toBe(returnPath ? `/login?redirect=${encodeURIComponent(returnPath)}` : '/login');
  }
});

it.each(['/', '/search', '/legal/terms', '/requests/retail-data'])('links the desktop header directly to /requests from %s', (pathname) => {
  navigation.pathname = pathname;
  navigation.search = pathname.startsWith('/requests/') ? 'page=3&category=retail' : '';
  render(<Layout><div>Page content</div></Layout>);

  const header = within(screen.getByRole('banner'));
  const navigationMenu = within(header.getByRole('navigation'));
  const link = navigationMenu.getByRole('link', { name: 'Buyer Requests' });
  expect(link.getAttribute('href')).toBe('/requests');
  expect(link.hasAttribute('data-next-link')).toBe(false);

  let defaultPrevented: boolean | undefined;
  window.addEventListener('click', (event) => {
    defaultPrevented = event.defaultPrevented;
    event.preventDefault(); // Stop jsdom from attempting the document navigation.
  }, { once: true });
  fireEvent.click(link);
  expect(defaultPrevented).toBe(false);
});
