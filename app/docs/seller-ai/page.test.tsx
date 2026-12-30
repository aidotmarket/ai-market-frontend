// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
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

afterEach(() => {
  cleanup();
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
