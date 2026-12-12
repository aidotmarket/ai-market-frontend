// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import PrePurchaseLicensor from './PrePurchaseLicensor';

afterEach(cleanup);

it('explains the licensor attribution and links to the marketplace terms', () => {
  render(<PrePurchaseLicensor />);

  expect(screen.getByText('Licensor: verified seller via ai.market')).toBeTruthy();
  expect(screen.getByText('Checkout and licence signing are arranged through ai.market, with payment processed by a third-party payment provider (including Stripe).')).toBeTruthy();
  expect(screen.getByText("The licensor's legal identity is recorded in the signed licence held by ai.market.")).toBeTruthy();
  expect(screen.getByText('In your licence record, the seller field refers to the seller by order number.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Read the ai.market Terms of Service' }).getAttribute('href')).toBe('/legal/terms');
});

it('lets the licensor note wrap on narrow screens', () => {
  const { container } = render(<PrePurchaseLicensor />);

  expect(container.firstElementChild?.className.split(' ')).toEqual(
    expect.arrayContaining(['min-w-0', 'max-w-full', 'whitespace-normal', 'wrap-anywhere']),
  );
  expect(container.querySelector('.truncate, .whitespace-nowrap')).toBeNull();
});
