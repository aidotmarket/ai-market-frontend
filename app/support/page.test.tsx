// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import SupportPage from './page';

it('offers a mailto link with a selectable, non-draggable support address', () => {
  render(<SupportPage />);

  const email = screen.getByRole('link', { name: 'support@ai.market' });
  expect(email.getAttribute('href')).toBe('mailto:support@ai.market');
  expect(email.textContent).toBe('support@ai.market');
  expect(email.classList.contains('select-text')).toBe(true);
  expect(email.getAttribute('draggable')).toBe('false');
});

it('links to the Claude guide and directs ChatGPT users to the support address', () => {
  render(<SupportPage />);

  const claude = screen.getByRole('link', { name: 'Claude can connect today' });
  expect(claude.getAttribute('href')).toBe('/docs/claude');
  expect(claude.closest('p')?.textContent).toContain('ChatGPT can’t connect to ai.market yet.');
  const supportLink = screen.getByRole('link', { name: 'Email support' });
  expect(supportLink.getAttribute('href')).toBe('#email-support');
  const emailSection = document.getElementById('email-support');
  expect(emailSection?.contains(screen.getByRole('link', { name: 'support@ai.market' }))).toBe(true);
  expect(emailSection?.textContent).toContain('data listing questions');
});
