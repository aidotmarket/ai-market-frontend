// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { file } from '@/app/dashboard/gateways/fixtures';
import type { GatewayChecklistItem, GatewayOnboarding } from '@/types/sellerGateway';
import OnboardingChecklist from './OnboardingChecklist';

const api = vi.hoisted(() => ({ read: vi.fn(), retry: vi.fn(), acknowledge: vi.fn(), error: vi.fn(), locators: vi.fn() }));
vi.mock('@/api/sellerGateways', () => ({
  getGatewayOnboarding: api.read, startDoorCheck: api.retry, acknowledgeGatewayLocalReport: api.acknowledge,
  gatewayChecklistRequestError: api.error,
}));
vi.mock('@/components/allai/AllAIContext', () => ({ useGatewayAllAILocators: api.locators }));

const gateway = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
const listing = '916794c2-f4b4-4bd0-94c9-e6b84dea1ded';
const at = '2026-12-03T08:12:34Z';
const fileId = 'a'.repeat(32);
const item = (id: string, attributes: Partial<GatewayChecklistItem> = {}): GatewayChecklistItem => ({
  id, category: 'gateway', state: 'ready', owner: 'seller', code: null, evidence_at: at, source: 'backend',
  next_action: null, next_check_at: null, file_id: null, ...attributes,
});
const passing: GatewayOnboarding = {
  schema_version: 1, as_of: at, gateway_id: gateway, missing_steps: [],
  attempt: null, gateway_blockers: [], file_blockers: [], usable: true, ready_to_list: true,
  journey_acknowledged: true, onboarding_started_at: at, first_ready_at: at, retry_after_seconds: 30,
  evidence: { mode: 'enforce', protocol: 1, door_epoch: 2, checked_at: at, classification: 'pass',
    stage: 'complete', last_full_pass_at: at, last_pass_at: at, expires_at: '2026-12-03T08:22:34Z', next_attempt_at: null },
  items: [item('revocation'), item('door'), item('download', { source: 'outside_worker' })],
};
const downloadFailed = item('download', {
  source: 'outside_worker', state: 'failed', next_action: 'repair_door', owner: 'it', code: 'door_failure',
});
const failed: GatewayOnboarding = {
  ...passing, ready_to_list: false, usable: false, retry_after_seconds: 5,
  items: [item('revocation'), item('door'), downloadFailed],
  evidence: { ...passing.evidence, classification: 'door_failure', expires_at: null },
};
const view = (options = {}) => <OnboardingChecklist gatewayId={gateway} files={[{ ...file, file_id: fileId }]} {...options} />;
const read = (data: GatewayOnboarding, retryAfter: number | null = null) => ({ data, retryAfter });

beforeEach(() => {
  vi.resetAllMocks();
  api.read.mockResolvedValue(read(passing));
  api.error.mockReturnValue({ retryAfter: null, code: null, resetAt: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('gateway setup checklist', () => {
  it('resumes saved setup with seller, file and attempt locators and dated evidence', async () => {
    const attempt = 'd40e674d-5815-4ba7-903c-0553cf7b2c69';
    api.read.mockResolvedValue(read({
      ...passing, attempt: { attempt_id: attempt } as GatewayOnboarding['attempt'],
      items: [...passing.items, item(`file:${fileId}`, { file_id: fileId, category: 'file' })],
    }));
    render(view({ listingId: listing }));
    expect(await screen.findByText(/Gateway and selected files are ready/)).toBeTruthy();
    expect(api.read).toHaveBeenCalledWith(expect.any(AbortSignal), { gateway_id: gateway, listing_id: listing });
    expect(api.locators).toHaveBeenLastCalledWith(gateway, attempt, listing);
    expect(screen.getByText('Test download').parentElement?.textContent).toContain('External check');
    const copy = screen.getByRole('region').textContent;
    expect(copy).toContain('Setup started');
    expect(copy).not.toMatch(/08:12:34|:[0-5]\d:[0-5]\d|door_failure|download_mismatch|SHA-256|application\/|Seq |\bbytes\b|\brevoked\b|door URL|egress/i);
    [gateway, listing, attempt, fileId].forEach(value => expect(copy).not.toContain(value));
  });

  it.each([
    ['observe', 'Unverified', /Observation mode/],
    [undefined, 'Not running', /public address can be reached/],
  ] as const)('labels address-only evidence with mode %s', async (mode, status, explanation) => {
    api.read.mockResolvedValue(read({ ...passing, evidence: { ...passing.evidence, mode, protocol: null, expires_at: null } }));
    render(view());
    expect(await screen.findByText(explanation)).toBeTruthy();
    const card = (await screen.findByRole('heading', { name: 'Test download' })).closest('li')!;
    expect(within(card).getByText(new RegExp(`^${status}`))).toBeTruthy();
    expect(within(card).queryByText(/^Ready/)).toBeNull();
  });

  it('shows account actions and targeted file recovery with plain copy', async () => {
    api.read.mockResolvedValue(read({ ...failed, missing_steps: ['totp_enabled'], items: [
      item('account', { state: 'needs_you', category: 'account', code: 'totp_enabled', next_action: 'finish_account' }),
      item('isolation', { state: 'checking', owner: 'aim', code: 'egress_unknown', next_action: 'wait_for_aim' }),
      item('identity', { state: 'needs_you', code: 'identity_ack_missing', next_action: 'ack_identity' }),
      item(`file:${fileId}`, { category: 'file', file_id: fileId, code: 'file_missing', state: 'needs_you', next_action: 'restore_or_remove_file' }),
      item('file_selection', { category: 'file', code: 'data_format_mismatch', state: 'needs_you', next_action: 'open_editor' }),
    ] }));
    render(view({ listingId: listing }));
    expect(await screen.findByRole('link', { name: 'Turn on two-step sign-in' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Contact support' }).getAttribute('href')).toBe('/support');
    expect(screen.getByText(/longer than 15 minutes/)).toBeTruthy();
    expect(screen.getByText(/Restore the file or remove it/)).toBeTruthy();
    expect(screen.getByText(/format doesn't match/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Read identity notice' }).getAttribute('href')).toBe(`/dashboard/gateways/${gateway}#gateway-identity`);
    expect(screen.getByRole('region', { name: 'Gateway setup checklist' }).textContent).not.toMatch(/totp_enabled|egress_unknown|identity_ack_missing|file_missing/);
  });

  it('expires test evidence at the projected deadline even while the next read is pending', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
    api.read.mockResolvedValueOnce(read({ ...passing, evidence: { ...passing.evidence, expires_at: '2026-12-03T08:12:36Z' } }));
    api.read.mockImplementation(() => new Promise(() => {}));
    await act(async () => { render(view()); });
    expect(screen.getByText(/Gateway ready/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText(/last test download expired/)).toBeTruthy();
    expect(screen.queryByText(/Gateway ready/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(58_000); });
    expect(screen.getByRole('alert').textContent).toMatch(/could not verify your current setup/);
  });

  it('drops cached readiness on read failure and respects Retry-After on refresh and focus', async () => {
    vi.useFakeTimers();
    api.error.mockReturnValue({ retryAfter: 10, code: null, resetAt: null });
    api.read.mockResolvedValueOnce(read(passing, 35)).mockRejectedValueOnce(new Error('private server detail'));
    await act(async () => { render(view()); });
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(30_000); });
    expect(api.read).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('alert').textContent).not.toContain('private server detail');
    expect(screen.queryByText(/Gateway ready/)).toBeNull();
    expect(screen.queryByText(/Seller account/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh checklist' }));
    expect(api.read).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText(/Gateway ready/)).toBeTruthy();
  });

  it('discards an old snapshot as soon as a gateway setting changes', async () => {
    vi.useFakeTimers();
    api.read.mockResolvedValueOnce(read(passing, 30)).mockResolvedValue(read(failed));
    const mounted = render(view());
    await act(async () => {});
    expect(screen.getByText(/Gateway ready/)).toBeTruthy();
    mounted.rerender(view({ refreshVersion: 1 }));
    expect(screen.getByText('Checking your setup…')).toBeTruthy();
    expect(screen.queryByText(/Gateway ready/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/Review the steps below/)).toBeTruthy();
  });

  it('requests a single manual retry only after a seller click', async () => {
    api.read.mockResolvedValue(read(failed));
    let resolve!: (value: object) => void;
    api.retry.mockImplementation(() => new Promise(done => { resolve = done; }));
    render(view({ canRetry: true }));
    const retry = await screen.findByRole('button', { name: 'Retry test download' });
    expect(api.retry).not.toHaveBeenCalled();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(api.retry).toHaveBeenCalledExactlyOnceWith(gateway, expect.any(AbortSignal));
    await act(async () => { resolve({ data: { next_attempt_at: at } }); });
    expect(screen.getByRole('status').textContent).toMatch(/Check requested for/);
    expect((screen.getByRole('button', { name: 'Retry test download' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(['permission', 'revoked', 'missing', 'delayed'] as const)('suppresses unauthorized retry (%s)', async (reason) => {
    const items = failed.items.map(row => {
      if (reason === 'revoked' && row.id === 'revocation') return { ...row, state: 'needs_you' as const };
      if (reason === 'missing' && row.id === 'door') return { ...row, code: 'door_url_missing' };
      if (reason === 'delayed' && row.id === 'download') return { ...row, code: 'aim_delay', state: 'checking' as const, next_action: 'wait_for_aim' };
      return row;
    });
    api.read.mockResolvedValue(read({ ...failed, items }));
    render(view({ canRetry: reason !== 'permission' }));
    await screen.findByText('Test download');
    expect(screen.queryByRole('button', { name: 'Retry test download' })).toBeNull();
    expect(api.retry).not.toHaveBeenCalled();
  });

  it('shows the server retry window and keeps retry disabled', async () => {
    api.read.mockResolvedValue(read(failed));
    api.retry.mockRejectedValue(new Error('private'));
    api.error.mockReturnValue({ retryAfter: 300, code: 'door_check_rate_limited', resetAt: at });
    render(view({ canRetry: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry test download' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Please wait until');
    expect((screen.getByRole('button', { name: 'Retry test download' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(['none', 'seller_report'] as const)('records a local report acknowledgement only on confirmation (%s)', async (source) => {
    const projection = { ...failed, journey_acknowledged: false, items: [...failed.items, item('install', {
      state: 'needs_you', source, next_action: 'run_preflight', evidence_at: source === 'seller_report' ? at : null,
    })] };
    api.read.mockResolvedValueOnce(read(projection)).mockResolvedValue(read({ ...projection, journey_acknowledged: true }));
    api.acknowledge.mockResolvedValue(undefined);
    render(view({ canRetry: true }));
    const summary = await screen.findByText('Confirm local setup review');
    const download = screen.getByRole('heading', { name: 'Test download' }).closest('li')!;
    const outsideCheck = download.textContent;
    expect(api.acknowledge).not.toHaveBeenCalled();
    expect(api.retry).not.toHaveBeenCalled();
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm setup review' }));
    expect(await screen.findByText('Review confirmed.')).toBeTruthy();
    expect(api.acknowledge).toHaveBeenCalledExactlyOnceWith(gateway, expect.any(AbortSignal));
    expect(api.retry).not.toHaveBeenCalled();
    expect(download.textContent).toBe(outsideCheck);
  });

  it('hides the checklist on rollback and removes private locators', async () => {
    api.read.mockRejectedValueOnce(new Error('disabled'));
    api.error.mockReturnValue({ retryAfter: null, code: 'gateway_onboarding_unavailable', resetAt: null });
    const onExposureLost = vi.fn();
    await act(async () => { render(view({ onExposureLost })); });
    expect(screen.queryByRole('region')).toBeNull();
    expect(onExposureLost).toHaveBeenCalledOnce();
    expect(api.locators).toHaveBeenLastCalledWith(undefined, undefined, undefined);
  });
});
