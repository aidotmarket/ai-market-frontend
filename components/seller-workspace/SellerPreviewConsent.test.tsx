// @vitest-environment jsdom
import {useState} from 'react';
import type {SamplePreviewChoice} from '@/api/sellerListingReview';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SellerPreviewConsent, { CONSENT_SCOPE, PREVIEW_CONSENT_WORDING, SampleAmendmentPreviewConsent } from './SellerPreviewConsent';
import { readPreview, reviewRevokePreview, revokePreview } from '@/api/connector-seller-settings';
import { useSellerSwitches } from '@/hooks/useSellerSwitches';
import { useAuthStore } from '@/store/auth';
import { checkCompanySignIn } from '@/lib/company-sign-in';
import type { User } from '@/types';
import { id, preview, hash } from '@/tests/fixtures/seller-authority';
vi.mock('@/hooks/useSellerSwitches', () => ({ useSellerSwitches: vi.fn() }));
vi.mock('@/api/connector-seller-settings', async original => ({ ...await original<typeof import('@/api/connector-seller-settings')>(), readPreview: vi.fn(), reviewRevokePreview: vi.fn(), revokePreview: vi.fn() }));
vi.mock('@/lib/company-sign-in', async original => ({ ...await original<typeof import('@/lib/company-sign-in')>(), checkCompanySignIn: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); useAuthStore.setState({ user: { id: id(99) } as User, token: 'retained-session' }); vi.mocked(useSellerSwitches).mockReturnValue({ seller: true, effects: false, bulk: false }); vi.mocked(readPreview).mockResolvedValue(preview); vi.mocked(reviewRevokePreview).mockImplementation(async body => { const { csrf: _csrf, reauth_token: _token, review_hash: _hash, ...decision } = body; return { action: 'aim.listing.ai_preview_consent.revoke', decision, review_hash: hash }; }); vi.mocked(revokePreview).mockResolvedValue({ decision_id: id(90), version: 4, enabled: false }); });
afterEach(() => {
  expect(screen.queryByRole('dialog', { name: 'Re-authenticate' })).toBeNull();
  expect(screen.queryByPlaceholderText('Enter code')).toBeNull();
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });
it('defaults both independent consent controls off and disabled with adapter absent', async () => {
  render(<SellerPreviewConsent listingId={id(10)} />); await screen.findByText(/Saved consent/);
  for (const checkbox of screen.getAllByRole('checkbox') as HTMLInputElement[]) { expect(checkbox.checked).toBe(false); expect(checkbox.disabled).toBe(true); }
  expect(screen.getByText(PREVIEW_CONSENT_WORDING)).toBeTruthy(); expect(screen.getByText(/AI previews of sample values are not enabled/)).toBeTruthy();
});
it('withholds values honestly even when backend reports saved consent on', async () => {
  vi.mocked(readPreview).mockResolvedValue({ ...preview, enabled: true, sample_available: true }); render(<SellerPreviewConsent listingId={id(10)} />);
  await screen.findByText(/On for the current sample/); expect(screen.getByText(/AI previews of sample values are not enabled/)).toBeTruthy();
  expect((screen.getByLabelText(PREVIEW_CONSENT_WORDING) as HTMLInputElement).checked).toBe(false);
});
it('revokes stale consent against its saved publication/digest even with effects off', async () => {
  render(<SellerPreviewConsent listingId={id(10)} />); await screen.findByText(/Saved consent/); fireEvent.click(screen.getByRole('button', { name: 'Revoke AI preview consent' }));
  expect(revokePreview).not.toHaveBeenCalled(); fireEvent.click(await screen.findByRole('button', { name: 'Confirm revoke AI preview consent' }));
  await waitFor(() => expect(revokePreview).toHaveBeenCalledTimes(1)); expect(vi.mocked(revokePreview).mock.calls[0][0]).toMatchObject({ listing_id: id(10), publication_version_id: preview.consent_publication_version_id, sample_set_hash: preview.consent_sample_set_hash, expected_version: 3, review_hash: hash, csrf: expect.any(String) });
});
it('keeps consent withdrawal reachable without seller reporting', async () => {
  vi.mocked(useSellerSwitches).mockReturnValue(null); render(<SellerPreviewConsent listingId={id(10)} />);
  await screen.findByRole('button', { name: 'Revoke AI preview consent' }); expect(readPreview).toHaveBeenCalled();
});




it.each(['RECENT_LOGIN_REQUIRED', 'SECOND_FACTOR_REQUIRED', 'SECOND_FACTOR_ENROLLMENT_REQUIRED'])('shows refresh only for legacy %s', async detail => {
  vi.mocked(reviewRevokePreview).mockRejectedValueOnce({ response: { status: 403, data: { detail } } });
  render(<SellerPreviewConsent listingId={id(10)} />); await screen.findByText(/Saved consent/);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke AI preview consent' }));
  await screen.findByText('Please refresh the page and try again.');
  expect(screen.queryByRole('dialog')).toBeNull(); expect(checkCompanySignIn).not.toHaveBeenCalled();
});

it('requires a new opt-in and explicit audience even when existing consent is on', () => {
  const grantA = id(41), grantB = id(42);
  const onChange = vi.fn();
  function Choice() {
    const status = {...preview, enabled: true, grant_ids: [grantA], profiles: ['claude' as const],
      eligible_grant_ids: [grantB, grantA]};
    const [choice, setChoice] = useState<SamplePreviewChoice>({
      enabled: false, consent_revision: status.version, grant_ids: [], profile: null,
    });
    return <SampleAmendmentPreviewConsent status={status} choice={choice} onChange={value => {
      onChange(value); setChoice(value);
    }} />;
  }
  render(<Choice />);
  const optIn = screen.getByRole<HTMLInputElement>('checkbox', {name: PREVIEW_CONSENT_WORDING});
  expect(optIn.checked).toBe(false);
  fireEvent.click(optIn);
  expect(screen.getByText('Profile: Claude')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name: grantA}).checked).toBe(false);
  fireEvent.click(screen.getByRole('checkbox', {name: grantB}));
  expect(onChange).toHaveBeenLastCalledWith({
    enabled: true, consent_revision: preview.version, grant_ids: [grantB], profile: 'claude',
  });
  fireEvent.click(optIn);
  expect(onChange).toHaveBeenLastCalledWith({
    enabled: false, consent_revision: preview.version, grant_ids: [], profile: null,
  });
});

it('keeps publication and sample references inside closed Technical details', async () => {
  render(<SellerPreviewConsent listingId={id(10)} />); await screen.findByText(/Saved consent/);
  expect(screen.getByText(CONSENT_SCOPE)).toBeTruthy();
  const details = screen.getByText('Technical details').closest('details')!;
  expect(details.open).toBe(false);
  for (const value of [preview.publication_version_id, preview.consent_sample_set_hash]) expect(details.textContent).toContain(value);
  const visible = document.body.cloneNode(true) as HTMLElement;
  visible.querySelectorAll('details').forEach(node => node.remove());
  expect(visible.textContent).not.toMatch(/digest|hash/i);
  expect(visible.textContent).not.toContain(preview.consent_sample_set_hash);
});
