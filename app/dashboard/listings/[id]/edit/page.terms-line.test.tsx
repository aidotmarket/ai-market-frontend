// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditListingPage from './page';
import { ACCEPTED_TERMS_COVER_CHANGE_COPY } from '@/components/legal/AcceptedTermsCoverChange';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

const listingsApi = vi.hoisted(() => ({
  getListing: vi.fn(), updateListing: vi.fn(), unpublishListing: vi.fn(), publishListing: vi.fn(), getListingAccessWindow: vi.fn(),
}));
const legalApi = vi.hoisted(() => ({ getTermsAcceptanceStatus: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/api/listings', () => listingsApi);
vi.mock('@/api/legal', () => legalApi);
vi.mock('@/api/sellerWorkspace', () => ({ getSellerWorkspaceCapabilities: vi.fn(async () => ({})), getAuthorityCapabilities: vi.fn(async () => ({})), authorityAvailable: () => false }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'listing-1' }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/Toast', async importOriginal => ({ ...await importOriginal<typeof import('@/components/Toast')>(), useToast: () => ({ toast }) }));
vi.mock('@/components/gateways/ListingGatewaySource', () => ({ default: () => null }));
vi.mock('@/components/listing/ListingDocumentsEditor', () => ({ default: () => null }));
vi.mock('@/components/listings/SellerShareControls', () => ({ default: () => null }));
vi.mock('@/components/listings/SellerAtAGlance', () => ({ default: () => null }));
vi.mock('@/components/gateways/PurchaserReview', () => ({ default: () => null }));

const LINE = 'The Terms you accepted also cover this change.';
const listing = (status: string) => ({
  title: 'Example listing', description: 'Useful dataset', category: 'Technology', tags: ['finance'],
  pricing: { price: 300, pricing_type: 'one_time' }, data_format: 'csv', row_count: 100,
  compliance_frameworks: [], compliance_notes: '', status,
});
const individualSeller = { id: 'seller-1', email: 's@example.test' } as User;
const orgSeller = { ...individualSeller, org_id: 'org-1' } as User;
const statusFor = (accepted: Record<'individual' | 'organization', boolean | Error>) =>
  async ({ scope }: { scope: 'individual' | 'organization' }) => {
    const value = accepted[scope];
    if (value instanceof Error) throw value;
    return { accepted: value };
  };

async function saveWorks() {
  fireEvent.click(screen.getByRole('button', { name: /^(Save Draft|Save changes)$/ }));
  await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
  expect(listingsApi.updateListing).toHaveBeenCalledOnce();
}

describe('EditListingPage accepted-Terms line', () => {
  beforeEach(() => {
    listingsApi.updateListing.mockResolvedValue({});
    listingsApi.publishListing.mockResolvedValue({});
    listingsApi.getListingAccessWindow.mockResolvedValue({});
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    legalApi.getTermsAcceptanceStatus.mockReset();
    listingsApi.getListing.mockReset();
    useAuthStore.setState({ user: null });
  });

  const individualCall = [{ scope: 'individual', party_id: 'seller-1' }, 'seller_publication'];
  const organizationCall = [{ scope: 'organization', party_id: 'seller-1', org_id: 'org-1' }, 'seller_publication'];
  // A server without `purpose` answers per scope: the organization is asked only when the individual check did not confirm.
  it.each([
    ['an individual acceptance', individualSeller, { individual: true, organization: false }, [individualCall]],
    ['an organization acceptance', orgSeller, { individual: false, organization: true }, [individualCall, organizationCall]],
    ['an individual acceptance while the organization check fails', orgSeller, { individual: true, organization: new Error('down') }, [individualCall]],
    ['an organization acceptance while the individual check fails', orgSeller, { individual: new Error('down'), organization: true }, [individualCall, organizationCall]],
  ] as const)('shows the line next to Save on a published listing with %s, and saving works', async (_name, user, accepted, calls) => {
    useAuthStore.setState({ user });
    legalApi.getTermsAcceptanceStatus.mockImplementation(statusFor(accepted));
    listingsApi.getListing.mockResolvedValue(listing('published'));
    render(<EditListingPage />);
    const line = await screen.findByText((_, element) => element?.tagName === 'P' && element.textContent === LINE);
    const link = screen.getByRole('link', { name: 'Terms' });
    expect(line.contains(link)).toBe(true);
    expect(link.getAttribute('href')).toBe('/legal/terms');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(line.querySelector('input,button')).toBeNull();
    // The line sits in the same action group as the Save button.
    expect(line.parentElement?.contains(screen.getByRole('button', { name: 'Save Draft' }))).toBe(true);
    expect(legalApi.getTermsAcceptanceStatus.mock.calls).toEqual(calls);
    await saveWorks();
  });

  // The six account states of backend PR #1687 as the seller_publication purpose answers them.
  const companySeller = { ...individualSeller, company_name: 'Seller Ltd' } as User;
  const memberSeller = { ...individualSeller, org_id: 'org-1' } as User;
  it.each([
    ['1: accepted as an individual, company name added later (old answer: no)', companySeller, true],
    ['2: accepted for the organization before joining it (old answer: no)', memberSeller, true],
    ['3: org member without company name, colleague accepted for the org (old answer: no)', memberSeller, true],
    ['4: accepted for the org, company name removed (old answer: no)', individualSeller, true],
    ['5: company name, colleague accepted for the org, never signed (old answer: yes)', companySeller, true],
    ['6: membership suspended, colleague accepted for the org (old answer: yes)', memberSeller, false],
  ] as const)('case %s: one seller_publication call decides the line', async (_name, user, serverAccepts) => {
    useAuthStore.setState({ user });
    legalApi.getTermsAcceptanceStatus.mockImplementation(async (_context: unknown, purpose: string) => ({ accepted: serverAccepts, purpose, terms_required: true }));
    listingsApi.getListing.mockResolvedValue(listing('published'));
    render(<EditListingPage />);
    await screen.findByRole('button', { name: 'Unpublish' });
    await waitFor(() => expect(legalApi.getTermsAcceptanceStatus).toHaveBeenCalledOnce());
    expect(legalApi.getTermsAcceptanceStatus.mock.calls[0][1]).toBe('seller_publication');
    const findLine = (_: string, element: Element | null) => element?.tagName === 'P' && element.textContent === LINE;
    if (serverAccepts) await screen.findByText(findLine);
    await saveWorks();
    expect(legalApi.getTermsAcceptanceStatus).toHaveBeenCalledOnce();
    expect(screen.queryByText(findLine) !== null).toBe(serverAccepts);
  });

  it('shows the line next to Publish on an unlisted listing that was published before', async () => {
    useAuthStore.setState({ user: individualSeller });
    legalApi.getTermsAcceptanceStatus.mockResolvedValue({ accepted: true });
    listingsApi.getListing.mockResolvedValue(listing('unlisted'));
    render(<EditListingPage />);
    await screen.findByRole('link', { name: 'Terms' });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledWith('listing-1'));
  });

  it.each([
    ['no acceptance in either scope', orgSeller, { individual: false, organization: false }],
    ['a failed check', orgSeller, { individual: new Error('down'), organization: new Error('down') }],
    ['a failed check for an individual seller', individualSeller, { individual: new Error('down'), organization: false }],
  ] as const)('shows nothing with %s, and saving works', async (_name, user, accepted) => {
    useAuthStore.setState({ user });
    legalApi.getTermsAcceptanceStatus.mockImplementation(statusFor(accepted));
    listingsApi.getListing.mockResolvedValue(listing('published'));
    render(<EditListingPage />);
    await screen.findByRole('button', { name: 'Unpublish' });
    await waitFor(() => expect(legalApi.getTermsAcceptanceStatus).toHaveBeenCalled());
    await saveWorks();
    expect(screen.queryByText(/also cover this change/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Terms' })).toBeNull();
  });

  it('shows nothing and does not check before a first publication, and saving works', async () => {
    useAuthStore.setState({ user: individualSeller });
    legalApi.getTermsAcceptanceStatus.mockResolvedValue({ accepted: true });
    listingsApi.getListing.mockResolvedValue(listing('draft'));
    render(<EditListingPage />);
    await screen.findByRole('button', { name: 'Save Draft' });
    await saveWorks();
    expect(screen.queryByText(/also cover this change/)).toBeNull();
    expect(legalApi.getTermsAcceptanceStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['es', ACCEPTED_TERMS_COVER_CHANGE_COPY.es],
    ['zh-Hans', ACCEPTED_TERMS_COVER_CHANGE_COPY['zh-Hans']],
  ] as const)('shows the line in %s', async (locale, copy) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
    useAuthStore.setState({ user: individualSeller });
    legalApi.getTermsAcceptanceStatus.mockResolvedValue({ accepted: true });
    listingsApi.getListing.mockResolvedValue(listing('published'));
    render(<EditListingPage />);
    const link = await screen.findByRole('link', { name: copy.terms });
    expect(link.parentElement?.textContent).toBe(copy.before + copy.terms + copy.after);
    vi.restoreAllMocks();
  });
});
