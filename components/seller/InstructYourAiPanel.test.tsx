// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import InstructYourAiPanel from './InstructYourAiPanel';

const playbook = {
  tools: { get_seller_action_queue: {} },
  floors: { pricing_hold: false },
  '/dashboard': { 'Copy-Prompts': {
    'Daily triage': 'Triage',
    'Deal prep': 'Deal',
    'Validation monitoring': 'Check',
  } },
  'SKILL.md': '# Instructions\n',
  polling_recipe: 'import time\n',
};
const writeText = vi.fn();

beforeEach(() => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: playbook });
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('copies each server instruction in one click and confirms the selection', async () => {
  render(<InstructYourAiPanel isOwner={() => true} />);
  await screen.findByText('Copy prompt to answer buyer questions');
  for (const [label, value] of [
    ['prompt to answer buyer questions', 'Triage'],
    ['prompt to prepare a deal', 'Deal'],
    ['prompt to check test results', 'Check'],
    ['SKILL.md', playbook['SKILL.md']],
    ['Python recipe', playbook.polling_recipe],
  ]) {
    const button = screen.getByRole('button', { name: `Copy ${label}` });
    expect(button.className).toContain('min-h-11');
    expect(button.className).toContain('focus-visible:outline');
    fireEvent.click(button);
    expect(writeText).toHaveBeenLastCalledWith(value);
    await screen.findByText(`Copied ${label}.`);
  }
  expect(writeText).toHaveBeenCalledTimes(5);
});

it('explains how to retry a refused clipboard write', async () => {
  writeText.mockRejectedValueOnce(new Error('Permission denied'));
  render(<InstructYourAiPanel isOwner={() => true} />);
  fireEvent.click(await screen.findByText('Copy prompt to prepare a deal'));
  await screen.findByText(/Allow clipboard access/);
});

it.each([401, 403, 404])('renders nothing when the playbook endpoint returns %i', async (status) => {
  vi.mocked(api.get).mockRejectedValueOnce({ isAxiosError: true, response: { status } });
  const { container } = render(<InstructYourAiPanel isOwner={() => true} />);
  await act(async () => {});
  expect(api.get).toHaveBeenCalledOnce();
  expect(container.firstChild).toBeNull();
});

it('shows the assistant pricing notice without a recipe, error or retry', async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ data: {
    ...playbook, floors: { pricing_hold: true }, polling_recipe: null,
  } });
  render(<InstructYourAiPanel isOwner={() => true} />);
  await screen.findByText('Minimum prices for new validation passes aren’t confirmed yet, so leave prices out of assistant drafts and check ai.market before quoting.');
  expect(screen.getByRole('heading', { name: 'Technical details for your IT team' })).toBeTruthy();
  expect(screen.getByText('Copy SKILL.md')).toBeTruthy();
  expect(screen.queryByText(/Python recipe|couldn’t load|Try again/)).toBeNull();
});

it('keeps focus on the mounted disabled retry button until the request finishes', async () => {
  let finish!: () => void;
  vi.mocked(api.get).mockRejectedValueOnce(new Error('Offline'))
    .mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data: playbook }); }));
  render(<InstructYourAiPanel isOwner={() => true} />);
  const button = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.getByText('We couldn’t load the seller assistant instructions right now.')).toBeTruthy();
  button.focus();
  fireEvent.click(button);
  expect(screen.getByRole('button', { name: 'Try again' })).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(button.hasAttribute('disabled')).toBe(true);
  await act(async () => finish());
  expect(screen.queryByText('Try again')).toBeNull();
  expect(screen.getByText('Copy SKILL.md')).toBeTruthy();
});

it('ignores a late response from a retired account and aborts on unmount', async () => {
  let finish!: () => void;
  vi.mocked(api.get).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data: playbook }); }));
  let current = true;
  const { unmount } = render(<InstructYourAiPanel isOwner={() => current} />);
  const signal = vi.mocked(api.get).mock.calls[0][1]!.signal!;
  current = false;
  await act(async () => finish());
  expect(screen.queryByText('Copy prompt to answer buyer questions')).toBeNull();
  unmount();
  expect(signal.aborted).toBe(true);
});

it('ignores late clipboard feedback and prevents copying after account retirement', async () => {
  let finish!: () => void;
  writeText.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  let current = true;
  render(<InstructYourAiPanel isOwner={() => current} />);
  fireEvent.click(await screen.findByText('Copy prompt to prepare a deal'));
  current = false;
  await act(async () => finish());
  expect(screen.queryByText('Copied prompt to prepare a deal.')).toBeNull();
  fireEvent.click(screen.getByText('Copy SKILL.md'));
  expect(writeText).toHaveBeenCalledTimes(1);
});
