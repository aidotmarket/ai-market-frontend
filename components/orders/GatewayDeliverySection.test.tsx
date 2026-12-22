// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayDelivery } from '@/types/gatewayDelivery';
import { BLOCKED_MESSAGES } from './GatewayDeliverySection';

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

  it('unlocks Restart download when an unstarted permission start_deadline has already expired (J5-01)', async () => {
    const expiredPerm = {
      token: 'old',
      browser_url: 'https://door.example/v1/files/ab12?t=old',
      download_url: 'https://door.example/v1/files/ab12',
      jti: 'j-expired',
      start_deadline: '2020-01-01T00:00:00Z',
      transfer_deadline: '2099-01-01T00:00:00Z',
      resume_offset: 0,
    };
    api.get.mockResolvedValue(success({
      ...delivery,
      files: [{ ...file, state: 'not_started', transmitted_bytes: 0, permission: expiredPerm, reissue: { allowed: false, remaining_24h: 5, blocked_code: null } }],
    }));
    render(<Section orderId="order-1" />);
    expect(await screen.findByText('Restart download')).toBeTruthy();
    expect(screen.queryByText('Download file')).toBeNull();
  });

  describe('start time of an unstarted link', () => {
    const NOW = Date.parse('2026-12-22T12:00:00Z');
    const link = (token: string, start: number) => ({
      token, browser_url: `https://door.example/v1/files/ab12?t=${token}`, download_url: 'https://door.example/v1/files/ab12', jti: token,
      start_deadline: new Date(start).toISOString(), transfer_deadline: new Date(start + 3_600_000).toISOString(), resume_offset: 0,
    });
    // Today's backend keeps returning the link with reissue.allowed false. A long
    // Retry-After keeps the regular poll out of the way.
    const served = (permission: ReturnType<typeof link> | null) => success({ ...delivery, files: [{ ...file, permission, reissue: { allowed: permission === null, remaining_24h: 5, blocked_code: null } }] }, '3600');

    it('keeps a link whose start time passed less than the clock grace ago', async () => {
      vi.useFakeTimers({ now: NOW });
      api.get.mockResolvedValue(served(link('old', NOW - 60_000)));
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole('link', { name: 'Download file' })).toBeTruthy();
      expect(screen.queryByText('Restart download')).toBeNull();
    });

    it('replaces the link with Restart while the page stays open and asks the server again', async () => {
      vi.useFakeTimers({ now: NOW });
      api.get.mockResolvedValue(served(link('old', NOW + 60_000)));
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole('link', { name: 'Download file' })).toBeTruthy();
      expect(api.get).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000 - 1); });
      expect(screen.getByRole('link', { name: 'Download file' })).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull();
      expect(screen.getByText('Restart download')).toBeTruthy();
      expect(api.get).toHaveBeenCalledTimes(2);
    });

    it('keeps the link if the server reports the download started before the start time', async () => {
      vi.useFakeTimers({ now: NOW });
      const old = link('old', NOW + 60_000);
      api.get.mockResolvedValueOnce(served(old))
        .mockResolvedValue(success({ ...delivery, files: [{ ...file, state: 'in_progress', transmitted_bytes: 4, permission: old, reissue: { allowed: false, remaining_24h: 5, blocked_code: null } }] }, '3600'));
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('link', { name: 'Download file' })).toBeTruthy();
      expect(screen.queryByText('Restart download')).toBeNull();
    });

    it('follows the server when it drops the link itself (backend #1511)', async () => {
      vi.useFakeTimers({ now: NOW });
      api.get.mockResolvedValueOnce(served(link('old', NOW + 60_000))).mockResolvedValue(served(null));
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
      expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull();
      expect(screen.getAllByText('Restart download')).toHaveLength(1);
    });

    it('does not offer Restart for a passed start time when the server blocks re-issue', async () => {
      vi.useFakeTimers({ now: NOW });
      api.get.mockResolvedValue(success({ ...delivery, files: [{ ...file, permission: link('old', NOW - 3_600_000), reissue: { allowed: false, remaining_24h: 0, blocked_code: 'rate_limited' } }] }));
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText(BLOCKED_MESSAGES.rate_limited)).toBeTruthy();
      expect(screen.queryByText('Restart download')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull();
    });

    it('keeps a new link when the buyer clock runs 20 minutes ahead of the server', async () => {
      vi.useFakeTimers({ now: NOW });
      const serverNow = NOW - 20 * 60_000;
      const fresh = link('new', serverNow + 15 * 60_000);
      api.get.mockResolvedValueOnce(served(link('old', serverNow - 60 * 60_000))).mockResolvedValue(served(fresh));
      api.post.mockResolvedValueOnce({ data: fresh });
      render(<Section orderId="order-1" />);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { fireEvent.click(screen.getByText('Restart download')); await Promise.resolve(); });
      expect(api.post).toHaveBeenCalledWith('/orders/order-1/gateway-delivery/files/ab12/permissions', { mode: 'restart' });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole('link', { name: 'Download file' }).getAttribute('href')).toBe(fresh.browser_url);
      expect(screen.queryByText('Restart download')).toBeNull();
      // It still closes on the server's schedule: 15 minutes plus the grace.
      await act(async () => { await vi.advanceTimersByTimeAsync(17 * 60_000 + 1000); });
      expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull();
      expect(screen.getByText('Restart download')).toBeTruthy();
    });
  });
});
