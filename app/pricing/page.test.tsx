// @vitest-environment jsdom

import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PricingPage from './page';

const serverTerms = vi.hoisted(() => ({ getPublicTermsVersion: vi.fn() }));
vi.mock('@/lib/publicTermsVersion', () => serverTerms);
const legal = vi.hoisted(() => ({ getCurrentTerms: vi.fn() }));
vi.mock('@/api/legal', () => legal);
beforeEach(() => { serverTerms.getPublicTermsVersion.mockResolvedValue('1.1'); legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.1' }); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('PricingPage', () => {
  it('publishes the complete seller and buyer fee schedule', async () => {
    render(await PricingPage());

    expect(screen.getByRole('heading', { name: 'One published fee schedule.' })).toBeTruthy();
    expect(screen.getByText('There are no listing fees.')).toBeTruthy();
    expect(screen.getByText(/deducts a 5% commission/)).toBeTruthy();
    const buyerCard = screen.getByRole('heading', { name: 'Pay the listing price plus transaction costs.' }).closest('section')!;
    expect(within(buyerCard).getAllByRole('listitem')[0].textContent).toBe('Listing prices are one-time payments.');
    expect(within(buyerCard).getByText('Buyers pay the applicable payment-provider costs, including Stripe or escrow fees.')).toBeTruthy();
    expect(within(buyerCard).queryByText(/stablecoin|USDC|Solana|crypto/i)).toBeNull();
    expect(screen.getByText(/sales tax, VAT, or similar tax/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Read Section 5/ }).getAttribute('href')).toBe(
      '/legal/terms#fees',
    );
  });
});

it('switches 1.2 card claims to the approved seller-bears text', async () => {
  serverTerms.getPublicTermsVersion.mockResolvedValue('1.2');
  legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.2' });
  render(await PricingPage());
  for (const copy of [
    'List free. When your data sells, you keep 95% of the price, less the card processing fee.',
    'You receive the listing price less our 5% commission and the card processing fee.',
    'You pay the price shown. No added card fees.',
    'The seller covers the card processing fee, so the price you see is the price you pay, plus any applicable tax.',
    'Sellers list for free and pay 5% plus the card processing fee only when a sale goes through. Buyers pay the listing price and any applicable tax.',
    'The total at checkout is the listing price plus any applicable tax.',
  ]) expect(screen.getByText(copy)).toBeTruthy();
  expect(screen.queryByText('List free. Keep 95% when data sells.')).toBeNull();
  expect(screen.queryByText(/payment-provider costs|stablecoin|USDC|Solana|crypto/i)).toBeNull();
  expect(screen.queryByText(/90.day|48.hours|payout hold/i)).toBeNull();
  expect(screen.getByRole('link', { name: /Read Section 5/ }).getAttribute('href')).toBe('/legal/terms#fees');
});

it('shows what is free while keeping the served 1.1 fee copy', async () => {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(await PricingPage());
  const request = container.querySelector('a[href="/requests"]')!.closest('p')!;
  expect(request.textContent).toBe('Post a Data Request for free. Free account needed.');
  request.remove();
  within(container).getByText('Connecting an AI assistant and searching ai.market is free.').remove();
  const oneTimePayment = within(container).getByText('Listing prices are one-time payments.');
  oneTimePayment.closest('li')!.remove();
  const text = container.textContent!.replace(/\s+/gu, ' ').trim();
  expect(createHash('sha256').update(text).digest('hex')).toBe('6fe1adca36e8e8da413d4e2fe1b6c73a386d58696b25b99a33549374e5567a44');
});
