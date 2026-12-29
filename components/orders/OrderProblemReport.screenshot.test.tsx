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
const PROBLEM_UNKNOWN = 'We could not confirm that your report arrived. Press Send again. It will not be filed twice. If this keeps happening, write to support@ai.market.';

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

  it('a 422 still leaves unconfirmed an earlier attempt that carried a screenshot (a draft from a build with the setting on)', async () => {
    vi.stubEnv(FLAG, '');
    const report = { category: 'other', description: 'x' };
    window.sessionStorage.setItem(problemDraftKey('user-1', 'order-1'), JSON.stringify({ ...report,
      pending: { report, requestId: 'r-1', unknown: true, withShot: true }, screenshot: true }));
    const post = vi.fn(afterDispatch(failure(422, 'x')));
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    send();
    await settle();
    expect(post.mock.calls[0][2]).toBe('r-1');
    expect(statusText()).toBe('This attempt was not accepted, but your earlier attempt may still have arrived. Press Send again, or choose "Change my report" if you want to change it.');
    expect(JSON.parse(draftText()!).pending).toMatchObject({ requestId: 'r-1', unknown: true, withShot: true });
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
    expect(described).toEqual(['One PNG, JPEG or WebP image, up to 5 MB.',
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
    ['larger than 5 MiB', () => png(5 * MiB + 1), 'This file is larger than 5 MB. Choose a smaller screenshot.'],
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
    expect(screen.queryByText(/larger than 5 MB/)).toBeNull();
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
    too_large: 'Your screenshot was not added because it was still larger than 5 MB after we tried to make it smaller.',
    unsupported_type: 'Your screenshot was not added because it is not a PNG, JPEG or WebP image.',
    too_many_pixels: 'Your screenshot was not added because the image is too big. It can be at most 8,000 pixels wide or high and 16 million pixels in total.',
    animated: 'Your screenshot was not added because it is an animated image. Only still images can be added.',
    unreadable: 'Your screenshot was not added because the file seems to be damaged or incomplete.',
    busy: 'Your screenshot was not added because we were too busy to process it at that moment.',
    timeout: 'Your screenshot was not added because it took too long to process.',
    storage_unavailable: 'Your screenshot was not added because we could not save it at that moment.',
    already_received: 'An earlier attempt to send this report already included a screenshot. We could not confirm whether it was added.',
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
    expect(Array.from(status.querySelectorAll('p')).map(p => p.textContent)).toEqual([THANKS, lines[reason],
      reason === 'request_closed' ? 'If the picture matters, you can still reply to your ticket and describe what it shows.' : REPLY]);
    expect(status.textContent).not.toMatch(/not sent|failed|error|could not be saved/i);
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
    [413, 'Your report was not sent because the request is larger than 6 MiB.', 'Your report was not sent because it was larger than 6 MB. Choose a smaller screenshot (up to 5 MB) or remove it, then press Send again.'],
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

  it('a 413 without a file keeps the sentence of #568, with the setting off or on', async () => {
    for (const flag of ['', 'true']) {
      vi.stubEnv(FLAG, flag);
      render(<OrderProblemReport orderId="order-1" send={vi.fn(afterDispatch(failure(413, 'x')))} />);
      fill();
      send();
      await settle();
      expect(statusText()).toBe('Your report was not sent. Press Send again, or write to support@ai.market.');
      cleanup();
    }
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

  async function reloadAfterUnknown(withFile: boolean) {
    const first = vi.fn(afterDispatch(failure(503, 'Report outcome unknown; send again with the same request ID')));
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={first} />);
    fill();
    if (withFile) await choose(png());
    send();
    await settle();
    view.unmount();
    return first;
  }

  it('after a reload with an unknown outcome, Send again repeats the text with the same request ID and without a file', async () => {
    const first = await reloadAfterUnknown(true);
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    // Not beside the locked field, and the server may have the first picture.
    expect(screen.queryByText(/was not kept/)).toBeNull();
    expect(fileInput().getAttribute('aria-describedby')).not.toContain('shot-lost');
    send();
    await settle();
    expect(post.mock.calls[0]).toHaveLength(4);
    expect(post.mock.calls[0][2]).toBe(first.mock.calls[0][2]);
    // The first attempt carried a screenshot and this receipt says nothing about it.
    await waitFor(() => expect(statusText()).toBe(THANKS + 'We could not confirm whether your screenshot was added.' + REPLY));
  });

  it('after a reload, when replies cannot show in the account, the unconfirmed screenshot points to writing to us', async () => {
    await reloadAfterUnknown(true);
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn().mockResolvedValue(base(false))} />);
    send();
    await settle();
    expect(statusText()).toBe(THANKS + 'We can’t show replies in your account yet. Write to support@ai.market and quote T-2026-000123.'
      + 'We could not confirm whether your screenshot was added.' + WRITE);
  });

  it('after a reload, a receipt that does say what happened to the screenshot is shown as it is', async () => {
    await reloadAfterUnknown(true);
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'attached' } })} />);
    send();
    await settle();
    expect(statusText()).toBe(THANKS + 'Your screenshot was added.');
  });

  it('after a reload, says nothing about a screenshot when the first attempt had none', async () => {
    await reloadAfterUnknown(false);
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={vi.fn().mockResolvedValue(base())} />);
    send();
    await settle();
    expect(statusText()).toBe(THANKS);
    expect(within(screen.getByRole('region', { name: 'Report a problem' })).queryByText(/screenshot/)).toBeNull();
  });
});

describe('after an unknown outcome the screenshot is part of the report', () => {
  const lost = () => Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' });
  const UNKNOWN_WITH_SHOT = 'We could not confirm that your report arrived. Press Send again. It will not be filed twice. If this keeps happening, choose "Change my report", remove the screenshot and press Send. If that does not help, write to support@ai.market.';
  const NOTE = 'Your first report may already have arrived, so if you send a changed one we may get both. '
    + 'A screenshot sent with your first report may already be with us, and it cannot be replaced here. '
    + 'Choosing a screenshot now, or removing one, also counts as a change.';
  const NOTE_GONE = 'Your first report may already have arrived, so if you send a changed one we may get both. '
    + 'A screenshot sent with your first report may already be with us, and it cannot be replaced here. '
    + 'Your screenshot was not kept, so sending now counts as a change, with or without a new screenshot.';
  const NOTE_TEXT_ONLY = 'Your first report may already have arrived, so if you send a changed one we may get both. '
    + 'Choosing a screenshot now, or removing one, also counts as a change.';
  const SCREENSHOT_NOT_KEPT = 'Your screenshot was not kept, so choose it again if you want to add it.';
  // The server keeps the first image under a request ID and answers "attached"
  // for it on a retry, whatever file the retry carries.
  function server() {
    const first = new Map<string, Blob | undefined>();
    return vi.fn((_o: string, _r: ProblemReport, id: string, onDispatch?: () => void, file?: Blob) => {
      onDispatch?.();
      if (!first.has(id)) { first.set(id, file); return Promise.reject(lost()); }
      const kept = first.get(id);
      return Promise.resolve(kept ? { ...base(), screenshot: { status: 'attached' as const } } : file ? notAttached('already_received') : base());
    });
  }
  async function unknownWith(file: File, post: Mock) {
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    fill();
    await choose(file);
    send();
    await settle();
    expect(statusText()).toBe(UNKNOWN_WITH_SHOT);
  }
  const change = () => fireEvent.click(screen.getByRole('button', { name: 'Change my report' }));

  it('change, swap: a new request ID, and the note says the first screenshot may already be with us', async () => {
    const post = server();
    const a = png();
    await unknownWith(a, post);
    change();
    expect(screen.getByText(NOTE)).toBeTruthy();
    const b = png(4096, 'b.png');
    await choose(b);
    send();
    await settle();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][2]).toMatch(UUID_V4);
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
    expect(post.mock.calls[1][4]).toBe(b);
    // The new ID was unknown to the server, so this answer is "unknown" again, not "added" for A.
    expect(statusText()).toBe(UNKNOWN_WITH_SHOT);
    expect(statusText()).not.toContain('Your screenshot was added.');
  });

  it('change, remove: a new request ID and the JSON request', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockResolvedValueOnce(base());
    await unknownWith(png(), post);
    change();
    fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
    send();
    await settle();
    expect(post.mock.calls[1]).toHaveLength(4);
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
    expect(statusText()).toBe(THANKS);
  });

  it('change, then send it unchanged: the same request ID and the same file', async () => {
    const post = server();
    const a = png();
    await unknownWith(a, post);
    change();
    send();
    await settle();
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
    expect(post.mock.calls[1][4]).toBe(a);
    expect(statusText()).toBe(THANKS + 'Your screenshot was added.');
  });

  it('a swap under the old request ID never happens, so "Your screenshot was added." is never said for a swapped file', async () => {
    const post = server();
    await unknownWith(png(), post);
    change();
    for (let i = 0; i < 3; i++) {
      await choose(png(1000 + i, 'n' + i + '.png'));
      send();
      await settle();
      if (screen.queryByRole('button', { name: 'Change my report' })) change();
    }
    const seen = new Map<string, unknown>();
    for (const call of post.mock.calls) {
      if (seen.has(call[2])) expect(call[4]).toBe(seen.get(call[2]));
      seen.set(call[2], call[4]);
    }
    expect(statusText()).not.toContain('Your screenshot was added.');
  });

  it('reload, then choose a file: counts as changed, as the page cannot tell it is the same file', async () => {
    const first = vi.fn(afterDispatch(lost()));
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={first} />);
    fill();
    await choose(png());
    send();
    await settle();
    view.unmount();
    const post = vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    expect(screen.queryByText(/was not kept/)).toBeNull();
    change();
    expect(screen.getByText(NOTE_GONE)).toBeTruthy();
    expect(screen.queryByText(SCREENSHOT_NOT_KEPT)).toBeNull();
    const again = png();
    await choose(again);
    send();
    await settle();
    expect(post.mock.calls[0][2]).not.toBe(first.mock.calls[0][2]);
    expect(post.mock.calls[0][4]).toBe(again);
  });

  it('reload, change, send without a file: a new request ID, as the lost file is not certainly the one sent', async () => {
    const first = vi.fn(afterDispatch(lost()));
    const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={first} />);
    fill();
    await choose(png());
    send();
    await settle();
    view.unmount();
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
    change();
    expect(screen.getByText(NOTE_GONE)).toBeTruthy();
    send();
    await settle();
    expect(post.mock.calls[0]).toHaveLength(4);
    expect(post.mock.calls[0][2]).not.toBe(first.mock.calls[0][2]);
    expect(statusText()).toBe(THANKS);
  });

  // The cases where a reload used to drop the change: the old request ID
  // would bring back the first report with its picture.
  describe('a change made after "Change my report" survives a reload', () => {
    async function unlockedThenReload(edit: () => Promise<void> | void) {
      const post = server();
      const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      fill();
      await choose(png());
      send();
      await settle();
      expect(statusText()).toBe(UNKNOWN_WITH_SHOT);
      change();
      await edit();
      const stored = JSON.parse(draftText()!);
      expect(stored).toMatchObject({ unlocked: true, shotChanged: true, pending: { unknown: true, withShot: true } });
      for (const leak of [FILE_NAME, 'b.png', 'blob:', 'image/png']) expect(draftText()).not.toContain(leak);
      view.unmount();
      render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).matches(':disabled')).toBe(false);
      expect(screen.getByText(NOTE_GONE)).toBeTruthy();
      send();
      await settle();
      return post;
    }
    const expectNewId = (post: Mock) => {
      expect(post).toHaveBeenCalledTimes(2);
      expect(post.mock.calls[1]).toHaveLength(4);
      expect(post.mock.calls[1][1]).toEqual({ category: 'download', description: 'Stopped at file 2' });
      expect(post.mock.calls[1][2]).toMatch(UUID_V4);
      expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
      expect(statusText()).not.toContain('Your screenshot was added.');
    };

    it('remove, reload, send the unchanged text: a new request ID, without the first picture', async () => {
      expectNewId(await unlockedThenReload(() => { fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' })); }));
    });

    it('swap, reload, send: a new request ID', async () => {
      expectNewId(await unlockedThenReload(() => choose(png(4096, 'b.png'))));
    });

    it('text changed and changed back, reload, send: a new request ID', async () => {
      expectNewId(await unlockedThenReload(() => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 3' } });
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 2' } });
      }));
    });

    it('nothing changed, reload, send: a new request ID', async () => {
      expectNewId(await unlockedThenReload(() => undefined));
    });

    it('a second reload keeps it, and a further unknown outcome locks on the new report', async () => {
      const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockImplementationOnce(afterDispatch(lost())).mockResolvedValueOnce(base());
      const first = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      fill();
      await choose(png());
      send();
      await settle();
      change();
      fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
      first.unmount();
      const second = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      second.unmount();
      render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      send();
      await settle();
      const newId = post.mock.calls[1][2];
      expect(newId).not.toBe(post.mock.calls[0][2]);
      // The new attempt had no file: Send again repeats it under its own ID.
      expect(JSON.parse(draftText()!)).toEqual({ category: 'download', description: 'Stopped at file 2', unlocked: false,
        pending: { report: { category: 'download', description: 'Stopped at file 2' }, requestId: newId, unknown: true } });
      send();
      await settle();
      expect(post.mock.calls[2][2]).toBe(newId);
      expect(statusText()).toBe(THANKS);
    });
  });

  describe('the old request ID is kept when text and file are certainly those of the attempt, or the form stayed locked', () => {
    it('locked after a reload: Send again repeats under the old ID without the file', async () => {
      const post = server();
      const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      fill();
      await choose(png());
      send();
      await settle();
      view.unmount();
      expect(JSON.parse(draftText()!).shotChanged).toBeUndefined();
      render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      send();
      await settle();
      expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
      expect(post.mock.calls[1]).toHaveLength(4);
    });

    it.each([
      ['nothing changed', () => undefined],
      ['text changed and changed back', () => {
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 3' } });
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 2' } });
      }],
      ['a file chosen and removed', async () => {
        await choose(png());
        fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
      }],
    ])('first attempt without a file, change, %s, reload, send: the old ID', async (_name, edit) => {
      const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockResolvedValueOnce(base());
      const view = render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      fill();
      send();
      await settle();
      change();
      await edit();
      expect(JSON.parse(draftText()!).shotChanged).toBeUndefined();
      view.unmount();
      render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
      expect(screen.getByText(NOTE_TEXT_ONLY)).toBeTruthy();
      send();
      await settle();
      expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
      expect(post.mock.calls[1]).toHaveLength(4);
    });
  });

  it('without a screenshot in the first attempt the note does not claim one, but adding one is a change', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockResolvedValueOnce(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    send();
    await settle();
    expect(statusText()).toBe(PROBLEM_UNKNOWN);
    change();
    expect(screen.getByText('Your first report may already have arrived, so if you send a changed one we may get both. '
      + 'Choosing a screenshot now, or removing one, also counts as a change.')).toBeTruthy();
    await choose(png());
    send();
    await settle();
    expect(post.mock.calls[1][2]).not.toBe(post.mock.calls[0][2]);
  });

  it('when nothing was filed (a known outcome), swapping keeps the request ID as before', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(failure(413, 'x'))).mockResolvedValueOnce(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    await choose(png(5 * MiB));
    send();
    await settle();
    await choose(png());
    send();
    await settle();
    expect(post.mock.calls[1][2]).toBe(post.mock.calls[0][2]);
  });

  it('a 422 after an unknown attempt does not say "not sent" and keeps it unconfirmed', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockImplementationOnce(afterDispatch(failure(422, 'Unexpected or repeated form field')));
    await unknownWith(png(), post);
    send();
    await settle();
    expect(statusText()).toBe('This attempt was not accepted, but your earlier attempt may still have arrived. To send your report without the screenshot, choose "Change my report" and remove it.');
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
    expect(JSON.parse(draftText()!).pending).toMatchObject({ unknown: true, withShot: true });
  });

  it('a 422 after an unknown attempt without a file says the same without the screenshot part', async () => {
    const post = vi.fn().mockImplementationOnce(afterDispatch(lost())).mockImplementationOnce(afterDispatch(failure(422, 'x')));
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    send();
    await settle();
    send();
    await settle();
    expect(statusText()).toBe('This attempt was not accepted, but your earlier attempt may still have arrived. Press Send again, or choose "Change my report" if you want to change it.');
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
  });
});

describe('Send while the file is still being checked', () => {
  it('waits for the check and sends the file', async () => {
    const post = vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    const file = png();
    fireEvent.change(fileInput(), { target: { files: [file] } });
    send();
    await settle();
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post.mock.calls[0][4]).toBe(file);
  });

  it('sends nothing when the file is refused, and says why', async () => {
    const post = vi.fn().mockResolvedValue(base());
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    fireEvent.change(fileInput(), { target: { files: [new File([new Uint8Array([0x47, 0x49, 0x46, 0x38])], 'a.png', { type: 'image/png' })] } });
    send();
    await settle();
    await settle();
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByText('This file is not a PNG, JPEG or WebP image. Choose a different file.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('accepts a real PNG whose browser type is empty', async () => {
    const post = vi.fn().mockResolvedValue({ ...base(), screenshot: { status: 'attached' } });
    render(<OrderProblemReport orderId="order-1" send={post} />);
    fill();
    const bytes = new Uint8Array(64); bytes.set(PNG);
    const file = new File([bytes], 'shot', { type: '' });
    await choose(file);
    expect(fileInput().getAttribute('aria-invalid')).toBeNull();
    send();
    await settle();
    expect(post.mock.calls[0][4]).toBe(file);
  });
});

// Every way a send gets a new request ID, with the setting on and off. At the
// moment of the send a note must say so whenever an earlier report may have
// arrived; it depends on the draft, not on the setting. The last rows are the
// controls: unchanged text and file keep the ID.
describe('a note is visible whenever a send gets a new request ID', () => {
  const lost = () => Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' });
  const REPORT = { category: 'download', description: 'Stopped at file 2' };
  const MAY = 'Your first report may already have arrived, so if you send a changed one we may get both.';
  const SHOT_MAY = 'A screenshot sent with your first report may already be with us, and it cannot be replaced here.';
  const CHANGE = 'Choosing a screenshot now, or removing one, also counts as a change.';
  const GONE_ON = 'Your screenshot was not kept, so sending now counts as a change, with or without a new screenshot.';
  const GONE_OFF = 'The screenshot from your first report was not kept, so sending now counts as a change. We may get both reports.';
  const CHANGED_409 = 'Your report was not sent because it changed after an earlier attempt. Press Send again to send it as it is now.';
  const change = () => fireEvent.click(screen.getByRole('button', { name: 'Change my report' }));
  const remove = () => fireEvent.click(screen.getByRole('button', { name: 'Remove screenshot' }));
  const edit = () => fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Stopped at file 3' } });
  const seed = (draft: object) => window.sessionStorage.setItem(problemDraftKey('user-1', 'order-1'), JSON.stringify(draft));
  const pendingShot = { report: REPORT, requestId: 'r-1', unknown: true, withShot: true };
  // Returns the request ID and report of the attempt before the send under test, if any.
  type Before = { id: string; report: object } | null;
  const mount = (post: Mock) => render(<OrderProblemReport orderId="order-1" userId="user-1" send={post} />);
  const previous = (post: Mock): Before => ({ id: post.mock.calls[0][2], report: post.mock.calls[0][1] });
  async function unknownFirst(post: Mock, withFile: boolean) {
    post.mockImplementationOnce(afterDispatch(lost()));
    mount(post);
    fill();
    if (withFile) await choose(png());
    send();
    await settle();
    change();
    return previous(post);
  }
  async function reloadAfterUnknownWithFile(post: Mock, unlockFirst: boolean) {
    post.mockImplementationOnce(afterDispatch(lost()));
    const view = mount(post);
    fill();
    await choose(png());
    send();
    await settle();
    if (unlockFirst) change();
    view.unmount();
    mount(post);
    if (!unlockFirst) change();
    return previous(post);
  }

  type Row = [name: string, setting: 'on' | 'off', arrange: (post: Mock) => Promise<Before>, note: string | null, newId: boolean];
  const rows: Row[] = [];
  for (const setting of ['on', 'off'] as const) {
    const on = setting === 'on';
    rows.push(
      ['first send: no earlier attempt, nothing to note', setting, async post => { mount(post); fill(); return null; }, null, true],
      ['nothing filed (422), text changed: nothing may have arrived', setting, async post => {
        post.mockImplementationOnce(afterDispatch(failure(422, 'x')));
        mount(post); fill(); send(); await settle(); edit();
        return previous(post);
      }, null, true],
      ['unknown outcome, Change my report, text changed', setting, async post => {
        const before = await unknownFirst(post, false); edit(); return before;
      }, on ? MAY + ' ' + CHANGE : MAY, true],
      ['409 "changed", Send again with the text unchanged', setting, async post => {
        post.mockImplementationOnce(afterDispatch(failure(409, 'x')));
        mount(post); fill(); send(); await settle();
        return previous(post);
      }, CHANGED_409, true],
      ['draft from the setting on: locked with a screenshot, Change my report, text unchanged', setting, async post => {
        seed({ ...REPORT, pending: pendingShot, screenshot: true });
        mount(post); change();
        return { id: 'r-1', report: REPORT };
      }, on ? [MAY, SHOT_MAY, GONE_ON].join(' ') : MAY + ' ' + GONE_OFF, true],
      ['draft from the setting on: unlocked after an attempt with a screenshot, text unchanged', setting, async post => {
        seed({ ...REPORT, pending: pendingShot, unlocked: true, screenshot: true, shotChanged: true });
        mount(post);
        return { id: 'r-1', report: REPORT };
      }, on ? [MAY, SHOT_MAY, GONE_ON].join(' ') : MAY + ' ' + GONE_OFF, true],
      // Controls: nothing makes the ID new.
      ['control: unknown outcome without a screenshot, Change my report, text unchanged', setting, post => unknownFirst(post, false),
        on ? MAY + ' ' + CHANGE : MAY, false],
    );
  }
  rows.push(
    ['unknown outcome without a file, Change my report, a file chosen', 'on', async post => {
      const before = await unknownFirst(post, false); await choose(png()); return before;
    }, MAY + ' ' + CHANGE, true],
    ['unknown outcome with a file, Change my report, file removed', 'on', async post => {
      const before = await unknownFirst(post, true); remove(); return before;
    }, [MAY, SHOT_MAY, CHANGE].join(' '), true],
    ['unknown outcome with a file, Change my report, file swapped', 'on', async post => {
      const before = await unknownFirst(post, true); await choose(png(4096, 'b.png')); return before;
    }, [MAY, SHOT_MAY, CHANGE].join(' '), true],
    ['unknown outcome with a file, reload, Change my report, text unchanged', 'on', post => reloadAfterUnknownWithFile(post, false),
      [MAY, SHOT_MAY, GONE_ON].join(' '), true],
    ['unknown outcome with a file, Change my report, reload, text unchanged', 'on', post => reloadAfterUnknownWithFile(post, true),
      [MAY, SHOT_MAY, GONE_ON].join(' '), true],
    ['control: unknown outcome with a file, Change my report, text and file unchanged', 'on', post => unknownFirst(post, true),
      [MAY, SHOT_MAY, CHANGE].join(' '), false],
  );
  it.each(rows)('%s (setting %s)', async (name, setting, arrange, note, newId) => {
    vi.stubEnv(FLAG, setting === 'on' ? 'true' : 'false');
    const post = vi.fn().mockResolvedValue(base());
    const before = await arrange(post);
    if (setting === 'off') expect(document.querySelector('input[type="file"]')).toBeNull();
    // The moment of the send: the note is on screen.
    if (note) {
      expect(screen.getByText(note)).toBeTruthy();
      if (setting === 'off') expect(note).not.toMatch(/choos/i);
    } else expect(screen.queryByText(/may already have arrived|counts as a change/)).toBeNull();
    const calls = post.mock.calls.length;
    send();
    await settle();
    expect(post).toHaveBeenCalledTimes(calls + 1);
    const [, report, id] = post.mock.calls[calls];
    if (newId) expect(id).toMatch(UUID_V4);
    if (before) expect(id === before.id).toBe(!newId);
    if (before && /unchanged|409/.test(name)) expect(report).toEqual(before.report);
  });
});
