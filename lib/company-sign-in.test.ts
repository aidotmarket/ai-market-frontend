// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { companyReturnAllowed, isCompanySignInReturnPopup } from './company-sign-in';

const id = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ORG_SSO_WEB_RETURN_ENABLED', 'true');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(['/dashboard/settings', `/confirm/${id}`])('allows return path %s', path => {
  expect(companyReturnAllowed(path)).toBe(true);
});

it.each([
  '/dashboard/settings?x=1',
  '/dashboard/settings#security',
  `https://evil.test/confirm/${id}`,
  `/confirm/${id}?t=credential`,
  '/dashboard',
  '/confirm/ABCDEFAB-1111-4111-8111-111111111111',
  '/%64ashboard/settings',
  `/confirm/${id}\n`,
])('refuses a tampered target %s', path => {
  expect(companyReturnAllowed(path)).toBe(false);
});

it('leaves cookie restoration to the original window on popup return only', () => {
  window.history.replaceState(null, '', '/dashboard/settings');
  Object.defineProperty(window, 'opener', { configurable: true, value: { aimCompanySignInPopup: window } });
  expect(isCompanySignInReturnPopup()).toBe(true);
  vi.stubEnv('NEXT_PUBLIC_ORG_SSO_WEB_RETURN_ENABLED', 'false');
  expect(isCompanySignInReturnPopup()).toBe(false);
  vi.stubEnv('NEXT_PUBLIC_ORG_SSO_WEB_RETURN_ENABLED', 'true');
  window.history.replaceState(null, '', '/dashboard/settings?tampered=1');
  expect(isCompanySignInReturnPopup()).toBe(false);
  Object.defineProperty(window, 'opener', { configurable: true, value: null });
});
