// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import axios, { AxiosError, type AxiosAdapter } from 'axios';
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
const originalAdapter = api.defaults.adapter;

beforeEach(() => {
  useAuthStore.setState(session);
});

afterEach(() => {
  cleanup();
  api.defaults.adapter = originalAdapter;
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
  expect(screen.getByRole('link', { name: 'Sign in as a seller' }).getAttribute('href')).toBe('/login?redirect=%2Fdocs%2Fseller-ai');
  expect(screen.getByText('Review changes in your browser')).toBeTruthy();
  expect(screen.queryByText(/Copy a prompt|couldn’t load|Try again/)).toBeNull();

  act(() => useAuthStore.setState(session));
  await screen.findByText('Read the next question');
  expect(get).toHaveBeenCalledOnce();
  expect(screen.getByText('Copy a prompt')).toBeTruthy();
  expect(screen.queryByText(/Sign in as a seller/)).toBeNull();
});

it.each(['success', 'failed refresh', 'second 401'])('handles an expired token with one refresh: %s', async outcome => {
  const refresh = vi.spyOn(axios, 'post');
  if (outcome === 'failed refresh') refresh.mockRejectedValue(new Error('Refresh failed'));
  else refresh.mockResolvedValue({ data: { access_token: 'fresh-token' } });

  const requests: string[] = [];
  const adapter: AxiosAdapter = async config => {
    requests.push(`${config.url} ${config.headers.Authorization}`);
    const response = { config, headers: {}, statusText: '', status: 401, data: {} };
    if (outcome === 'success' && config.headers.Authorization === 'Bearer fresh-token') {
      return { ...response, status: 200, data: playbook };
    }
    throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, undefined, response);
  };
  api.defaults.adapter = adapter;
  const { container } = render(<SellerAiPage />);
  if (outcome === 'success') {
    await screen.findByText('Read the next question');
    expect(screen.queryByText(/Sign in as a seller/)).toBeNull();
  } else {
    await screen.findByText('Sign in as a seller');
    expect(container.textContent).toContain('Sign in as a seller to copy instructions for your account.');
    expect(screen.queryByText(/Copy a prompt|couldn’t load/)).toBeNull();
  }
  expect(refresh).toHaveBeenCalledOnce();
  expect(requests).toEqual(outcome === 'failed refresh'
    ? ['/seller/playbook Bearer access-token']
    : ['/seller/playbook Bearer access-token', '/seller/playbook Bearer fresh-token']);
});

it('shows the account guidance and browser review section for 403', async () => {
  vi.spyOn(api, 'get').mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } });
  const { container } = render(<SellerAiPage />);
  await screen.findByText('Review changes in your browser');
  expect(container.textContent).toContain('These instructions are for active seller accounts.');
  expect(screen.getByRole('link', { name: 'seller accounts' }).getAttribute('href')).toBe('/dashboard');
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
