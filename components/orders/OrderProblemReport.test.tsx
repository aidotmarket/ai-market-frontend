// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OrderProblemReport, { problemDraftKey } from './OrderProblemReport';
import type { ProblemReport, ProblemReportReceipt } from '@/api/orderProblemReport';
import { clearProblemDraftsOnLogout } from '@/lib/order-problem-draft';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const receipt = (replies = true): ProblemReportReceipt => ({ ticket_number: 'T-2026-000123', received_at: '2026-12-23T21:20:51Z', replies_in_account: replies });
const failure = (status: number, detail?: string) => Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { detail } } });
// A failure the server or the network gave after the request left.
const afterDispatch = (error: unknown) => (_order: string, _report: ProblemReport, _id: string, onDispatch?: () => void) => {
  onDispatch?.(); return Promise.reject(error);
};
const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
afterEach(() => { cleanup(); window.sessionStorage.clear(); });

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
    expect(screen.getByRole('status').textContent).toBe('');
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
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(503, 'Report outcome unknown; send again with the same request ID')))
      .mockImplementationOnce(afterDispatch(failure(429, 'Too many support requests right now. Please try again later.')))
      .mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('The download did not work', 'Stopped at file 2 of 5');
    send();
    expect(await screen.findByText(/^We could not confirm that your report arrived\. Press Send again\. It will not be filed twice\./)).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2 of 5');
    expect((screen.getByRole('radio', { name: 'The download did not work' }) as HTMLInputElement).checked).toBe(true);
    send();
    expect(await screen.findByText(/too many reports were sent recently/)).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2 of 5');
    send();
    expect((await screen.findByRole('status')).textContent).toContain('T-2026-000123');
    expect(post).toHaveBeenCalledTimes(3);
    const ids = post.mock.calls.map(call => call[2]);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(UUID_V4);
  });

  it('uses a new request ID once the report was changed after a failure', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(429, 'Too many support requests right now. Please try again later.'))).mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'First words');
    send();
    expect(await screen.findByText(/too many reports were sent recently/)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First words, and more' } });
    send();
    await screen.findByText(/Your ticket number is/);
    expect(post.mock.calls[1][1]).toEqual({ category: 'other', description: 'First words, and more' });
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
  });

  it('uses a new request ID after the server says the ID belongs to a different report', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(409, 'This request ID was already used for a different report'))).mockResolvedValueOnce(receipt());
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
    render(<OrderProblemReport orderId="order-1" send={vi.fn(afterDispatch(failure(404, 'Not Found')))} />);
    fill('Something else', 'Text');
    send();
    const status = screen.getByRole('status');
    await vi.waitFor(() => expect(status.textContent).toBe('Reports cannot be sent from this page yet. Write to support@ai.market and include your order number.'));
    expect(within(status).getByRole('link', { name: 'support@ai.market' }).getAttribute('href')).toBe('mailto:support@ai.market');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Text');
  });

  it('has one status container before any message and moves focus to the receipt on success', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(receipt())} />);
    const region = screen.getByRole('region', { name: 'Report a problem' });
    const status = within(region).getByRole('status');
    expect(status.textContent).toBe('');
    fill('Something else', 'Text');
    screen.getByRole('button', { name: 'Send' }).focus();
    send();
    await vi.waitFor(() => expect(status.textContent).toContain('T-2026-000123'));
    expect(within(region).getAllByRole('status')).toEqual([status]);
    expect(document.activeElement).toBe(status.firstElementChild);
    expect(document.activeElement!.getAttribute('tabindex')).toBe('-1');
  });

  it('says outcome unknown, not "was not sent", for a time-out after the request left', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn(afterDispatch(timeout()))} />);
    fill('Something else', 'Text');
    send();
    const status = screen.getByRole('status');
    await vi.waitFor(() => expect(status.textContent).toMatch(/^We could not confirm that your report arrived/));
    expect(status.textContent).not.toMatch(/not sent/);
    expect(status.textContent).toContain('support@ai.market');
    expect(within(status).getByRole('link', { name: 'support@ai.market' }).getAttribute('href')).toBe('mailto:support@ai.market');
  });

  it('says "was not sent" for a failure before the request left', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockRejectedValue(new Error('Scoped session recovery in progress'))} />);
    fill('Something else', 'Text');
    send();
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('Your report was not sent. Press Send again.'));
  });

  it('after an unknown outcome, an edit first repeats the earlier report with its request ID and sends the edit only on the next press', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout()))
      .mockResolvedValueOnce(receipt()).mockResolvedValueOnce({ ...receipt(), ticket_number: 'T-2026-000124' });
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'x');
    send();
    await screen.findByText(/^We could not confirm/);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x.' } });
    send();
    await screen.findByText('Your earlier report arrived. Its ticket number is T-2026-000123. Your changes were not sent. Press Send to send them as a new report.');
    expect(post.mock.calls[1][1]).toEqual({ category: 'other', description: 'x' });
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('x.');
    send();
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toContain('Your ticket number is T-2026-000124.'));
    expect(post.mock.calls[2][1]).toEqual({ category: 'other', description: 'x.' });
    expect(post.mock.calls[2][2]).not.toBe(post.mock.calls[0][2]);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('keeps repeating the earlier request while its outcome stays unknown, and says so when another reason comes up', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout()))
      .mockImplementationOnce(afterDispatch(failure(503)))
      .mockImplementationOnce(afterDispatch(failure(403, 'CSRF_REQUIRED')));
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'x');
    send();
    await screen.findByText(/^We could not confirm/);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x.' } });
    send();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await screen.findByText(/^We could not confirm/);
    send();
    await screen.findByText(/sign-in changed/);
    expect(screen.getByRole('status').textContent).toContain('We still cannot tell whether your earlier attempt arrived.');
    expect(post.mock.calls.map(call => call[1].description)).toEqual(['x', 'x', 'x']);
    expect(new Set(post.mock.calls.map(call => call[2])).size).toBe(1);
  });

  it('restores a draft for the same account and order from sessionStorage only, and removes it on success', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout())).mockResolvedValueOnce(receipt());
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill('Something is wrong with the payment', 'Charged twice');
    send();
    await screen.findByText(/^We could not confirm/);
    view.unmount();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toContain('Charged twice');

    for (const [userId, orderId] of [['user-2', 'order-1'], ['user-1', 'order-2'], [undefined, 'order-1']] as const) {
      const other = render(<OrderProblemReport orderId={orderId} userId={userId} send={vi.fn()} />);
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
      other.unmount();
    }

    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect((screen.getByRole('radio', { name: 'Something is wrong with the payment' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Charged twice');
    send();
    await screen.findByText(/Your ticket number is/);
    // The restored report repeats the unconfirmed request ID, so a reload does not file twice.
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toBeNull();
  });

  it('stores the request ID as unknown when the send leaves, so a reload during the send repeats it', async () => {
    const hanging = vi.fn((_order: string, _report: ProblemReport, _id: string, onDispatch?: () => void) => {
      onDispatch?.(); return new Promise<ProblemReportReceipt>(() => {});
    });
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={hanging} />);
    fill('Something else', 'hello');
    send();
    await settle();
    const requestId = hanging.mock.calls[0][2];
    expect(JSON.parse(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))!)).toEqual({
      category: 'other', description: 'hello', pending: { report: { category: 'other', description: 'hello' }, requestId, unknown: true },
    });
    view.unmount();

    // The reloaded form repeats the same request, also when the text was edited first.
    const post = vi.fn().mockResolvedValueOnce(receipt()).mockResolvedValueOnce({ ...receipt(), ticket_number: 'T-2026-000124' });
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello again' } });
    send();
    await screen.findByText(/^Your earlier report arrived\. Its ticket number is T-2026-000123\./);
    expect(post.mock.calls[0][1]).toEqual({ category: 'other', description: 'hello' });
    expect(post.mock.calls[0][2]).toBe(requestId);
  });

  it('does not store a pending request before the send leaves', async () => {
    let reject!: (error: unknown) => void;
    const post = vi.fn(() => new Promise<ProblemReportReceipt>((_, fail) => { reject = fail; }));
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill('Something else', 'hello');
    send();
    await settle();
    expect(JSON.parse(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))!).pending).toBeNull();
    await act(async () => reject(new Error('Scoped session recovery in progress')));
    expect(JSON.parse(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))!).pending.unknown).toBe(false);
  });

  it('writes nothing back after an explicit sign-out, even from a send still in flight', async () => {
    let reject!: (error: unknown) => void;
    const post = vi.fn((_order: string, _report: ProblemReport, _id: string, onDispatch?: () => void) => {
      onDispatch?.(); return new Promise<ProblemReportReceipt>((_, fail) => { reject = fail; });
    });
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill('Something else', 'private words');
    send();
    await settle();
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toContain('private words');
    clearProblemDraftsOnLogout();
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toBeNull();
    await act(async () => reject(timeout()));
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'more private words' } });
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toBeNull();
    view.unmount();

    // A form mounted after the sign-out keeps a draft again.
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn()} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
    fill('Something else', 'new words');
    expect(window.sessionStorage.getItem(problemDraftKey('user-1', 'order-1'))).toContain('new words');
  });

  it('shows a validation message in red after "Your earlier report arrived"', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(timeout())).mockResolvedValueOnce(receipt());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill('Something else', 'x');
    send();
    await screen.findByText(/^We could not confirm/);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x.' } });
    send();
    const arrived = await screen.findByText(/^Your earlier report arrived\./);
    expect(arrived.className).toContain('text-gray-900');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' ' } });
    send();
    const message = screen.getByText('Write a few words about what happened.');
    expect(message.className).toContain('text-red-800');
    expect(message.className).not.toContain('text-gray-900');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('still works when sessionStorage throws', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn().mockResolvedValue(receipt())} />);
    fill('Something else', 'Text');
    send();
    await screen.findByText(/Your ticket number is/);
    get.mockRestore(); set.mockRestore();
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
