// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import OrderProblemReport, { problemDraftKey } from './OrderProblemReport';
import { SCREENSHOT_REASONS, type ProblemReport, type ScreenshotReason } from '@/api/orderProblemReport';

const FLAG = 'NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MiB = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const FILE_NAME = 'secret-invoice-4111.png';
const png = (size = 2048, name = FILE_NAME) => { const bytes = new Uint8Array(size); bytes.set(PNG); return new File([bytes], name, { type: 'image/png' }); };
const base = (replies = true) => ({ ticket_number: 'T-2026-000123', received_at: '2026-12-24T10:00:00+00:00', replies_in_account: replies });
const notAttached = (reason: ScreenshotReason | null, replies = true) => ({ ...base(replies), screenshot: { status: 'not_attached' as const, reason } });
const failure = (status: number, detail?: string) => Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status, data: { detail } } });
const afterDispatch = (error: unknown) => (_o: string, _r: ProblemReport, _id: string, onDispatch?: () => void) => { onDispatch?.(); return Promise.reject(error); };
const THANKS = 'Thanks — we’ve got it. Your ticket number is T-2026-000123.';
const REPLY = 'If the picture matters, reply to your ticket and describe what it shows.';
const WRITE = 'If the picture matters, describe what it shows when you write to us.';

let created: string[];
let revoked: string[];
beforeEach(() => {
  vi.stubEnv(FLAG, 'true');
  created = []; revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { const url = 'blob:preview-' + (created.length + 1); created.push(url); return url; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url); });
});
afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const fileInput = () => screen.getByLabelText('Add a screenshot (optional)') as HTMLInputElement;
function fill(text = 'Stopped at file 2') {
  fireEvent.click(screen.getByRole('radio', { name: 'The download did not work' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tell us what happened' }), { target: { value: text } });
}
async function choose(file: File) {
  fireEvent.change(fileInput(), { target: { files: [file] } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
const send = () => fireEvent.click(screen.getByRole('button', { name: /^Send( again)?$/ }));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const draftText = (userId = 'user-1', orderId = 'order-1') => window.sessionStorage.getItem(problemDraftKey(userId, orderId));
const statusText = () => screen.getByRole('status').textContent;

describe('screenshot setting off (the default)', () => {
  it.each(['', 'false', '1'])('%j: no file field, and the send and draft are those of #568', async flag => {
    vi.stubEnv(FLAG, flag);
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByText(/screenshot/i)).toBeNull();
    expect(screen.queryByText('Please hide card numbers and passwords.')).toBeNull();
    fill();
    expect(JSON.parse(draftText()!)).toEqual({ category: 'download', description: 'Stopped at file 2', pending: null, unlocked: false });
    send();
    await settle();
    expect(post.mock.calls[0]).toHaveLength(4);
    expect(statusText()).toBe(THANKS);
  });

  it('ignores a draft flag from an earlier build with the setting on', () => {
    vi.stubEnv(FLAG, '');
    window.sessionStorage.setItem(problemDraftKey('user-1', 'order-1'), JSON.stringify({ category: 'other', description: 'x', pending: null, screenshot: true }));
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn()} />);
    expect(screen.queryByText(/screenshot/i)).toBeNull();
  });
});

describe('screenshot field (setting on)', () => {
  it('is an optional, labelled file field for PNG, JPEG and WebP, described by the limits and the privacy line', () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    const input = fileInput();
    expect(input.type).toBe('file');
    expect(input.multiple).toBe(false);
    expect(input.required).toBe(false);
    expect(input.accept).toBe('image/png,image/jpeg,image/webp');
    const described = input.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent);
    expect(described).toEqual(['One PNG, JPEG or WebP image, up to 5 MiB.',
      'Please hide card numbers and passwords. Privacy Notice (opens in a new tab)', '']);
    const link = screen.getByRole('link', { name: 'Privacy Notice (opens in a new tab)' });
    expect(link.getAttribute('href')).toBe('/legal/privacy#support-screenshots');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove screenshot' })).toBeNull();
  });

  it('shows a small preview from a local blob URL, and Remove releases it and returns focus to the field', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    await choose(png());
    const preview = screen.getByRole('img', { name: 'Preview of your screenshot' }) as HTMLImageElement;
    expect(preview.getAttribute('src')).toBe('blob:preview-1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
    expect(revoked).toEqual(['blob:preview-1']);
    expect(screen.queryByRole('img')).toBeNull();
    expect(fileInput().value).toBe('');
    expect(document.activeElement).toBe(fileInput());
  });

  it('releases the old preview when another file is chosen, and the last one when the form goes away', async () => {
    const view = render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    await choose(png());
    await choose(png(4096, 'b.png'));
    expect(revoked).toEqual(['blob:preview-1']);
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:preview-2');
    view.unmount();
    expect(revoked).toEqual(['blob:preview-1', 'blob:preview-2']);
  });

  it.each([
    ['larger than 5 MiB', () => png(5 * MiB + 1), 'This file is larger than 5 MiB. Choose a smaller screenshot.'],
    ['empty', () => new File([], 'a.png', { type: 'image/png' }), 'This file is empty. Choose a different file.'],
    ['a GIF', () => new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], 'a.gif', { type: 'image/gif' }), 'This file is not a PNG, JPEG or WebP image. Choose a different file.'],
    ['a GIF named .png', () => new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], 'a.png', { type: 'image/png' }), 'This file is not a PNG, JPEG or WebP image. Choose a different file.'],
  ])('refuses a file that is %s before sending, says why, and sends without it', async (_name, make, text) => {
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    await choose(make());
    const input = fileInput();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const problem = document.getElementById(input.getAttribute('aria-describedby')!.split(' ')[2])!;
    expect(problem.textContent).toBe(text);
    expect(problem.getAttribute('aria-live')).toBe('polite');
    expect(input.value).toBe('');
    expect(screen.queryByRole('img')).toBeNull();
    expect(created).toEqual([]);
    fill();
    send();
    await settle();
    expect(post.mock.calls[0]).toHaveLength(4);
  });

  it('accepts a PNG of exactly 5 MiB', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    await choose(png(5 * MiB));
    expect(screen.getByRole('img', { name: 'Preview of your screenshot' })).toBeTruthy();
    expect(fileInput().getAttribute('aria-invalid')).toBeNull();
  });

  it('a good file after a refused one clears the message', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    await choose(png(5 * MiB + 1));
    await choose(png());
    expect(fileInput().getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByText(/larger than 5 MiB/)).toBeNull();
  });

  it('sends the chosen file with the text and a fresh request ID, then releases the preview', async () => {
    const post = vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill();
    const file = png();
    await choose(file);
    send();
    await settle();
    expect(post).toHaveBeenCalledOnce();
    const [order, report, id, onDispatch, sent] = post.mock.calls[0];
    expect([order, report]).toEqual(['order-1', { category: 'download', description: 'Stopped at file 2' }]);
    expect(id).toMatch(UUID_V4);
    expect(typeof onDispatch).toBe('function');
    expect(sent).toBe(file);
    expect(statusText()).toBe(THANKS + 'Your screenshot was added.');
    expect(revoked).toEqual(['blob:preview-1']);
    expect(draftText()).toBeNull();
  });

  it('can be used by keyboard: the field and Remove are in the tab order and not hidden', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn()} />);
    await choose(png());
    for (const element of [fileInput(), screen.getByRole('button', { name: 'Remove screenshot' })]) {
      expect(element.tabIndex).toBe(0);
      expect(element.getAttribute('aria-hidden')).toBeNull();
    }
  });
});

describe('answer when the screenshot was not added (the report is filed in every 201)', () => {
  const lines: Record<ScreenshotReason, string> = {
    unavailable: 'Your screenshot was not added because screenshots cannot be added right now.',
    account_not_ready: 'Your screenshot was not added because your account is not fully set up yet, so you would not be able to see or delete it.',
    too_large: 'Your screenshot was not added because it was still larger than 5 MiB after we tried to make it smaller.',
    unsupported_type: 'Your screenshot was not added because it is not a PNG, JPEG or WebP image.',
    too_many_pixels: 'Your screenshot was not added because the image is too big. It can be at most 8,000 pixels wide or high and 16 million pixels in total.',
    animated: 'Your screenshot was not added because it is an animated image. Only still images can be added.',
    unreadable: 'Your screenshot was not added because the file seems to be damaged or incomplete.',
    busy: 'Your screenshot was not added because we were too busy to process it at that moment.',
    timeout: 'Your screenshot was not added because it took too long to process.',
    storage_unavailable: 'Your screenshot was not added because our file storage was not available at that moment.',
    already_received: 'Your screenshot was not added because an earlier attempt to send this report already included a screenshot that could not be saved.',
    request_closed: 'Your screenshot was not added because this request is already closed.',
    too_many_attempts: 'Your screenshot was not added because too many screenshots were tried in the last hour.',
  };
  it('has a line for every reason code', () => { expect(Object.keys(lines).sort()).toEqual([...SCREENSHOT_REASONS].sort()); });

  it.each(SCREENSHOT_REASONS.map(reason => [reason]))('%s: says the report number was received, why the picture was not added, and what to do', async reason => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(notAttached(reason))} />);
    fill();
    await choose(png());
    send();
    await settle();
    const status = screen.getByRole('status');
    expect(Array.from(status.querySelectorAll('p')).map(p => p.textContent)).toEqual([THANKS, lines[reason], REPLY]);
    expect(status.textContent).not.toMatch(/not sent|failed|error/i);
    expect(document.activeElement).toBe(status.firstElementChild);
  });

  it('when replies cannot show in the account, points to writing to support instead of replying', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(notAttached('account_not_ready', false))} />);
    fill();
    await choose(png());
    send();
    await settle();
    expect(Array.from(screen.getByRole('status').querySelectorAll('p')).map(p => p.textContent)).toEqual([THANKS,
      'We can’t show replies in your account yet. Write to support@ai.market and quote T-2026-000123.', lines.account_not_ready, WRITE]);
  });

  it('a code this page does not know still says the picture was not added', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue(notAttached(null))} />);
    fill();
    await choose(png());
    send();
    await settle();
    expect(statusText()).toBe(THANKS + 'Your screenshot was not added.' + REPLY);
  });

  it('an answer that does not say what happened to the picture says so, without claiming either way', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'unconfirmed' } })} />);
    fill();
    await choose(png());
    send();
    await settle();
    expect(statusText()).toBe(THANKS + 'We could not confirm whether your screenshot was added.' + REPLY);
  });
});

describe('nothing filed: 413 and 422 keep the text and the file', () => {
  it.each([
    [413, 'Your report was not sent because the request is larger than 6 MiB.', 'Your report was not sent because it was larger than 6 MiB. Choose a smaller screenshot (up to 5 MiB) or remove it, then press Send again.'],
    [422, 'Unexpected or repeated form field', 'Your report was not sent because something in it was not accepted. Check the text, or remove the screenshot, then press Send again.'],
  ])('%i: says it was not sent and keeps text, choice and file', async (status, detail, text) => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(status, detail))).mockResolvedValueOnce({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    const file = png();
    await choose(file);
    send();
    await settle();
    expect(statusText()).toBe(text);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2');
    expect((screen.getByRole('radio', { name: 'The download did not work' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('img', { name: 'Preview of your screenshot' }).getAttribute('src')).toBe('blob:preview-1');
    expect(revoked).toEqual([]);
    send();
    await settle();
    expect(post.mock.calls[1][4]).toBe(file);
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
  });

  it('a 422 without a file keeps the sentence of #568', async () => {
    render(<OrderProblemReport orderId="order-1" send={vi.fn(afterDispatch(failure(422, 'x')))} />);
    fill();
    send();
    await settle();
    expect(statusText()).toBe('Your report was not sent because something in it was not accepted. Check the text, then press Send again.');
  });
});

describe('request ID with a screenshot', () => {
  it('a retry after an unknown outcome sends the same text, the same file and the same request ID', async () => {
    const post: Mock = vi.fn()
      .mockImplementationOnce(afterDispatch(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' })))
      .mockImplementationOnce(afterDispatch(failure(503, 'Report outcome unknown; send again with the same request ID')))
      .mockResolvedValueOnce({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    const file = png();
    await choose(file);
    send();
    await settle();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
    // Locked on what was sent: the file cannot be swapped or removed meanwhile.
    expect(fileInput().matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Remove screenshot' }).matches(':disabled')).toBe(true);
    send();
    await settle();
    send();
    await settle();
    expect(post).toHaveBeenCalledTimes(3);
    expect(new Set(post.mock.calls.map(call => call[2])).size).toBe(1);
    expect(post.mock.calls.every(call => call[4] === file)).toBe(true);
    expect(statusText()).toBe(THANKS + 'Your screenshot was added.');
  });

  it('removing or swapping the file alone keeps the request ID: the server keeps one report and at most one image', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(413, 'x'))).mockResolvedValueOnce(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    await choose(png(5 * MiB));
    send();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
    send();
    await settle();
    expect(post.mock.calls[1]).toHaveLength(4);
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
  });

  it('a changed text gets a new request ID, as in #568', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(413, 'x'))).mockResolvedValueOnce(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    await choose(png());
    send();
    await settle();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 3' } });
    send();
    await settle();
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
  });
});

describe('the file never leaves memory', () => {
  it('stores only that a file was chosen: no name, bytes, type, size or URL in session or local storage, and nothing logged', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => vi.spyOn(console, name));
    const post = vi.fn(afterDispatch(failure(401, 'Token has expired')));
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill();
    await choose(png());
    expect(JSON.parse(draftText()!)).toEqual({ category: 'download', description: 'Stopped at file 2', pending: null, unlocked: false, screenshot: true });
    send();
    await settle();
    const stored = JSON.stringify({ ...window.sessionStorage });
    for (const leak of [FILE_NAME, 'secret', 'image/png', 'blob:', '2048', 'PNG']) expect(stored).not.toContain(leak);
    expect(window.localStorage.length).toBe(0);
    logs.forEach(spy => expect(spy).not.toHaveBeenCalled());
  });
});

describe('after signing in again', () => {
  async function signedOutWithFile() {
    const post = vi.fn(afterDispatch(failure(401, 'Token has expired')));
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill();
    await choose(png());
    send();
    await settle();
    expect(statusText()).toMatch(/signed out/);
    view.unmount();
    return post;
  }

  it('the text comes back, the file does not, and one short sentence says so', async () => {
    await signedOutWithFile();
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2');
    expect(screen.queryByRole('img')).toBeNull();
    const note = screen.getByText('Your screenshot was not kept, so choose it again if you want to add it.');
    expect(fileInput().getAttribute('aria-describedby')!.split(' ')).toContain(note.id);
    await choose(png());
    expect(screen.queryByText(/was not kept/)).toBeNull();
  });

  it('says nothing about a screenshot when none had been chosen', async () => {
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn(afterDispatch(failure(401)))} />);
    fill();
    send();
    await settle();
    view.unmount();
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn()} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Stopped at file 2');
    expect(screen.queryByText(/was not kept/)).toBeNull();
  });

  it('after a reload with an unknown outcome, Send again repeats the text with the same request ID and without a file', async () => {
    const first = vi.fn(afterDispatch(failure(503, 'Report outcome unknown; send again with the same request ID')));
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={first} />);
    fill();
    await choose(png());
    send();
    await settle();
    view.unmount();
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect(screen.getByText('Your screenshot was not kept, so choose it again if you want to add it.')).toBeTruthy();
    send();
    await settle();
    expect(post.mock.calls[0]).toHaveLength(4);
    expect(post.mock.calls[0][2]).toBe(first.mock.calls[0][2]);
    await waitFor(() => expect(statusText()).toBe(THANKS));
    expect(within(screen.getByRole('region', { name: 'Report a problem' })).queryByText(/screenshot/)).toBeNull();
  });
});
