// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getSellerPlaybook } from '@/api/sellerPlaybook';
import InstructYourAiPanel from './InstructYourAiPanel';

vi.mock('@/api/sellerPlaybook', () => ({ getSellerPlaybook: vi.fn() }));
const playbook = {
  available: true,
  floorsAvailable: true,
  prompts: { dailyTriage: 'Triage', dealPrep: 'Deal', validationMonitoring: 'Check' },
  skillMarkdown: '# Instructions\n',
  pythonRecipe: 'import time\n',
};
const writeText = vi.fn();

beforeEach(() => {
  vi.mocked(getSellerPlaybook).mockResolvedValue(playbook);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('copies each server instruction in one click and confirms the selection', async () => {
  render(<InstructYourAiPanel isOwner={() => true} />);
  await screen.findByText('Copy Daily triage');
  for (const [label, value] of [
    ['Daily triage', 'Triage'],
    ['Deal prep', 'Deal'],
    ['Validation monitoring', 'Check'],
    ['SKILL.md', playbook.skillMarkdown],
    ['Python recipe', playbook.pythonRecipe],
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
  fireEvent.click(await screen.findByText('Copy Deal prep'));
  await screen.findByText(/Allow clipboard access/);
});

it('holds pricing and disables the missing recipe until a successful retry', async () => {
  vi.mocked(getSellerPlaybook).mockResolvedValueOnce({
    ...playbook, available: false, floorsAvailable: false, pythonRecipe: null,
  });
  render(<InstructYourAiPanel isOwner={() => true} />);
  await screen.findByText(/Wait to set prices/);
  expect(screen.getByText('Copy Python recipe').hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByText('Try again'));
  expect((await screen.findByText('Copy Python recipe')).hasAttribute('disabled')).toBe(false);
  expect(screen.queryByText(/Wait to set prices/)).toBeNull();
});

it('ignores a late response from a retired account and aborts on unmount', async () => {
  let resolve!: (value: typeof playbook) => void;
  vi.mocked(getSellerPlaybook).mockReturnValueOnce(new Promise(r => { resolve = r; }));
  let current = true;
  const { unmount } = render(<InstructYourAiPanel isOwner={() => current} />);
  const signal = vi.mocked(getSellerPlaybook).mock.calls[0][1]!;
  current = false;
  await act(async () => resolve(playbook));
  expect(screen.queryByText('Copy Daily triage')).toBeNull();
  unmount();
  expect(signal.aborted).toBe(true);
});

it('ignores late clipboard feedback and prevents copying after account retirement', async () => {
  let finish!: () => void;
  writeText.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  let current = true;
  render(<InstructYourAiPanel isOwner={() => current} />);
  fireEvent.click(await screen.findByText('Copy Deal prep'));
  current = false;
  await act(async () => finish());
  expect(screen.queryByText('Copied Deal prep.')).toBeNull();
  fireEvent.click(screen.getByText('Copy SKILL.md'));
  expect(writeText).toHaveBeenCalledTimes(1);
});
