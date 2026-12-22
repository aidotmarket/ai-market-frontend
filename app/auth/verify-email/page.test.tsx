// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import VerifyEmailPage from './page';

const { verifyEmail, useSearchParams } = vi.hoisted(() => ({ verifyEmail: vi.fn(), useSearchParams: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams }));
vi.mock('@/api/auth', () => ({ verifyEmail }));
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn().mockResolvedValue(false) }));
beforeEach(() => {
  verifyEmail.mockReset();
  useSearchParams.mockReturnValue(new URLSearchParams());
});
afterEach(cleanup);

it('explains an incomplete link and keeps the sign-in recovery action', async () => {
  render(<VerifyEmailPage />);
  expect(await screen.findByText('This link is incomplete. Open the latest email from us, or request a new one from the sign-in page.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe('/login');
  expect(verifyEmail).not.toHaveBeenCalled();
});

it('offers independent sign-in after verification in the other tab', async () => {
  useSearchParams.mockReturnValue(new URLSearchParams('token=synthetic'));
  verifyEmail.mockResolvedValue({ message: 'Your email is verified.' });
  render(<VerifyEmailPage />);

  expect(await screen.findByText("You're verified")).toBeTruthy();
  expect(screen.getByText('If you started in another tab, return to that tab to sign in.')).toBeTruthy();
  expect(screen.getByRole('link', { name: /^Sign in$/ }).getAttribute('href')).toBe('/login');
  expect(verifyEmail).toHaveBeenCalledExactlyOnceWith('synthetic');
});
