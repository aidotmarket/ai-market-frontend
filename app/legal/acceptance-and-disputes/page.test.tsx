// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import AcceptanceAndDisputesPage from './page';

it('renders the public summary with the governing terms and review limits', () => {
  render(<AcceptanceAndDisputesPage />);
  expect(screen.getByRole('heading', { name: 'Accepting data and reporting a problem' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Terms and Conditions' }).getAttribute('href')).toBe('/legal/terms');
  expect(screen.getByText(/adds no new rights/)).toBeTruthy();
  expect(screen.getByText(/7 days after delivery/)).toBeTruthy();
  expect(screen.getByText(/48 hours from confirmation/).textContent).toContain('up to 90 days');
  expect(screen.getByText(/do not get a 90-day right to a refund/)).toBeTruthy();
});
