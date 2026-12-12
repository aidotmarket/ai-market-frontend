// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import LoadingDataset from './loading';

it('shows a loading status with decorative placeholders hidden from assistive technology', () => {
  const { container } = render(<LoadingDataset />);

  expect(screen.getByRole('status').textContent).toBe('Loading dataset...');
  expect(container.querySelector('[aria-hidden="true"]')?.childElementCount).toBeGreaterThan(0);
});
