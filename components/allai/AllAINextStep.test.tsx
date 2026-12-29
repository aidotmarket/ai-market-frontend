// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));

vi.mock('./AllAIContext', async () => {
  const actual = await vi.importActual<typeof import('./AllAIContext')>('./AllAIContext');
  return { ...actual, useAllAI: () => ({ locale: 'en' }) };
});

import AllAINextStep from './AllAINextStep';

afterEach(cleanup);

it('routes account-required actions through registration', () => {
  render(
    <AllAINextStep
      nextStep={{
        action: 'buy_listing',
        label: 'Buy this listing',
        url: '/listings/example',
        requires_account: true,
      }}
    />
  );

  expect(screen.getByText('You only need an account for the option below.')).not.toBeNull();
  expect(screen.getByRole('link', { name: 'Buy this listing' }).getAttribute('href')).toBe(
    '/register?redirect=%2Flistings%2Fexample'
  );
});

it('keeps public next steps ungated', () => {
  render(
    <AllAINextStep
      nextStep={{
        action: 'browse_listings',
        label: 'Browse listings',
        url: '/listings',
        requires_account: false,
      }}
    />
  );

  expect(screen.queryByText('You only need an account for the option below.')).toBeNull();
  expect(screen.getByRole('link', { name: 'Browse listings' }).getAttribute('href')).toBe(
    '/listings'
  );
});

it('disables prefetch for a public listing detail next step', () => {
  render(
    <AllAINextStep
      nextStep={{
        action: 'browse_listings',
        label: 'View listing',
        url: '/listings/example',
        requires_account: false,
      }}
    />
  );

  const link = screen.getByRole('link', { name: 'View listing' });
  expect(link.getAttribute('href')).toBe('/listings/example');
  expect(link.getAttribute('data-prefetch')).toBe('false');
});
