// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getSellerPlaybook } from '@/api/sellerPlaybook';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import SellerAiPage, { metadata } from './page';

vi.mock('@/api/sellerPlaybook', () => ({ getSellerPlaybook: vi.fn() }));
const playbook = {
  available: true,
  floorsAvailable: true,
  prompts: { dailyTriage: 'Read the next question', dealPrep: 'Check the listing', validationMonitoring: 'Review the results' },
  skillMarkdown: '# Seller guide\n<script>Example</script>',
  pythonRecipe: 'import time\n',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('explains account choice, automatic reviews and actions reserved for the seller', async () => {
  vi.mocked(getSellerPlaybook).mockResolvedValue(playbook);
  const { container } = render(<SellerAiPage />);
  expect(metadata.alternates?.canonical).toBe('/docs/seller-ai');
  expect(screen.getByRole('heading', { name: 'Instruct Your AI' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe('/docs/claude');
  for (const phrase of ['personal account', 'company account', '30 minutes', 'buyer or another third party',
    'Opening the link alone changes nothing', 'cloud storage', 'buckets', 'private offers', 'sign licences', 'payout settings']) {
    expect(container.textContent).toContain(phrase);
  }
  await screen.findByText('Read the next question');
  expect(container.textContent).toContain('Check the listing');
  expect(container.textContent).toContain('Review the results');
  expect(container.querySelector('script')).toBeNull();
  expect(container.textContent).toContain(playbook.skillMarkdown);
  expect(container.textContent).toContain(playbook.pythonRecipe);
});

it('copies the exact files and clears the previous account’s instructions on a session change', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.mocked(getSellerPlaybook).mockResolvedValueOnce(playbook).mockResolvedValueOnce({
    ...playbook, available: false, floorsAvailable: false, skillMarkdown: 'General instructions', pythonRecipe: null,
  });
  render(<SellerAiPage />);
  fireEvent.click(await screen.findByText('Copy SKILL.md'));
  await screen.findByText('Copied SKILL.md.');
  fireEvent.click(screen.getByText('Copy Python recipe'));
  await screen.findByText('Copied Python recipe.');
  expect(writeText.mock.calls).toEqual([[playbook.skillMarkdown], [playbook.pythonRecipe]]);
  await act(async () => { advanceAuthSessionOwner(false); });
  expect(screen.queryByText('Copied Python recipe.')).toBeNull();
  expect(screen.queryByText(playbook.skillMarkdown)).toBeNull();
  expect(screen.getByText('General instructions')).toBeTruthy();
  expect(screen.getByText('Copy Python recipe').hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(/Wait to set prices/)).toBeTruthy();
});
