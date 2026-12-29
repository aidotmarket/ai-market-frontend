// @vitest-environment jsdom
// With NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED off the form must be the form
// of #568. This file runs every case of the #568 suite (imported unchanged)
// with the setting explicitly off, and adds the 422 cases that suite does not
// cover, with the expectations main has.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OrderProblemReport, { problemDraftKey } from './OrderProblemReport';
import type { ProblemReport, ProblemReportReceipt } from '@/api/orderProblemReport';

const FLAG = 'NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED';
vi.stubEnv(FLAG, 'false');
beforeEach(() => { vi.stubEnv(FLAG, 'false'); });

// The #568 component suite, collected into this file.
await import('./OrderProblemReport.test');

const receipt = (): ProblemReportReceipt => ({ ticket_number: 'T-2026-000123', received_at: '2026-12-23T21:20:51Z', replies_in_account: true });
const failure = (status: number, detail?: string) => Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { detail } } });
const afterDispatch = (error: unknown) => (_order: string, _report: ProblemReport, _id: string, onDispatch?: () => void) => {
  onDispatch?.(); return Promise.reject(error);
};
const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const textbox = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const draft = () => JSON.parse(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1')) ?? 'null');
const buttons = () => within(screen.getByRole('region', { name: 'Report a problem' })).getAllByRole('button').map(button => button.textContent);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const REJECTED = 'Your report was not sent because something in it was not accepted. Check the text, then press Send again.';
afterEach(() => { cleanup(); window.sessionStorage.clear(); });

describe('setting off: a 422 after an unanswered attempt behaves as in #568', () => {
  async function unknownThen422() {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout())).mockImplementationOnce(afterDispatch(failure(422, 'x')))
      .mockResolvedValueOnce(receipt());
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Something else' }));
    fireEvent.change(textbox(), { target: { value: 'x' } });
    click('Send');
    await settle();
    expect(buttons()).toEqual(['Send again', 'Change my report']);
    return { post, view };
  }
  const expectSettled = (requestId: string) => {
    expect(screen.getByRole('status').textContent).toBe(REJECTED);
    expect(textbox().matches(':disabled')).toBe(false);
    expect(buttons()).toEqual(['Send']);
    expect(screen.queryByText(/may already have arrived/)).toBeNull();
    const { unlocked, ...stored } = draft();
    expect(stored).toEqual({ category: 'other', description: 'x', pending: { report: { category: 'other', description: 'x' }, requestId, unknown: false } });
    expect(unlocked).not.toBe(true);
  };

  it('Send again, 422: settles the attempt, unlocks the form and shows the sentence of #568', async () => {
    const { post } = await unknownThen422();
    click('Send again');
    await settle();
    expectSettled(post.mock.calls[0][2]);
    click('Send');
    await settle();
    expect(post.mock.calls[2][2]).toBe(post.mock.calls[0][2]);
    expect(screen.getByRole('status').textContent).toContain('T-2026-000123');
  });

  it('after a reload, Send again, 422: the same', async () => {
    const { post, view } = await unknownThen422();
    view.unmount();
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    click('Send again');
    await settle();
    expectSettled(post.mock.calls[0][2]);
  });

  it('Change my report, unchanged, Send, 422: the same', async () => {
    const { post } = await unknownThen422();
    click('Change my report');
    click('Send');
    await settle();
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
    expectSettled(post.mock.calls[0][2]);
  });

  it('Change my report, reload, Send, 422: the same', async () => {
    const { post, view } = await unknownThen422();
    click('Change my report');
    expect(draft()).toEqual({ category: 'other', description: 'x', unlocked: true,
      pending: { report: { category: 'other', description: 'x' }, requestId: post.mock.calls[0][2], unknown: true } });
    view.unmount();
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    click('Send');
    await settle();
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
    expectSettled(post.mock.calls[0][2]);
  });

  it('a 413 after an unanswered attempt stays unknown and adds the sentence about the earlier attempt, as in #568', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout())).mockImplementationOnce(afterDispatch(failure(413, 'x')));
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Something else' }));
    fireEvent.change(textbox(), { target: { value: 'x' } });
    click('Send');
    await settle();
    click('Send again');
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Your report was not sent. Press Send again, or write to support@ai.market. '
      + 'We still cannot tell whether your earlier attempt arrived. Pressing Send again will not file it twice.');
    expect(buttons()).toEqual(['Send again', 'Change my report']);
    expect(draft().pending.unknown).toBe(true);
  });
});
