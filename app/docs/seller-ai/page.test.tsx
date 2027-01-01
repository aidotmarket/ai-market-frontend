// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import SellerAiPage, { metadata } from './page';

const playbook = {
  tools: { get_seller_action_queue: {} },
  floors: { pricing_hold: false },
  '/dashboard': { 'Copy-Prompts': {
    'Daily triage': 'Read the next question',
    'Deal prep': 'Check the listing',
    'Validation monitoring': 'Review the results',
  } },
  'SKILL.md': '# Seller guide\n<script>Example</script>',
  polling_recipe: 'import time\n',
};

const session = { hydrated: true, isLoading: false, isAuthenticated: true, token: 'access-token' };

beforeEach(() => {
  useAuthStore.setState(session);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('explains account choice, automatic reviews and actions reserved for the seller', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: playbook });
  const { container } = render(<SellerAiPage />);
  expect(metadata.alternates?.canonical).toBe('/docs/seller-ai');
  expect(screen.getByRole('heading', { name: 'Instruct Your AI' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe('/docs/claude');
  await screen.findByText('Read the next question');
  for (const phrase of ['personal account', 'company account', '30 minutes', 'buyer or another third party',
    'Confirm the change on ai.market.', 'Opening the link alone changes nothing', 'cloud storage', 'buckets', 'private offers', 'sign licences', 'payout settings']) {
    expect(container.textContent).toContain(phrase);
  }
  expect(container.textContent).toContain('Check the listing');
  expect(container.textContent).toContain('Review the results');
  expect(container.querySelector('script')).toBeNull();
  expect(container.textContent).toContain(playbook['SKILL.md']);
  expect(container.textContent).toContain(playbook.polling_recipe);
});

it('waits for session restoration, skips the request when signed out and loads prompts on sign-in', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: playbook });
  useAuthStore.setState({ hydrated: false, isAuthenticated: false, token: null });
  const { container } = render(<SellerAiPage />);
  expect(screen.queryByText(/Sign in as a seller/)).toBeNull();
  act(() => useAuthStore.setState({ hydrated: true, isLoading: true }));
  expect(screen.queryByText(/Sign in as a seller/)).toBeNull();
  act(() => useAuthStore.setState({ isLoading: false }));
  expect(get).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Sign in as a seller to copy instructions for your account.');
  expect(screen.getByRole('link', { name: 'Sign in as a seller' }).getAttribute('href')).toBe('/login');
  expect(screen.getByText('Review changes in your browser')).toBeTruthy();
  expect(screen.queryByText(/Copy a prompt|couldn’t load|Try again/)).toBeNull();

  act(() => useAuthStore.setState(session));
  await screen.findByText('Read the next question');
  expect(get).toHaveBeenCalledOnce();
  expect(screen.getByText('Copy a prompt')).toBeTruthy();
  expect(screen.queryByText(/Sign in as a seller/)).toBeNull();
});

it.each([
  [401, 'Sign in as a seller to copy instructions for your account.', 'Sign in as a seller', '/login'],
  [403, 'These instructions are for seller accounts.', 'seller accounts', '/dashboard'],
] as const)('shows the account guidance and browser review section for %i', async (status, message, link, href) => {
  vi.spyOn(api, 'get').mockRejectedValueOnce({ isAxiosError: true, response: { status } });
  const { container } = render(<SellerAiPage />);
  await screen.findByText('Review changes in your browser');
  expect(container.textContent).toContain(message);
  expect(screen.getByRole('link', { name: link }).getAttribute('href')).toBe(href);
  expect(screen.queryByText(/Copy a prompt|couldn’t load/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps the error and retry for a server failure', async () => {
  vi.spyOn(api, 'get').mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } });
  render(<SellerAiPage />);
  await screen.findByText('We couldn’t load the seller assistant instructions right now.');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it('keeps only connection basics and Web-only actions when the endpoint returns 404', async () => {
  vi.spyOn(api, 'get').mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } });
  render(<SellerAiPage />);
  await act(async () => {});
  expect(api.get).toHaveBeenCalledOnce();
  expect(screen.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe('/docs/claude');
  expect(screen.getByText('Issue private offers and sign licences.')).toBeTruthy();
  expect(screen.queryByText(/30 minutes|Copy a prompt|SKILL.md|Python recipe|couldn’t load/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('copies the exact files and clears the previous account’s instructions on a session change', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.spyOn(api, 'get').mockResolvedValueOnce({ data: playbook }).mockResolvedValueOnce({ data: {
    ...playbook, floors: { pricing_hold: true }, 'SKILL.md': 'New instructions', polling_recipe: null,
  } });
  render(<SellerAiPage />);
  fireEvent.click(await screen.findByText('Copy SKILL.md'));
  await screen.findByText('Copied SKILL.md.');
  fireEvent.click(screen.getByText('Copy Python recipe'));
  await screen.findByText('Copied Python recipe.');
  expect(writeText.mock.calls).toEqual([[playbook['SKILL.md']], [playbook.polling_recipe]]);
  await act(async () => { advanceAuthSessionOwner(false); });
  expect(screen.queryByText('Copied Python recipe.')).toBeNull();
  expect(screen.queryByText(playbook['SKILL.md'])).toBeNull();
  expect(screen.getByText('New instructions')).toBeTruthy();
  expect(screen.queryByText(/Python recipe|Slack updates|couldn’t load|Try again/)).toBeNull();
  expect(screen.getByText(/leave prices out of assistant drafts/)).toBeTruthy();
});
