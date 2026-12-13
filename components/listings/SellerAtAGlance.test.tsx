// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {AxiosError} from 'axios';
import * as api from '@/lib/api';
import fixture from '@/tests/fixtures/s1931-listing-license-display.json';
import {preview, emptySummaries, field} from '@/tests/summaryFixture';
import BuyerAtAGlance from './BuyerAtAGlance';
import SellerAtAGlance from './SellerAtAGlance';
vi.mock('@/lib/api', () => ({
  fetchSummaryPreview: vi.fn(), regenerateSummary: vi.fn(), approveSummary: vi.fn(), withdrawSummary: vi.fn(),
  fetchListingEnrichment: vi.fn(), saveListingEnrichment: vi.fn(), fetchBuyerSummary: vi.fn(),
}));
vi.mock('./ListingSamplePreview', () => ({default: () => <section aria-label="Seller-selected sample"><p>Selected fields: amount, region</p><p>This proof does not establish quality, representativeness, legality, compliance, seller identity, or completeness against an external source.</p></section>}));
beforeEach(() => {
  vi.resetAllMocks(); vi.mocked(api.fetchSummaryPreview).mockResolvedValue(preview);
  vi.mocked(api.fetchListingEnrichment).mockResolvedValue({
    profile: 'aim-listing-enrichment-profile-v2', source_revision: preview.source_revision, summary_id: preview.summary_id,
    state: preview.state, values: {}, schema_info: null, aggregate_statistics: null, drafts: [],
  });
});
afterEach(() => {cleanup(); vi.unstubAllGlobals();});
it.each(['pending', 'invalidated'] as const)('treats %s as neutral pending and renders the exact buyer component', async state => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state});
  render(<SellerAtAGlance listingId="listing" />);
  await screen.findByText('Review the summary and approve it to show it to buyers');
  expect(screen.queryByText(/changed since you approved/)).toBeNull();
  const buyer = screen.getByRole('region', {name: 'At a glance'});
  for (const label of ['from listing metadata', 'provided by the seller', 'generated and checked']) expect(within(buyer).getAllByText(new RegExp(label)).length).toBeGreaterThan(0);
  expect(within(buyer).queryByText(/entered by you/i)).toBeNull();
  expect(screen.getByRole('button', {name: 'Approve At a glance'})).toBeTruthy();
  expect(screen.queryByRole('button', {name: 'Withdraw'})).toBeNull();
  expect(screen.queryByText('No fields are selected for a sample.')).toBeNull();
  const sellerMarkup = buyer.outerHTML;
  cleanup();
  render(<BuyerAtAGlance slug="listing" initialSummary={preview.at_a_glance} />);
  expect(screen.getByRole('region', {name: 'At a glance'}).outerHTML).toBe(sellerMarkup);
});
it('does not claim there are no selected fields when an approved manifest is unavailable', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved'});
  render(<SellerAtAGlance listingId="listing" slug="sales" />);
  await screen.findByRole('button', {name: 'Withdraw'});
  expect(screen.queryByText('No fields are selected for a sample.')).toBeNull();
  expect(screen.getByText("The current selection is not shown here. Field selection belongs to this listing's signed sample.")).toBeTruthy();
});
it('keeps the approved seller preview byte-identical to buyer output including selected fields and proof limitations', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved'});
  render(<SellerAtAGlance listingId="listing" slug="sales" />);
  const sellerMarkup = (await screen.findByTestId('buyer-preview')).innerHTML;
  expect(sellerMarkup).toContain('Selected fields: amount, region');
  expect(sellerMarkup).toContain('This proof does not establish quality, representativeness, legality, compliance, seller identity, or completeness against an external source.');
  cleanup();
  const buyer = render(<BuyerAtAGlance slug="sales" listingId="listing" initialSummary={preview.at_a_glance} />);
  expect(buyer.container.innerHTML).toBe(sellerMarkup);
});
it('approves the exact preview identifiers with a new UUID and no sample permission', async () => {
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await waitFor(() => expect(api.approveSummary).toHaveBeenCalledTimes(1));
  const [id, payload] = vi.mocked(api.approveSummary).mock.calls[0];
  expect(id).toBe('listing');
  expect(payload).toEqual({summary_id: preview.summary_id, source_revision: preview.source_revision, summary_hash: preview.summary_hash, render_hash: preview.render_hash, sample_decision: 'none', request_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)});
  await waitFor(() => expect(api.fetchSummaryPreview).toHaveBeenCalledTimes(2));
});
it('shows approved state and withdraws using the exact approval ID', async () => {
  const approvalId = crypto.randomUUID();
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce({...preview, state: 'approved', approval_id: approvalId}).mockResolvedValue(preview);
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  await screen.findByText(/Summary withdrawn/);
  expect(api.withdrawSummary).toHaveBeenCalledWith('listing', expect.objectContaining({summary_id: preview.summary_id, source_revision: preview.source_revision, summary_hash: preview.summary_hash, render_hash: preview.render_hash, sample_decision: 'none', approval_id: approvalId}), expect.any(AbortSignal));
  expect(screen.queryByRole('button', {name: 'Withdraw'})).toBeNull();
});
it('removes the approved claim as soon as a changed enrichment PUT commits even when both reloads fail', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce({...preview, state: 'approved'}).mockRejectedValueOnce(new Error('summary offline'));
  vi.mocked(api.fetchListingEnrichment).mockResolvedValueOnce({
    profile: 'aim-listing-enrichment-profile-v2', source_revision: preview.source_revision, summary_id: preview.summary_id,
    state: 'approved', values: {}, schema_info: null, aggregate_statistics: null, drafts: [],
  }).mockRejectedValueOnce(new Error('enrichment offline'));
  vi.mocked(api.saveListingEnrichment).mockResolvedValue({profile: 'aim-listing-enrichment-profile-v2', request_id: crypto.randomUUID(), summary_id: preview.summary_id, source_revision: 'd'.repeat(64), changed: true});
  render(<SellerAtAGlance listingId="listing" />);
  expect(await screen.findByText('Approved original summary evidence. Current public licence display is separate.')).toBeTruthy();
  fireEvent.click(screen.getByText('Optional listing details'));
  fireEvent.change(await screen.findByLabelText(/^Dataset origin statement/), {target: {value: 'Changed.'}});
  fireEvent.click(screen.getByRole('button', {name: 'Save optional details'}));
  await screen.findByText('Optional details were saved, but the current values could not be reloaded. Reload the page before making more changes.');
  await waitFor(() => expect(screen.queryByText('Approved original summary evidence. Current public licence display is separate.')).toBeNull());
  expect(api.fetchSummaryPreview).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', {name: 'Reload summary'})).toBeTruthy();
});
it('regenerates in the preview locale and uses the returned generation for approval', async () => {
  const changed = {...preview, render_hash: 'd'.repeat(64)};
  vi.mocked(api.regenerateSummary).mockResolvedValue(changed);
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Regenerate'}));
  await waitFor(() => expect(api.regenerateSummary).toHaveBeenCalledWith('listing', 'en', expect.any(AbortSignal)));
  await waitFor(() => expect(screen.getByRole('button', {name: 'Approve At a glance'}).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', {name: 'Approve At a glance'}));
  await waitFor(() => expect(api.approveSummary).toHaveBeenCalledWith('listing', expect.objectContaining({render_hash: changed.render_hash}), expect.any(AbortSignal)));
});
it('reloads on 409 and requires a fresh explicit approval of the new identifiers', async () => {
  vi.mocked(api.approveSummary).mockRejectedValueOnce(new AxiosError('stale', '409', undefined, undefined, {status: 409} as never));
  const changed = {...preview, summary_id: '22222222-2222-4222-8222-222222222222', source_revision: 'd'.repeat(64), summary_hash: 'e'.repeat(64), render_hash: 'f'.repeat(64)};
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce(preview).mockResolvedValue(changed);
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await screen.findByText('Summary changed, reloaded. Review it before approving.');
  expect(api.approveSummary).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', {name: 'Approve At a glance'}));
  await waitFor(() => expect(api.approveSummary).toHaveBeenCalledTimes(2));
  const first = vi.mocked(api.approveSummary).mock.calls[0][1];
  const second = vi.mocked(api.approveSummary).mock.calls[1][1];
  expect(second).toEqual({summary_id: changed.summary_id, source_revision: changed.source_revision, summary_hash: changed.summary_hash, render_hash: changed.render_hash, request_id: expect.any(String), sample_decision: 'none'});
  expect(first.request_id).not.toBe(second.request_id);
});
it('removes stale approval controls if reload fails', async () => {
  vi.mocked(api.approveSummary).mockRejectedValueOnce(new AxiosError('stale', '409', undefined, undefined, {status: 409} as never));
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce(preview).mockRejectedValue(new Error('offline'));
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', {name: 'Approve At a glance'})).toBeNull();
  expect(screen.getByRole('button', {name: 'Reload summary'})).toBeTruthy();
});
it('disables actions during a request and discards a late response after a listing change', async () => {
  let finish!: (value: api.SummaryPreview) => void;
  vi.mocked(api.regenerateSummary).mockReturnValue(new Promise(resolve => {finish = resolve;}));
  const {rerender} = render(<SellerAtAGlance listingId="one" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Regenerate'}));
  expect(screen.getByRole('button', {name: 'Approve At a glance'}).hasAttribute('disabled')).toBe(true);
  rerender(<SellerAtAGlance listingId="two" />);
  await act(async () => {finish({...preview, state: 'approved'});});
  expect(screen.queryByRole('button', {name: 'Withdraw'})).toBeNull();
});

it('uses a v4 UUID fallback on staging without randomUUID', async () => {
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  vi.stubGlobal('crypto', {getRandomValues});
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await waitFor(() => expect(api.approveSummary).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.approveSummary).mock.calls[0][1].request_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
it('surfaces the caught action error for diagnosis', async () => {
  vi.stubGlobal('crypto', {getRandomValues: () => {throw new Error('Random source unavailable');}});
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Random source unavailable');
  expect(api.approveSummary).not.toHaveBeenCalled();
});

it.each(['approve', 'withdraw'] as const)('reuses the %s request ID after an unconfirmed outcome and identical reload', async action => {
  const call = action === 'approve' ? api.approveSummary : api.withdrawSummary;
  const label = action === 'approve' ? 'Approve At a glance' : 'Withdraw';
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: action === 'approve' ? 'pending' : 'approved'});
  vi.mocked(call).mockRejectedValueOnce(new Error('Network timeout'));
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: label}));
  expect((await screen.findByRole('alert')).textContent).toContain('Network timeout');
  fireEvent.click(screen.getByRole('button', {name: 'Reload summary'}));
  fireEvent.click(await screen.findByRole('button', {name: label}));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect(vi.mocked(call).mock.calls[1][1]).toEqual(vi.mocked(call).mock.calls[0][1]);
});
it('mints a fresh retry ID when the preview hash changed after a network failure', async () => {
  vi.mocked(api.approveSummary).mockRejectedValueOnce(new Error('Network timeout'));
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce(preview).mockResolvedValue({...preview, render_hash: 'd'.repeat(64)});
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', {name: 'Reload summary'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Approve At a glance'}));
  await waitFor(() => expect(api.approveSummary).toHaveBeenCalledTimes(2));
  const [first, second] = vi.mocked(api.approveSummary).mock.calls.map(call => call[1]);
  expect(first.request_id).not.toBe(second.request_id);
  expect(second.render_hash).toBe('d'.repeat(64));
});

it.each(emptySummaries)('omits the field list for an approved empty summary %#', async at_a_glance => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved', at_a_glance});
  render(<SellerAtAGlance listingId="listing" />);
  expect((await screen.findByRole('button', {name: 'Withdraw'})).hasAttribute('disabled')).toBe(false);
  expect(screen.queryByText('Nothing to show buyers yet. Add more listing details or regenerate.')).toBeNull();
  expect(screen.queryByRole('region', {name: 'At a glance'})).toBeNull();
  expect(screen.getByTestId('buyer-preview').querySelector('h3, ul, table')).toBeNull();
  expect(screen.getByRole('button', {name: 'Regenerate'})).toBeTruthy();
});

const emptyPendingSummaries = [...emptySummaries, {profile: preview.at_a_glance.profile, unexpected: field('unsupported')}];
it.each(emptyPendingSummaries)('disables approval for field-empty pending summary %# while allowing regeneration', async at_a_glance => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, at_a_glance});
  vi.mocked(api.regenerateSummary).mockResolvedValue(preview);
  render(<SellerAtAGlance listingId="listing" />);
  const approve = await screen.findByRole('button', {name: 'Approve At a glance'});
  expect(approve.hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('Nothing to show buyers yet. Add more listing details or regenerate.')).toBeTruthy();
  fireEvent.click(approve);
  expect(api.approveSummary).not.toHaveBeenCalled();
  const regenerate = screen.getByRole('button', {name: 'Regenerate'});
  expect(regenerate.hasAttribute('disabled')).toBe(false);
  fireEvent.click(regenerate);
  await waitFor(() => expect(api.regenerateSummary).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('button', {name: 'Approve At a glance'}).hasAttribute('disabled')).toBe(false));
  expect(screen.queryByText('Nothing to show buyers yet. Add more listing details or regenerate.')).toBeNull();
});
it('enables approval for a supported measured-zero field', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, at_a_glance: {profile: preview.at_a_glance.profile, row_count: field(0)}});
  render(<SellerAtAGlance listingId="listing" />);
  expect((await screen.findByRole('button', {name: 'Approve At a glance'})).hasAttribute('disabled')).toBe(false);
  expect(screen.queryByText('Nothing to show buyers yet. Add more listing details or regenerate.')).toBeNull();
});

it('retains the original approved licence in seller preview with the current-display notice', async () => {
  const original = {...preview.at_a_glance, license: field(fixture.at_a_glance.license.value)};
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved', at_a_glance: original});
  render(<SellerAtAGlance listingId={fixture.id} slug={fixture.slug} />);
  const region = await screen.findByRole('region', {name: 'At a glance'});
  expect(region.textContent).toContain('ai.market Standard Data Licence v1.0');
  expect(region.textContent).toContain('Source: provided by the seller');
  expect(region.textContent).not.toContain('v1.1');
  expect(screen.getByText(/The block below retains the original summary and signed sample evidence/)).toBeTruthy();
  expect(screen.getByRole('link', {name: 'View current public licence display'}).getAttribute('href')).toBe(`/listings/${fixture.slug}`);
});

it('retries the same withdrawal and assigns a new request ID when the approval ID changes', async () => {
  const first = {...preview, state: 'approved' as const, approval_id: crypto.randomUUID()};
  const second = {...first, approval_id: crypto.randomUUID()};
  vi.mocked(api.fetchSummaryPreview).mockResolvedValueOnce(first).mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second).mockResolvedValue(preview);
  vi.mocked(api.withdrawSummary).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Reload summary'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Reload summary'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  await screen.findByText(/Summary withdrawn/);
  const payloads = vi.mocked(api.withdrawSummary).mock.calls.map(call => call[1]);
  expect(payloads[0]).toEqual(payloads[1]);
  expect(payloads[2]).toMatchObject({approval_id: second.approval_id});
  expect(payloads[2].request_id).not.toBe(payloads[1].request_id);
});

it('tells a seller with an ID-less preview to reload after the server refusal', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved'});
  vi.mocked(api.withdrawSummary).mockRejectedValueOnce(new AxiosError('reload', undefined, undefined, undefined,
    {status: 409, data: {detail: 'stale_summary_approval_reload_required'}} as never));
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Reload the summary before withdrawing this approval.');
  expect(api.fetchSummaryPreview).toHaveBeenCalledTimes(1);
});

it.each([
  {status: 422, detail: 'invalid_summary'},
  {status: 422, detail: {message: 'Unrelated reload diagnostic'}},
])('keeps unrelated withdrawal failures out of the missing-ID refusal (%j)', async ({status, detail}) => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved'});
  vi.mocked(api.withdrawSummary).mockRejectedValueOnce(new AxiosError('Request failed', undefined, undefined, undefined,
    {status, data: {detail}} as never));
  render(<SellerAtAGlance listingId="listing" />);
  fireEvent.click(await screen.findByRole('button', {name: 'Withdraw'}));
  expect((await screen.findByRole('alert')).textContent).not.toBe('Reload the summary before withdrawing this approval.');
});

it('uses the current Workspace sample set and hides it when the switch is off', async () => {
  vi.mocked(api.fetchSummaryPreview).mockResolvedValue({...preview, state: 'approved',
    at_a_glance: {...preview.at_a_glance, sample_availability: field('Historical sample')}});
  vi.mocked(api.fetchBuyerSummary).mockResolvedValueOnce({at_a_glance: null, license_display: null, sample_files: [{
    index: 0, size: 5, key_basename: 'current.csv', state: 'available', binding: 'size_only', url: '/sample/0',
  }]}).mockResolvedValue({at_a_glance: null, license_display: null, sample_files: []});
  const {rerender} = render(<SellerAtAGlance listingId="listing" slug="listing" workspace />);
  expect(await screen.findByRole('link', {name: 'current.csv'})).toBeTruthy();
  expect(screen.queryByText('Historical sample')).toBeNull();
  rerender(<SellerAtAGlance listingId="listing" slug="listing" workspace revision={1} />);
  await waitFor(() => expect(api.fetchBuyerSummary).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('link', {name: 'current.csv'})).toBeNull();
  rerender(<SellerAtAGlance listingId="listing" slug="listing" workspace showSample={false} revision={2} />);
  expect(api.fetchBuyerSummary).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Historical sample')).toBeNull();
});
