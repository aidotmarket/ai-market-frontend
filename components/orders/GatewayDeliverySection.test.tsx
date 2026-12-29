// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayDelivery, GatewayPermission } from '@/types/gatewayDelivery';
import { BLOCKED_MESSAGES, VERIFY_FILE_HINT, VERIFY_MATCH, VERIFY_MISMATCH } from './GatewayDeliverySection';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));
const { default: Section } = await import('./GatewayDeliverySection');

const file = {
  file_id: 'ab12', display_name: 'file-ab12.csv', size_bytes: 16, sha256: 'a'.repeat(64),
  state: 'not_started' as const, transmitted_bytes: 0,
  permission: null,
  reissue: { allowed: true, remaining_24h: 5, blocked_code: null },
};
const delivery: GatewayDelivery = {
  door_url: 'https://door.example',
  hold: { state: 'held_until', until: '2026-09-25T12:00:00Z', disputable: true },
  problem: null,
  files: [file],
};
const success = (value: GatewayDelivery = delivery, retry = '60') => ({ data: value, headers: { 'retry-after': retry } });
const failure = (code: string, status = 404, retryAfter?: string) => ({ response: { status, headers: retryAfter ? { 'retry-after': retryAfter } : {}, data: { error: { code, message: code, details: {} } } } });

beforeEach(() => { vi.clearAllMocks(); api.get.mockResolvedValue(success()); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('buyer gateway delivery', () => {
  it.each([['gateway_disabled', 404], ['not_a_gateway_order', 404], ['order_not_found', 404], ['unauthorized', 401], ['forbidden', 403]] as const)('hides and stops polling on %s', async (code, status) => {
    vi.useFakeTimers();
    api.get.mockResolvedValueOnce(success({ ...delivery, files: [{ ...file, state: 'in_progress' }] }, '5')).mockRejectedValueOnce(failure(code, status));
    const { container } = render(<Section orderId="order-1" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('region', { name: 'Gateway delivery' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(container.innerHTML).toBe('');
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['502 fallback', 502, undefined, 5000], ['409 fallback', 409, undefined, 5000],
    ['429 fallback', 429, undefined, 5000], ['network fallback', undefined, undefined, 5000],
    ['error Retry-After', 502, '9', 9000],
  ] as const)('keeps the last section and retries after %s', async (_, status, retryAfter, delay) => {
    vi.useFakeTimers();
    const progress = { ...delivery, files: [{ ...file, state: 'in_progress' as const }] };
    api.get.mockResolvedValueOnce(success(progress, '5')).mockRejectedValueOnce(status ? failure('gateway_unavailable', status, retryAfter) : new Error('network')).mockResolvedValue(success(progress, '5'));
    render(<Section orderId="order-1" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('region', { name: 'Gateway delivery' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('region', { name: 'Gateway delivery' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(delay - 1); });
    expect(api.get).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it.each(Object.entries(BLOCKED_MESSAGES))('shows %s blocker message', async (code, message) => {
    api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, reissue: { allowed: false, remaining_24h: 0, blocked_code: code as keyof typeof BLOCKED_MESSAGES } }] }));
    render(<Section orderId="order-1" />);
    expect(await screen.findByText(message)).not.toBeNull();
    if (code === 'coverage_exhausted') {
      expect(screen.queryByText('Restart download')).toBeNull();
      expect(screen.getAllByText('Report a problem').length).toBeGreaterThan(0);
    }
  });

  it('shows delivered state without a download action or a path or buyer id', async () => {
    api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, state: 'delivered', transmitted_bytes: 16, reissue: { allowed: false, remaining_24h: 5, blocked_code: 'complete' } }] }));
    const { container } = render(<Section orderId="order-1" />);
    expect(await screen.findByText('All files delivered.')).not.toBeNull();
    expect(screen.queryByText('Download file')).toBeNull();
    expect(container.textContent).not.toContain('/private/source');
    expect(container.textContent).not.toContain('buyer-123');
  });

  it('sends restart explicitly and offers resume when restart is refused', async () => {
    const resumed = { token: 't', browser_url: 'https://door.example/v1/files/ab12?t=t', download_url: 'https://door.example/v1/files/ab12', jti: 'j', start_deadline: '', transfer_deadline: '', resume_offset: 8 };
    let current = null as typeof resumed | null;
    api.get.mockImplementation(() => Promise.resolve(success({ ...delivery, files: [{ ...file, permission: current }] })));
    api.post.mockRejectedValueOnce(failure('restart_unavailable')).mockImplementationOnce(() => { current = resumed; return Promise.resolve({ data: resumed }); });
    render(<Section orderId="order-1" />);
    fireEvent.click(await screen.findByText('Restart download'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/orders/order-1/gateway-delivery/files/ab12/permissions', { mode: 'restart' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Restart download')).toBeNull();
    expect(screen.getByText(/Choose Resume download for a new download link/)).toBeTruthy();
    expect(screen.getAllByText('Report a problem').length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByText('Resume download'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/orders/order-1/gateway-delivery/files/ab12/permissions', { mode: 'resume' }));
    expect(await screen.findByText('Download file')).toBeTruthy();
    expect(screen.getByText('Copy resume command')).toBeTruthy();
  });

  it('hides Resume when a later GET blocks re-issue', async () => {
    let resolveBlocked!: (value: ReturnType<typeof success>) => void;
    api.get.mockResolvedValueOnce(success()).mockImplementationOnce(() => new Promise(resolve => { resolveBlocked = resolve; }));
    api.post.mockRejectedValueOnce(failure('restart_unavailable', 409));
    render(<Section orderId="order-1" />);
    fireEvent.click(await screen.findByText('Restart download'));
    expect(await screen.findByText('Resume download')).toBeTruthy();
    await act(async () => resolveBlocked(success({ ...delivery, files: [{ ...file, reissue: { allowed: false, remaining_24h: 0, blocked_code: 'rate_limited' } }] })));
    expect(screen.getByText(BLOCKED_MESSAGES.rate_limited)).toBeTruthy();
    expect(screen.queryByText('Resume download')).toBeNull();
  });

  it.each(['newer first', 'older first'] as const)('keeps one polling chain when refresh overlaps a pending GET: %s', async (order) => {
    vi.useFakeTimers();
    const pending = () => {
      let resolve!: (value: ReturnType<typeof success>) => void;
      const promise = new Promise<ReturnType<typeof success>>(done => { resolve = done; });
      return { promise, resolve };
    };
    const older = pending();
    const newer = pending();
    const permission = (token: string) => ({ token, browser_url: `https://door.example/?t=${token}`, download_url: 'https://door.example/file', jti: token, start_deadline: '', transfer_deadline: '', resume_offset: 0 });
    const snapshot = (token: string) => success({ ...delivery, files: [{ ...file, state: 'in_progress', permission: permission(token) }] }, '7');
    api.get.mockResolvedValueOnce(success({ ...delivery, files: [{ ...file, state: 'in_progress' }] }, '5'))
      .mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise)
      .mockResolvedValue(snapshot('new'));
    api.post.mockResolvedValue({ data: permission('new') });
    const view = render(<Section orderId="order-1" />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.get).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(screen.getByText('Restart download')); await Promise.resolve(); });
    expect(api.get).toHaveBeenCalledTimes(3);
    const settle = async (request: typeof older, token: string) => { await act(async () => request.resolve(snapshot(token))); };
    if (order === 'newer first') {
      await settle(newer, 'new');
      await settle(older, 'old');
    } else {
      await settle(older, 'old');
      await settle(newer, 'new');
    }
    expect(screen.getByRole('link', { name: 'Download file' }).getAttribute('href')).toBe(permission('new').browser_url);
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(api.get).toHaveBeenCalledTimes(4);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it('removes C0 and DEL characters before quoting the copied command', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, display_name: "bad\r\n\x00\x7f'name.csv", permission: { token: 'safe', browser_url: 'https://door.example/?t=safe', download_url: 'https://door.example/\n\x7ffile', jti: 'j', start_deadline: '', transfer_deadline: '', resume_offset: 0 } }] }));
    render(<Section orderId="order-1" />);
    fireEvent.click(await screen.findByText('Copy resume command'));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toBe("curl -C - -H 'Authorization: Bearer safe' -o 'bad'\\''name.csv' 'https://door.example/file'");
  });

  it('handles an unavailable clipboard and a worker construction failure', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
    api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, permission: { token: 't', browser_url: 'https://door.example/?t=t', download_url: 'https://door.example/file', jti: 'j', start_deadline: '', transfer_deadline: '', resume_offset: 0 } }] }));
    render(<Section orderId="order-1" />);
    fireEvent.click(await screen.findByText('Copy resume command'));
    expect(screen.getByRole('alert').textContent).toBe('Could not copy command.');
    fireEvent.change(screen.getByLabelText('Verify file'), { target: { files: [new File(['x'], 'x.bin')] } });
    expect(screen.getByRole('status').textContent).toBe('Could not check this file.');
  });

  it('hides per-file report when the hold is not disputable', async () => {
    api.get.mockResolvedValue(success({ ...delivery, hold: { ...delivery.hold, disputable: false }, files: [{ ...file, reissue: { allowed: false, remaining_24h: 0, blocked_code: 'coverage_exhausted' } }] }));
    render(<Section orderId="order-1" />);
    expect(await screen.findByText(BLOCKED_MESSAGES.coverage_exhausted)).toBeTruthy();
    expect(screen.queryByText('Report a problem')).toBeNull();
  });

  it('reports several files in one problem and accepts the existing open problem', async () => {
    api.get.mockResolvedValue(success({ ...delivery, files: [file, { ...file, file_id: 'cd34', display_name: 'file-cd34.csv' }], problem: { problem_id: 'p', category: 'missing_data', file_ids: ['ab12'], opened_at: '', opened_by: 'customer', state: 'open', resolution: null, support_case_id: 'case' } }));
    api.post.mockResolvedValue({ data: { problem_id: 'p', file_ids: ['ab12', 'cd34'] } });
    render(<Section orderId="order-1" />);
    fireEvent.click(await screen.findByText('Report a problem'));
    fireEvent.click(screen.getByLabelText('file-ab12.csv'));
    fireEvent.click(screen.getByLabelText('file-cd34.csv'));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Two files fail' } });
    fireEvent.click(screen.getByText('Send report'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/orders/order-1/gateway-delivery/problems', { category: 'missing_data', file_ids: ['ab12', 'cd34'], note: 'Two files fail' }));
  });

  it('polls using Retry-After and stops on unmount', async () => {
    vi.useFakeTimers();
    api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, state: 'in_progress' }] }, '7'));
    const view = render(<Section orderId="order-1" />);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(6999);
    expect(api.get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.get).toHaveBeenCalledTimes(2);
    view.unmount();
    await vi.advanceTimersByTimeAsync(7000);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('offers Resume download immediately for in-progress files with transmitted bytes (J5-02)', async () => {
    const resumed = { token: 'r1', browser_url: 'https://door.example/v1/files/ab12?t=r1', download_url: 'https://door.example/v1/files/ab12', jti: 'j2', start_deadline: '', transfer_deadline: '', resume_offset: 8 };
    api.get.mockResolvedValue(success({
      ...delivery,
      files: [{ ...file, state: 'in_progress', transmitted_bytes: 8, permission: null }],
    }));
    api.post.mockResolvedValueOnce({ data: resumed });
    render(<Section orderId="order-1" />);
    const resumeBtn = await screen.findByText('Resume download');
    fireEvent.click(resumeBtn);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/orders/order-1/gateway-delivery/files/ab12/permissions', { mode: 'resume' }));
  });

  const QUOTA = 'That uses one of the 5 new links you can get for this file in 24 hours.';
  const NEW_LINK = 'Get a new link';
  const OUT_OF_DATE = 'Nothing changed and no new link was used. The page now shows the current state. You can try again.';
  const LOADING = 'Nothing changed and no new link was used. The page is loading the current state.';
  const LOAD_FAILED = 'Nothing changed and no new link was used. The current state did not load. The page will try again.';
  const LET_FINISH = 'If a download is still running, let it finish.';
  const POST_URL = '/orders/order-1/gateway-delivery/files/ab12/permissions';

  it('keeps an expired unstarted link from today\'s backend and offers a quiet new link (J5-01)', async () => {
    const expiredPerm = {
      token: 'old', browser_url: 'https://door.example/v1/files/ab12?t=old', download_url: 'https://door.example/v1/files/ab12',
      jti: 'j-expired', start_deadline: '2020-01-01T00:00:00Z', transfer_deadline: '2099-01-01T00:00:00Z', resume_offset: 0,
    };
    api.get.mockResolvedValue(success({
      ...delivery,
      files: [{ ...file, state: 'not_started', transmitted_bytes: 0, permission: expiredPerm, reissue: { allowed: false, remaining_24h: 5, blocked_code: null } }],
    }));
    api.post.mockResolvedValueOnce({ data: { ...expiredPerm, token: 'next', jti: 'j-next', browser_url: 'https://door.example/v1/files/ab12?t=next' } });
    render(<Section orderId="order-1" />);
    // No server time: the buyer clock alone does not hide the link.
    expect(await screen.findByText(NEW_LINK)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download file' })).toBeTruthy();
    expect(screen.getByText(new RegExp(`If this link does not work, get a new one\\. ${QUOTA.replace(/\./g, '\\.')}`))).toBeTruthy();
    expect(screen.queryByText('Restart download')).toBeNull();
    fireEvent.click(screen.getByText(NEW_LINK));
    // Today's backend refuses any field but mode, so no replaces_jti is sent.
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(POST_URL, { mode: 'resume' }));
  });

  describe('start time of a link', () => {
    const NOW = Date.parse('2026-12-22T12:00:00Z');
    const MIN = 60_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const link = (token: string, start: number, extra: Partial<GatewayPermission> = {}): GatewayPermission => ({
      token, browser_url: `https://door.example/v1/files/ab12?t=${token}`, download_url: 'https://door.example/v1/files/ab12', jti: token,
      start_deadline: iso(start), transfer_deadline: iso(start + 60 * MIN), resume_offset: 0, ...extra,
    });
    // Backend #1511 adds bound and reusable_until (start + 120 s until bound).
    const newLink = (token: string, start: number, bound = false) => link(token, start, { bound, reusable_until: iso(bound ? start + 60 * MIN : start + 2 * MIN) });
    type Link = GatewayPermission;
    type FileState = 'not_started' | 'in_progress';
    // Today's backend keeps returning the link with reissue.allowed false. A long
    // Retry-After keeps the regular poll out of the way.
    const served = (permission: Link | null, opts: { state?: FileState; date?: number; blocked?: 'rate_limited' } = {}) => ({
      data: { ...delivery, files: [{ ...file, state: opts.state ?? 'not_started', transmitted_bytes: opts.state === 'in_progress' ? 4 : 0, permission, reissue: { allowed: permission === null && !opts.blocked, remaining_24h: opts.blocked ? 0 : 5, blocked_code: opts.blocked ?? null } }] },
      headers: { 'retry-after': '3600', ...(opts.date !== undefined ? { date: new Date(opts.date).toUTCString() } : {}) },
    });
    // Backend #1511: server_time, latest_jti, reissue.replaceable, and it drops an
    // unbound link itself. replaceable is true when an earlier link exists, unless set.
    const servedNew = (serverNow: number, permission: Link | null, latest: string | null, state: FileState = 'not_started', replaceable: boolean | null = latest !== null) => ({
      data: { ...delivery, server_time: iso(serverNow), files: [{ ...file, state, transmitted_bytes: state === 'in_progress' ? 4 : 0, permission, latest_jti: latest, reissue: { allowed: permission === null && latest !== null, remaining_24h: 5, blocked_code: null, ...(replaceable === null ? {} : { replaceable }) } }] },
      headers: { 'retry-after': '3600' },
    });
    const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
    const downloadLink = () => screen.queryByRole('link', { name: 'Download file' });

    describe("today's backend without a server time", () => {
      it.each([['ahead', 20], ['behind', -20]] as const)('keeps a valid first link with the buyer clock 20 minutes %s, also after a reload', async (_, skew) => {
        vi.useFakeTimers({ now: NOW + skew * MIN });
        const fresh = link('first', NOW + 15 * MIN);
        api.get.mockResolvedValue(served(fresh));
        const first = render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()?.getAttribute('href')).toBe(fresh.browser_url);
        expect(screen.queryByText('Restart download')).toBeNull();
        // Ahead, the buyer clock already passed the start time: only the quiet choice.
        expect(screen.queryByText(NEW_LINK) !== null).toBe(skew > 0);
        first.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(5 * MIN); });
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()?.getAttribute('href')).toBe(fresh.browser_url);
        expect(screen.queryByText('Restart download')).toBeNull();
        expect(api.post).not.toHaveBeenCalled();
      });

      it('keeps a link whose start time passed less than the clock grace ago', async () => {
        vi.useFakeTimers({ now: NOW });
        api.get.mockResolvedValue(served(link('old', NOW - MIN)));
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        expect(screen.queryByText('Restart download')).toBeNull();
        expect(screen.queryByText(NEW_LINK)).toBeNull();
      });

      it('keeps the link if the server reports the download started before the start time', async () => {
        vi.useFakeTimers({ now: NOW });
        const old = link('old', NOW + MIN);
        api.get.mockResolvedValueOnce(served(old)).mockResolvedValue(served(old, { state: 'in_progress' }));
        render(<Section orderId="order-1" />);
        await settle();
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN); });
        expect(api.get).toHaveBeenCalledTimes(2);
        expect(downloadLink()).toBeTruthy();
        expect(screen.queryByText('Restart download')).toBeNull();
        expect(screen.getByText(/If a download with this link is still running, let it finish\./)).toBeTruthy();
      });

      it('shows no quiet choice when the server blocks re-issue', async () => {
        vi.useFakeTimers({ now: NOW });
        api.get.mockResolvedValue(served(link('old', NOW - 60 * MIN), { blocked: 'rate_limited' }));
        render(<Section orderId="order-1" />);
        await settle();
        expect(screen.getByText(BLOCKED_MESSAGES.rate_limited)).toBeTruthy();
        expect(screen.queryByText(NEW_LINK)).toBeNull();
        expect(screen.queryByText('Restart download')).toBeNull();
      });

      it('learns the server clock from a new link and then closes it on the server schedule (clock 20 minutes ahead)', async () => {
        vi.useFakeTimers({ now: NOW });
        const serverNow = NOW - 20 * MIN;
        const fresh = link('new', serverNow + 15 * MIN);
        api.get.mockResolvedValueOnce(served(link('old', serverNow - 60 * MIN))).mockResolvedValue(served(fresh));
        api.post.mockResolvedValueOnce({ data: fresh, headers: {} });
        render(<Section orderId="order-1" />);
        await settle();
        await act(async () => { fireEvent.click(screen.getByText(NEW_LINK)); await Promise.resolve(); });
        expect(api.post).toHaveBeenCalledWith(POST_URL, { mode: 'resume' });
        await settle();
        expect(downloadLink()?.getAttribute('href')).toBe(fresh.browser_url);
        expect(screen.queryByText(NEW_LINK)).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(17 * MIN - 1000); });
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(downloadLink()).toBeNull();
        expect(screen.getByText('Restart download')).toBeTruthy();
      });
    });

    describe("today's backend with a readable Date header", () => {
      it('replaces an unstarted link with Restart while the page stays open and asks the server again', async () => {
        vi.useFakeTimers({ now: NOW });
        api.get.mockImplementation(() => Promise.resolve(served(link('old', NOW + MIN), { date: Date.now() })));
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        expect(api.get).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN - 1); });
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(downloadLink()).toBeNull();
        expect(screen.getByText('Restart download')).toBeTruthy();
        expect(screen.queryByText(NEW_LINK)).toBeNull();
        expect(api.get).toHaveBeenCalledTimes(2);
      });

      it.each([['ahead', 20], ['behind', -20]] as const)('judges the start time by the server clock with the buyer clock 20 minutes %s', async (_, skew) => {
        vi.useFakeTimers({ now: NOW + skew * MIN });
        api.get.mockImplementation(() => Promise.resolve(served(link('first', NOW + 15 * MIN), { date: Date.now() - skew * MIN })));
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        expect(screen.queryByText(NEW_LINK)).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(17 * MIN - 1000); });
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(downloadLink()).toBeNull();
        expect(screen.getByText('Restart download')).toBeTruthy();
      });

      it('keeps a link of a file in progress and only adds the quiet choice', async () => {
        vi.useFakeTimers({ now: NOW });
        api.get.mockImplementation(() => Promise.resolve(served(link('b', NOW - 30 * MIN), { state: 'in_progress', date: Date.now() })));
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        expect(screen.getByText(NEW_LINK)).toBeTruthy();
        expect(screen.queryByText('Resume download')).toBeNull();
      });

      it('follows the server when it drops the link itself', async () => {
        vi.useFakeTimers({ now: NOW });
        api.get.mockResolvedValueOnce(served(link('old', NOW + MIN), { date: NOW })).mockResolvedValue(served(null));
        render(<Section orderId="order-1" />);
        await settle();
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN); });
        expect(downloadLink()).toBeNull();
        expect(screen.getAllByText('Restart download')).toHaveLength(1);
      });
    });

    describe('backend #1511', () => {
      it.each([['ahead', 20], ['behind', -20]] as const)('keeps a valid first link with the buyer clock 20 minutes %s, also after a reload, then closes it on the server clock', async (_, skew) => {
        vi.useFakeTimers({ now: NOW + skew * MIN });
        const fresh = newLink('first', NOW + 15 * MIN);
        api.get.mockImplementation(() => {
          const serverNow = Date.now() - skew * MIN;
          return Promise.resolve(serverNow < NOW + 17 * MIN ? servedNew(serverNow, fresh, 'first') : servedNew(serverNow, null, 'first'));
        });
        const first = render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()?.getAttribute('href')).toBe(fresh.browser_url);
        expect(screen.queryByText(NEW_LINK)).toBeNull();
        expect(screen.queryByText('Restart download')).toBeNull();
        first.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()?.getAttribute('href')).toBe(fresh.browser_url);
        expect(screen.queryByText('Restart download')).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(7 * MIN - 1000); });
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(downloadLink()).toBeNull();
        expect(screen.getByText('Restart download')).toBeTruthy();
        expect(api.post).not.toHaveBeenCalled();
      });

      it('does not keep an unused new link alive because the file is in progress from an earlier link', async () => {
        vi.useFakeTimers({ now: NOW });
        const b = newLink('b', NOW + MIN);
        api.get.mockResolvedValueOnce(servedNew(NOW, b, 'b', 'in_progress')).mockResolvedValue(servedNew(NOW + 3 * MIN, null, 'b', 'in_progress'));
        api.post.mockResolvedValueOnce({ data: { ...newLink('c', NOW + 18 * MIN), server_time: iso(NOW + 3 * MIN) }, headers: {} });
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN); });
        expect(downloadLink()).toBeNull();
        fireEvent.click(screen.getByText('Resume download'));
        await settle();
        expect(api.post).toHaveBeenCalledWith(POST_URL, { mode: 'resume', replaces_jti: 'b' });
      });

      it('keeps a bound link after its start time until its transfer deadline, with only the quiet choice', async () => {
        vi.useFakeTimers({ now: NOW });
        const bound = newLink('b', NOW - 10 * MIN, true);
        api.get.mockImplementation(() => Promise.resolve(servedNew(Date.now(), bound, 'b', 'in_progress')));
        render(<Section orderId="order-1" />);
        await settle();
        expect(downloadLink()).toBeTruthy();
        expect(screen.getByText(NEW_LINK)).toBeTruthy();
        expect(screen.queryByText('Resume download')).toBeNull();
        expect(screen.queryByText('Restart download')).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(50 * MIN - 1000); });
        expect(downloadLink()).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(downloadLink()).toBeNull();
        // Nothing was sent without a click.
        expect(api.post).not.toHaveBeenCalled();
      });

      it.each([['with', true], ['without', false]] as const)('offers a way out of a bound link that does not work, %s a server time', async (_, withTime) => {
        vi.useFakeTimers({ now: NOW });
        const bound = newLink('b', NOW - 10 * MIN, true);
        const answer = servedNew(NOW, bound, 'b', 'in_progress');
        if (!withTime) delete (answer.data as { server_time?: string }).server_time;
        api.get.mockResolvedValue(answer);
        api.post.mockResolvedValueOnce({ data: { ...newLink('c', NOW + 15 * MIN), server_time: iso(NOW) }, headers: {} });
        render(<Section orderId="order-1" />);
        await settle();
        expect(screen.getByText(`If a download with this link is still running, let it finish. If this link does not work, get a new one. ${QUOTA}`, { exact: false })).toBeTruthy();
        // A quiet text button, not the main one.
        expect(screen.getByRole('button', { name: NEW_LINK }).className).not.toContain('bg-indigo-700');
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText(NEW_LINK));
        await settle();
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(api.post).toHaveBeenCalledWith(POST_URL, { mode: 'resume', replaces_jti: 'b' });
      });

      it('shows the same link again when the server reports a running download late', async () => {
        vi.useFakeTimers({ now: NOW });
        const unbound = newLink('b', NOW + MIN);
        api.get.mockResolvedValueOnce(servedNew(NOW, unbound, 'b'))
          // Past the grace, no receipt names b yet: no link, a replacement is offered.
          .mockResolvedValueOnce(servedNew(NOW + 3 * MIN, null, 'b'))
          // The receipt arrives: the same link, now bound.
          .mockResolvedValue(servedNew(NOW + 4 * MIN, { ...unbound, bound: true, reusable_until: unbound.transfer_deadline }, 'b', 'in_progress'));
        render(<Section orderId="order-1" />);
        await settle();
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN); });
        expect(api.get).toHaveBeenCalledTimes(2);
        expect(downloadLink()).toBeNull();
        expect(screen.getByText('Restart download')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(3600 * 1000); });
        expect(api.get).toHaveBeenCalledTimes(3);
        expect(downloadLink()?.getAttribute('href')).toBe(unbound.browser_url);
        expect(screen.queryByText('Restart download')).toBeNull();
        expect(screen.queryByText('Resume download')).toBeNull();
        expect(api.post).not.toHaveBeenCalled();
      });

      it('names latest_jti when there is no link to show', async () => {
        api.get.mockResolvedValue(servedNew(Date.now(), null, 'a'));
        api.post.mockResolvedValueOnce({ data: { ...newLink('b', Date.now() + 15 * MIN), server_time: iso(Date.now()) }, headers: {} });
        render(<Section orderId="order-1" />);
        fireEvent.click(await screen.findByText('Restart download'));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith(POST_URL, { mode: 'restart', replaces_jti: 'a' }));
      });

      it.each([['backend #1511', true], ["today's backend", false]] as const)('drops a new link when the next GET returns none, for example after the order closed (%s)', async (_, isNew) => {
        const extra = isNew ? { server_time: iso(Date.now()) } : {};
        const fileExtra = (latest: string) => (isNew ? { latest_jti: latest } : {});
        api.get.mockResolvedValueOnce({ data: { ...delivery, ...extra, files: [{ ...file, ...fileExtra('a') }] }, headers: { 'retry-after': '3600' } }).mockResolvedValue({
          data: { ...delivery, ...extra, files: [{ ...file, permission: null, ...fileExtra('c'), reissue: { allowed: false, remaining_24h: 4, blocked_code: 'order_not_deliverable' } }] },
          headers: { 'retry-after': '3600' },
        });
        api.post.mockResolvedValueOnce({ data: { ...(isNew ? newLink('c', Date.now() + 15 * MIN) : link('c', Date.now() + 15 * MIN)), ...extra }, headers: {} });
        render(<Section orderId="order-1" />);
        fireEvent.click(await screen.findByText('Restart download'));
        expect(await screen.findByText(BLOCKED_MESSAGES.order_not_deliverable)).toBeTruthy();
        expect(downloadLink()).toBeNull();
      });

      it('never asks again without replaces_jti when a backend refuses it; it loads again and the next click uses the new state', async () => {
        api.get.mockResolvedValueOnce(servedNew(Date.now(), null, 'a')).mockResolvedValue(served(null));
        api.post.mockRejectedValueOnce(failure('invalid_request', 422)).mockResolvedValueOnce({ data: link('b', Date.now() + 15 * MIN), headers: {} });
        render(<Section orderId="order-1" />);
        fireEvent.click(await screen.findByText('Restart download'));
        expect(await screen.findByText(OUT_OF_DATE)).toBeTruthy();
        await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alert')).toBeNull();
        // The answer of today's backend has no latest_jti, so the next click names no link.
        await waitFor(() => expect((screen.getByText('Restart download') as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(screen.getByText('Restart download'));
        await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
        expect(api.post.mock.calls.map((call) => call[1])).toEqual([{ mode: 'restart', replaces_jti: 'a' }, { mode: 'restart' }]);
      });

      it('two open pages after a rollback: the 422 stops the stale page and the newer download keeps running', async () => {
        vi.useFakeTimers({ now: NOW });
        // Page A saw link a through backend #1511. Then the backend was rolled back,
        // and page B got link b from today's backend; its download is running.
        const b = link('b', NOW + 14 * MIN);
        let rolledBack = false;
        api.get.mockImplementation(() => Promise.resolve(rolledBack ? served(b, { state: 'in_progress', date: Date.now() }) : servedNew(Date.now(), null, 'a')));
        api.post.mockImplementation((_url: string, body: { replaces_jti?: string }) => (body.replaces_jti
          ? Promise.reject(failure('invalid_request', 422))
          : Promise.resolve({ data: link('c', NOW + 15 * MIN), headers: {} })));
        const pageA = render(<Section orderId="order-1" />);
        await settle();
        rolledBack = true;
        await act(async () => { fireEvent.click(within(pageA.container).getByText('Restart download')); await Promise.resolve(); });
        await settle();
        // One request, refused before the backend acted: b is not revoked, no new link is counted.
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(api.post.mock.calls[0][1]).toEqual({ mode: 'restart', replaces_jti: 'a' });
        expect(api.get).toHaveBeenCalledTimes(2);
        expect(within(pageA.container).getByText(OUT_OF_DATE)).toBeTruthy();
        expect(within(pageA.container).getByRole('link', { name: 'Download file' }).getAttribute('href')).toBe(b.browser_url);
        expect(within(pageA.container).queryByText('Restart download')).toBeNull();
        expect(within(pageA.container).queryByText(NEW_LINK)).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
        expect(api.post).toHaveBeenCalledTimes(1);
      });

      it('two open pages: the stale one shows the newer link and uses no new link', async () => {
        vi.useFakeTimers({ now: NOW });
        const b = newLink('b', NOW + 15 * MIN);
        let latest: Link | null = null;
        api.get.mockImplementation(() => Promise.resolve(servedNew(Date.now(), latest, latest ? 'b' : 'a')));
        const superseded = { response: { status: 409, data: { error: { code: 'permission_superseded', message: 'x', details: { current_jti: 'b', permission: b, server_time: iso(NOW) } } } } };
        api.post.mockImplementation((_url: string, body: { replaces_jti?: string }) => {
          if (latest) return Promise.reject(superseded);
          expect(body.replaces_jti).toBe('a');
          latest = b;
          return Promise.resolve({ data: { ...b, server_time: iso(NOW) }, headers: {} });
        });
        const pageA = render(<Section orderId="order-1" />);
        const pageB = render(<Section orderId="order-1" />);
        await settle();
        await act(async () => { fireEvent.click(within(pageA.container).getByText('Restart download')); await Promise.resolve(); });
        await settle();
        expect(within(pageA.container).getByRole('link', { name: 'Download file' }).getAttribute('href')).toBe(b.browser_url);
        // Page B still shows the old state and sends the old jti.
        await act(async () => { fireEvent.click(within(pageB.container).getByText('Restart download')); await Promise.resolve(); });
        await settle();
        expect(api.post).toHaveBeenCalledTimes(2);
        expect(api.post.mock.calls[1][1]).toEqual({ mode: 'restart', replaces_jti: 'a' });
        expect(within(pageB.container).getByRole('link', { name: 'Download file' }).getAttribute('href')).toBe(b.browser_url);
        expect(within(pageB.container).getByText('This file already has a newer link, maybe from another tab. No new link was used. Use the link shown here.')).toBeTruthy();
        expect(within(pageB.container).queryByRole('alert')).toBeNull();
        expect(within(pageB.container).queryByText('Restart download')).toBeNull();
      });

      it('loads again on permission_in_use without a link in the answer', async () => {
        api.get.mockResolvedValue(servedNew(Date.now(), null, 'a'));
        api.post.mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'permission_in_use', message: 'x', details: { current_jti: 'a', permission: null, server_time: iso(Date.now()) } } } } });
        render(<Section orderId="order-1" />);
        fireEvent.click(await screen.findByText('Restart download'));
        expect(await screen.findByText('This link is in use by a download that is running. No new link was used.')).toBeTruthy();
        await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
        expect(api.post).toHaveBeenCalledTimes(1);
      });

      describe('reissue.replaceable', () => {
        it.each([['with', true], ['without', false]] as const)('withdrawn offer with a bound link: the link stays and no choice is shown, %s a server time', async (_, withTime) => {
          vi.useFakeTimers({ now: NOW });
          const bound = newLink('b', NOW - 10 * MIN, true);
          const answer = servedNew(NOW, bound, 'b', 'in_progress', false);
          if (!withTime) delete (answer.data as { server_time?: string }).server_time;
          api.get.mockResolvedValue(answer);
          render(<Section orderId="order-1" />);
          await settle();
          expect(downloadLink()?.getAttribute('href')).toBe(bound.browser_url);
          expect(screen.getByRole('button', { name: 'Copy resume command' })).toBeTruthy();
          expect(screen.queryByText(NEW_LINK)).toBeNull();
          expect(screen.queryByText(/let it finish|If this link does not work/)).toBeNull();
          expect(screen.queryByText('Resume download')).toBeNull();
          expect(screen.queryByText('Restart download')).toBeNull();
          await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
          expect(downloadLink()).toBeTruthy();
          expect(screen.queryByText(NEW_LINK)).toBeNull();
          expect(api.post).not.toHaveBeenCalled();
        });

        it('offers no new link for an unbound link past its start time when replaceable is false', async () => {
          vi.useFakeTimers({ now: NOW });
          // No server time: the page keeps the link past its start time.
          const answer = servedNew(NOW, newLink('b', NOW - 10 * MIN), 'b', 'not_started', false);
          delete (answer.data as { server_time?: string }).server_time;
          api.get.mockResolvedValue(answer);
          render(<Section orderId="order-1" />);
          await settle();
          expect(downloadLink()).toBeTruthy();
          expect(screen.queryByText(NEW_LINK)).toBeNull();
        });

        it('offers the quiet choice for the same unbound link when replaceable is true', async () => {
          vi.useFakeTimers({ now: NOW });
          const answer = servedNew(NOW, newLink('b', NOW - 10 * MIN), 'b', 'not_started', true);
          delete (answer.data as { server_time?: string }).server_time;
          api.get.mockResolvedValue(answer);
          render(<Section orderId="order-1" />);
          await settle();
          expect(downloadLink()).toBeTruthy();
          expect(screen.getByText(NEW_LINK)).toBeTruthy();
        });

        it.each([['with', true], ['without', false]] as const)('never offers a new link for a bound link when the field is missing, %s a server time', async (_, withTime) => {
          vi.useFakeTimers({ now: NOW });
          const bound = newLink('b', NOW - 10 * MIN, true);
          const answer = servedNew(NOW, bound, 'b', 'in_progress', null);
          if (!withTime) delete (answer.data as { server_time?: string }).server_time;
          api.get.mockResolvedValue(answer);
          render(<Section orderId="order-1" />);
          await settle();
          expect(downloadLink()?.getAttribute('href')).toBe(bound.browser_url);
          expect(screen.queryByText(NEW_LINK)).toBeNull();
          await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
          expect(screen.queryByText(NEW_LINK)).toBeNull();
          expect(api.post).not.toHaveBeenCalled();
        });
      });

      describe('notice after a refused replaces_jti', () => {
        it('says the page is loading, and that it shows the current state only after the answer arrived', async () => {
          let answer: (value: unknown) => void = () => {};
          api.get.mockResolvedValueOnce(servedNew(Date.now(), null, 'a')).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; })).mockResolvedValue(served(null));
          api.post.mockRejectedValueOnce(failure('invalid_request', 422));
          render(<Section orderId="order-1" />);
          fireEvent.click(await screen.findByText('Restart download'));
          expect(await screen.findByText(LOADING)).toBeTruthy();
          expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
          expect((screen.getByText('Restart download') as HTMLButtonElement).disabled).toBe(true);
          await act(async () => { answer(served(null)); await Promise.resolve(); });
          expect(await screen.findByText(OUT_OF_DATE)).toBeTruthy();
          expect(screen.queryByText(LOADING)).toBeNull();
          expect((screen.getByText('Restart download') as HTMLButtonElement).disabled).toBe(false);
        });

        it('says the load did not work and the page tries again, then shows the current state', async () => {
          vi.useFakeTimers({ now: NOW });
          api.get.mockResolvedValueOnce(servedNew(NOW, null, 'a')).mockRejectedValueOnce(failure('gateway_unavailable', 502)).mockResolvedValue(served(null));
          api.post.mockRejectedValueOnce(failure('invalid_request', 422));
          render(<Section orderId="order-1" />);
          await settle();
          await act(async () => { fireEvent.click(screen.getByText('Restart download')); await Promise.resolve(); });
          await settle();
          expect(api.get).toHaveBeenCalledTimes(2);
          expect(screen.getByText(LOAD_FAILED)).toBeTruthy();
          expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
          expect((screen.getByText('Restart download') as HTMLButtonElement).disabled).toBe(true);
          expect(api.post).toHaveBeenCalledTimes(1);
          // The section tries again on its own.
          await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
          expect(api.get).toHaveBeenCalledTimes(3);
          expect(screen.getByText(OUT_OF_DATE)).toBeTruthy();
          expect((screen.getByText('Restart download') as HTMLButtonElement).disabled).toBe(false);
          expect(api.post).toHaveBeenCalledTimes(1);
        });
      });

      describe('a download that may still be running', () => {
        it.each(['in_progress', 'not_started'] as const)('keeps the sentence to let it finish after a failed replacement of a bound link (file %s)', async (state) => {
          vi.useFakeTimers({ now: NOW });
          const bound = newLink('b', NOW - 10 * MIN, true);
          // After the failed try the server shows no link and lets the buyer try again.
          api.get.mockResolvedValueOnce(servedNew(NOW, bound, 'b', state)).mockResolvedValue(servedNew(NOW, null, 'b', state));
          api.post.mockRejectedValueOnce(failure('gateway_unavailable', 409));
          render(<Section orderId="order-1" />);
          await settle();
          expect(screen.getByText(/If a download with this link is still running, let it finish\./)).toBeTruthy();
          await act(async () => { fireEvent.click(screen.getByText(NEW_LINK)); await Promise.resolve(); });
          await settle();
          expect(screen.getByRole('alert').textContent).toBe(BLOCKED_MESSAGES.gateway_unavailable);
          expect(downloadLink()).toBeNull();
          expect(screen.getByText(LET_FINISH)).toBeTruthy();
          // No bytes reported yet means no Resume, only Restart.
          expect(screen.getByText(state === 'in_progress' ? 'Resume download' : 'Restart download')).toBeTruthy();
          // It stays while the page waits.
          await act(async () => { await vi.advanceTimersByTimeAsync(3600 * 1000); });
          expect(screen.getByText(LET_FINISH)).toBeTruthy();
        });

        it('drops the sentence once a new link replaced the old one', async () => {
          vi.useFakeTimers({ now: NOW });
          const bound = newLink('b', NOW - 10 * MIN, true);
          const c = newLink('c', NOW + 15 * MIN);
          api.get.mockResolvedValueOnce(servedNew(NOW, bound, 'b', 'not_started')).mockResolvedValueOnce(servedNew(NOW, null, 'b', 'not_started')).mockResolvedValue(servedNew(NOW, c, 'c', 'not_started'));
          api.post.mockRejectedValueOnce(failure('gateway_unavailable', 409)).mockResolvedValueOnce({ data: { ...c, server_time: iso(NOW) }, headers: {} });
          render(<Section orderId="order-1" />);
          await settle();
          await act(async () => { fireEvent.click(screen.getByText(NEW_LINK)); await Promise.resolve(); });
          await settle();
          expect(screen.getByText(LET_FINISH)).toBeTruthy();
          await act(async () => { fireEvent.click(screen.getByText('Restart download')); await Promise.resolve(); });
          await settle();
          expect(downloadLink()?.getAttribute('href')).toBe(c.browser_url);
          expect(screen.queryByText(/let it finish/)).toBeNull();
        });

        it('shows the sentence next to Resume for a file in progress without a link', async () => {
          api.get.mockResolvedValue(servedNew(Date.now(), null, 'a', 'in_progress'));
          render(<Section orderId="order-1" />);
          expect(await screen.findByText(LET_FINISH)).toBeTruthy();
          expect(screen.getByText('Resume download')).toBeTruthy();
        });

        it('does not show it for a file not started without a link', async () => {
          api.get.mockResolvedValue(servedNew(Date.now(), null, 'a'));
          render(<Section orderId="order-1" />);
          expect(await screen.findByText('Restart download')).toBeTruthy();
          expect(screen.queryByText(LET_FINISH)).toBeNull();
        });
      });
    });
  });
});

describe('file reference wording', () => {
  it('keeps the file SHA-256 inside closed Technical details with a plain line', async () => {
    render(<Section orderId="order-1" />);
    const row = await screen.findByTestId('gateway-file');
    const value = within(row).getByText(file.sha256);
    const details = value.closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('Technical details').tagName).toBe('SUMMARY');
    expect(within(row).getByText(VERIFY_FILE_HINT)).toBeTruthy();
    const visible = row.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details').forEach((node) => node.remove());
    expect(visible.textContent).not.toContain(file.sha256);
    expect(visible.textContent).not.toMatch(/SHA-256|hash|digest/i);
  });

  it.each([['match', VERIFY_MATCH], ['mismatch', VERIFY_MISMATCH]] as const)('says what a %s result compares', async (result, text) => {
    let worker: { onmessage?: (event: { data: unknown }) => void; posted?: unknown } = {};
    vi.stubGlobal('Worker', class { constructor() { worker = this as never; } postMessage(data: unknown) { worker.posted = data; } terminate() {} });
    render(<Section orderId="order-1" />);
    fireEvent.change(await screen.findByLabelText('Verify file'), { target: { files: [new File(['x'], 'x.bin')] } });
    expect(worker.posted).toMatchObject({ expected: file.sha256 });
    act(() => worker.onmessage?.({ data: { result } }));
    expect(screen.getByRole('status').textContent).toBe(text);
  });
});
