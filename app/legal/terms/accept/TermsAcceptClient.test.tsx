// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TermsAcceptClient from './TermsAcceptClient';
import { sellerTermsAcceptHref } from '@/lib/seller-terms-refusal';

const capabilities = vi.hoisted(() => ({ getCapabilities: vi.fn() }));
const legal = vi.hoisted(() => ({ getCurrentTerms: vi.fn(), acceptTerms: vi.fn() }));
const navigation = vi.hoisted(() => ({ push: vi.fn(), search: 'context=seller&redirect=%2Fdashboard%2Flistings' }));

vi.mock('@/api/capabilities', () => capabilities);
vi.mock('@/api/legal', () => legal);
vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
vi.mock('@/store/auth', () => {
  const user = {
    id: 'user-1', first_name: 'Ada', last_name: 'Seller', company_name: null,
  };
  const state = { user, isAuthenticated: true, isLoading: false, hydrated: true };
  return { useAuthStore: (select?: (value: typeof state) => unknown) => select ? select(state) : state };
});

beforeEach(() => {
  navigation.search = 'context=seller&redirect=%2Fdashboard%2Flistings';
  legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.1', terms_hash_sha256: 'hash-1.1' });
  legal.acceptTerms.mockResolvedValue({ terms_version: '1.1' });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function submit() {
  await screen.findByLabelText(/Country/);
  for (const id of ['ack-box-1', 'ack-box-2', 'ack-box-3']) fireEvent.click(document.getElementById(id)!);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Director' } });
  fireEvent.change(screen.getByLabelText(/Business legal name/), { target: { value: 'Seller Ltd' } });
  fireEvent.change(screen.getByLabelText(/Country/), { target: { value: 'US' } });
  fireEvent.click(screen.getByLabelText('I am authorized to bind this business'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept and sign' }));
}

it('submits buyer context on a direct seller URL for a non-seller', async () => {
  capabilities.getCapabilities.mockResolvedValue({ seller: { effective_status: 'not_requested' } });
  render(<TermsAcceptClient />);
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'buyer' })));
});

it.each(['provisioning', 'active'])('submits seller context for a %s seller-capable user', async (status) => {
  capabilities.getCapabilities.mockResolvedValue({ seller: { effective_status: status } });
  render(<TermsAcceptClient />);
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'seller' })));
});

it('waits for seller capabilities before showing the form', async () => {
  let resolveCapabilities!: (value: { seller: { effective_status: string } }) => void;
  capabilities.getCapabilities.mockReturnValue(new Promise((resolve) => { resolveCapabilities = resolve; }));
  render(<TermsAcceptClient />);
  expect(screen.getByRole('status').textContent).toContain('Loading seller capability');
  expect(screen.queryByRole('button', { name: 'Accept and sign' })).toBeNull();
  resolveCapabilities({ seller: { effective_status: 'active' } });
  expect(await screen.findByRole('button', { name: 'Accept and sign' })).toBeTruthy();
});

it('shows a retry error without the form when seller capability lookup fails', async () => {
  capabilities.getCapabilities.mockRejectedValue(new Error('Temporary failure'));
  render(<TermsAcceptClient />);
  expect((await screen.findByRole('alert')).textContent).toContain("We couldn't confirm your seller account. Try again.");
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Accept and sign' })).toBeNull();
  expect(legal.acceptTerms).not.toHaveBeenCalled();
});

it('retries a failed seller lookup and submits seller context after success', async () => {
  capabilities.getCapabilities
    .mockRejectedValueOnce(new Error('Temporary failure'))
    .mockResolvedValueOnce({ seller: { effective_status: 'active' } });
  render(<TermsAcceptClient />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(capabilities.getCapabilities).toHaveBeenCalledTimes(2));
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'seller' })));
});

it('submits buyer context without a seller capability lookup on a direct visit', async () => {
  navigation.search = '';
  render(<TermsAcceptClient />);
  await submit();
  expect(capabilities.getCapabilities).not.toHaveBeenCalled();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'buyer' })));
});

it.each([
  ['1.2', 'buyer'], ['1.2', 'seller'], ['1.3', 'buyer'], ['1.3', 'seller'],
] as const)('accepts served %s and preserves the %s redirect/context flow', async (version, context) => {
  navigation.search = `context=${context}&redirect=%2Fdashboard%2Flistings`;
  capabilities.getCapabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  legal.getCurrentTerms.mockResolvedValue({
    terms_version: version, terms_hash_sha256: `hash-${version}`,
    checkbox_snapshot: { ack_box2: '☐ Box 2 — Wording served by the backend.' },
  });
  legal.acceptTerms.mockResolvedValue({ terms_version: version });
  render(<TermsAcceptClient />);
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ terms_version: version, context, jurisdiction: 'US', authority_ack: true })));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard/listings'));
});

it('preserves buyer context and returns to the listing after acceptance', async () => {
  navigation.search = 'context=buyer&redirect=%2Flistings%2Flisting';
  render(<TermsAcceptClient />);
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'buyer' })));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/listings/listing'));
});

it.each([
  '/dashboard/listings/listing-1/edit',
  '/dashboard/seller-workspace?view=publish',
  '/dashboard/gateways/gateway-1',
])('returns a seller refused at publication to %s after acceptance', async (screenPath) => {
  navigation.search = new URL(sellerTermsAcceptHref(screenPath), 'https://ai.market').search.slice(1);
  capabilities.getCapabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  render(<TermsAcceptClient />);
  await submit();
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'seller' })));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(screenPath));
});
