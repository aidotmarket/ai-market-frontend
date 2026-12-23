// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OrderProblemReport from './OrderProblemReport';
import type { ProblemReportReceipt } from '@/api/orderProblemReport';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const receipt = (replies = true): ProblemReportReceipt => ({ ticket_number: 'T-2026-000123', received_at: '2026-12-23T21:20:51Z', replies_in_account: replies });
const failure = (status: number, detail?: string) => Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { detail } } });
afterEach(cleanup);

function fill(choice: string, text: string) {
  fireEvent.click(screen.getByRole('radio', { name: choice }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tell us what happened' }), { target: { value: text } });
}
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('OrderProblemReport', () => {
  it('asks one question with the four choices, one text box and one Send button', () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    const region = screen.getByRole('region', { name: 'Report a problem' });
    const question = within(region).getByRole('group', { name: 'What went wrong?' });
    expect(within(question).getAllByRole('radio').map(radio => radio.closest('label')!.textContent)).toEqual([
      'The download did not work', 'The data is wrong or not as described', 'Something is wrong with the payment', 'Something else',
    ]);
    expect(within(question).getAllByRole('radio').every(radio => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(within(region).getAllByRole('textbox')).toHaveLength(1);
    expect((within(region).getByRole('textbox') as HTMLTextAreaElement).maxLength).toBe(4000);
    expect(within(region).getAllByRole('button').map(button => button.textContent)).toEqual(['Send']);
    expect(region.querySelector('input[type="file"]')).toBeNull();
  });

  it('says what is missing instead of sending', async () => {
    const post = vi.fn();
    render(<OrderProblemReport orderId="order-1" send={post} />);
    send();
    expect(screen.getByRole('status').textContent).toBe('Choose what went wrong.');
    fireEvent.click(screen.getByRole('radio', { name: 'Something else' }));
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  \n ' } });
    send();
    expect(screen.getByRole('status').textContent).toBe('Write a few words about what happened.');
    expect(post).not.toHaveBeenCalled();
  });

  it('sends the choice and the text as typed, then shows the thanks sentence with the ticket number', async () => {
    const post = vi.fn().mockResolvedValue(receipt(true));
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('The data is wrong or not as described', ' Column 3 is empty ');
    send();
    await settle();
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0][0]).toBe('order-1');
    expect(post.mock.calls[0][1]).toEqual({ category: 'wrong_data', description: ' Column 3 is empty ' });
    expect(post.mock.calls[0][2]).toMatch(UUID_V4);
    const status = await screen.findByRole('status');
    expect(status.textContent).toBe('Thanks — we’ve got it. Your ticket number is T-2026-000123.');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByText(/support@ai\.market/)).toBeNull();
  });

  it('adds the sentence about writing to support@ai.market with the number when replies cannot show in the account', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(receipt(false))} />);
    fill('Something is wrong with the payment', 'Charged twice');
    send();
    const status = await screen.findByRole('status');
    expect(status.textContent).toBe('Thanks — we’ve got it. Your ticket number is T-2026-000123.'
      + 'We can’t show replies in your account yet. Write to support@ai.market and quote T-2026-000123.');
    expect(within(status).getByRole('link', { name: 'support@ai.market' }).getAttribute('href')).toBe('mailto:support@ai.market');
  });

  it.each([true, false])('promises no time and no email (replies_in_account=%s)', async replies => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(receipt(replies))} />);
    fill('Something else', 'x');
    send();
    const text = (await screen.findByRole('status')).textContent!;
    expect(text).not.toMatch(/\b(hours?|days?|minutes?|soon|within|business|we will|we’ll|email you|reply to you|get back)\b/i);
  });

  it('keeps the typed text and choice when sending fails, shows a plain reason and retries with the same request ID', async () => {
    const post = vi.fn().mockRejectedValueOnce(failure(503, 'Report outcome unknown; send again with the same request ID'))
      .mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }))
      .mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('The download did not work', 'Stopped at file 2 of 5');
    send();
    expect(await screen.findByText('We could not confirm that your report arrived. Press Send again. It will not be filed twice.')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2 of 5');
    expect((screen.getByRole('radio', { name: 'The download did not work' }) as HTMLInputElement).checked).toBe(true);
    send();
    expect(await screen.findByText('Your report was not sent because we could not reach ai.market. Check your connection and press Send again.')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2 of 5');
    send();
    expect((await screen.findByRole('status')).textContent).toContain('T-2026-000123');
    expect(post).toHaveBeenCalledTimes(3);
    const ids = post.mock.calls.map(call => call[2]);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(UUID_V4);
  });

  it('uses a new request ID once the report was changed after a failure', async () => {
    const post = vi.fn().mockRejectedValueOnce(failure(429, 'Too many support requests right now. Please try again later.')).mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'First words');
    send();
    expect(await screen.findByText(/too many reports were sent just now/)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First words, and more' } });
    send();
    await screen.findByText(/Your ticket number is/);
    expect(post.mock.calls[1][1]).toEqual({ category: 'other', description: 'First words, and more' });
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
  });

  it('uses a new request ID after the server says the ID belongs to a different report', async () => {
    const post = vi.fn().mockRejectedValueOnce(failure(409, 'This request ID was already used for a different report')).mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'Same text');
    send();
    expect(await screen.findByText(/it changed after an earlier attempt/)).toBeTruthy();
    send();
    await screen.findByText(/Your ticket number is/);
    expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
  });

  it('sends once while a send is running and locks the form until it ends', async () => {
    let resolve!: (value: ProblemReportReceipt) => void;
    const post = vi.fn(() => new Promise<ProblemReportReceipt>(done => { resolve = done; }));
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'Text');
    send();
    const button = screen.getByRole('button', { name: 'Sending…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
    fireEvent.submit(button.closest('form')!);
    expect(post).toHaveBeenCalledOnce();
    await act(async () => resolve(receipt()));
    expect((await screen.findByRole('status')).textContent).toContain('T-2026-000123');
  });

  it('shows the not-yet-available reason when the backend does not know the route', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockRejectedValue(failure(404, 'Not Found'))} />);
    fill('Something else', 'Text');
    send();
    expect(await screen.findByText('Reports cannot be sent from this page yet. Write to support@ai.market and include your order number.')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Text');
  });

  it('ignores a result that arrives after the form is gone', async () => {
    let reject!: (error: unknown) => void;
    const post = vi.fn(() => new Promise<ProblemReportReceipt>((_, fail) => { reject = fail; }));
    const view = render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'Text');
    send();
    view.unmount();
    const spy = vi.spyOn(console, 'error');
    await act(async () => reject(failure(500)));
    expect(spy).not.toHaveBeenCalled();
  });
});
