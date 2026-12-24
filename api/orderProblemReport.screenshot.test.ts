// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mutation = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('./session-mutation', () => ({ postSessionMutation: mutation.post }));
import {
  PROBLEM_REPORT_FAILURE_TEXT, REJECTED_AFTER_UNKNOWN, REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT, REJECTED_WITH_SCREENSHOT,
  SCREENSHOT_ALREADY_RECEIVED, SCREENSHOT_MAX_BYTES, SCREENSHOT_PROBLEM_TEXT, SCREENSHOT_REASONS, SCREENSHOT_REASON_TEXT,
  SETTLES_UNKNOWN, UNKNOWN_OUTCOME_WITH_SCREENSHOT, problemReportFailure, problemReportUploadReceipt, screenshotNotAddedLine,
  screenshotProblem, sendProblemReport, supportScreenshotsEnabled,
} from './orderProblemReport';

const receipt = { ticket_number: 'T-2026-000123', received_at: '2026-12-24T10:00:00+00:00', replies_in_account: true };
const MiB = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
function image(head: number[], size: number, type: string, name = 'my-bank-statement.png') {
  const bytes = new Uint8Array(size);
  bytes.set(head.slice(0, size));
  return new File([bytes], name, { type });
}
beforeEach(() => { mutation.post.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('screenshot setting', () => {
  it.each([[undefined, false], ['', false], ['false', false], ['1', false], ['TRUE', false], ['true', true]])(
    'NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED=%j is %s', (value, on) => {
      vi.stubEnv('NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED', value as string);
      expect(supportScreenshotsEnabled()).toBe(on);
    });
});

describe('screenshotProblem (checked in the browser before sending)', () => {
  it.each([
    ['PNG', PNG, 'image/png'], ['JPEG', JPEG, 'image/jpeg'], ['WebP', WEBP, 'image/webp'],
  ])('accepts a %s of exactly 5 MiB and refuses one byte more', async (_name, head, type) => {
    expect(SCREENSHOT_MAX_BYTES).toBe(5 * MiB);
    expect(await screenshotProblem(image(head, 5 * MiB, type))).toBeNull();
    expect(await screenshotProblem(image(head, 5 * MiB + 1, type))).toBe('too_large');
    expect(await screenshotProblem(image(head, 100, type))).toBeNull();
  });
  it('refuses an empty file', async () => {
    expect(await screenshotProblem(new File([], 'a.png', { type: 'image/png' }))).toBe('empty');
  });
  it.each([
    ['a GIF', GIF, 'image/gif'],
    ['an SVG', [0x3c, 0x73, 0x76, 0x67], 'image/svg+xml'],
    ['a PDF', [0x25, 0x50, 0x44, 0x46], 'application/pdf'],
    ['a GIF named .png', GIF, 'image/png'],
    ['text named .jpg', [0x68, 0x69], 'image/jpeg'],
    ['a RIFF file that is not WebP', [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20], 'image/webp'],
  ])('refuses %s', async (_name, head, type) => {
    expect(await screenshotProblem(image(head, 64, type))).toBe('wrong_type');
  });
  it.each([
    ['a PNG without a browser type', PNG, ''], ['a JPEG reported as octet-stream', JPEG, 'application/octet-stream'],
    ['a WebP reported as PNG', WEBP, 'image/png'], ['a PNG reported as image/x-png', PNG, 'image/x-png'],
  ])('accepts %s: only the first bytes decide, as on the server', async (_name, head, type) => {
    expect(await screenshotProblem(image(head, 64, type, 'shot'))).toBeNull();
  });
  it('checks the size before reading any bytes', async () => {
    const file = image(PNG, 5 * MiB + 1, 'image/png');
    const slice = vi.spyOn(file, 'slice');
    expect(await screenshotProblem(file)).toBe('too_large');
    expect(slice).not.toHaveBeenCalled();
  });
  it('gives each refusal a plain sentence', () => {
    expect(SCREENSHOT_PROBLEM_TEXT).toEqual({
      empty: 'This file is empty. Choose a different file.',
      too_large: 'This file is larger than 5 MB. Choose a smaller screenshot.',
      wrong_type: 'This file is not a PNG, JPEG or WebP image. Choose a different file.',
    });
  });
});

describe('sendProblemReport with a screenshot', () => {
  it('without a file sends the JSON request of #568, byte for byte', async () => {
    mutation.post.mockResolvedValue(receipt);
    const result = await sendProblemReport('order-1', { category: 'payment', description: 'Charged "twice"' }, 'request-1');
    expect(result).toEqual(receipt);
    expect(mutation.post.mock.calls[0]).toHaveLength(6);
    const [path, body, admission, refresh, dispatch, options] = mutation.post.mock.calls[0];
    expect(path).toBe('/orders/order-1/problem-reports');
    expect(body).not.toBeInstanceOf(FormData);
    expect(JSON.stringify(body)).toBe('{"category":"payment","description":"Charged \\"twice\\"","request_id":"request-1"}');
    expect([admission, refresh, dispatch]).toEqual([undefined, undefined, undefined]);
    expect(options).toEqual({ timeout: 30000 });
  });

  it('with a file sends multipart: the three fields, then one file part under a neutral name', async () => {
    mutation.post.mockResolvedValue({ ...receipt, screenshot: { status: 'attached', attachment_id: 'a1', reason: null } });
    const onDispatch = vi.fn();
    const file = image(PNG, 1000, 'image/png');
    const result = await sendProblemReport('order 1/x', { category: 'download', description: 'It stopped' }, 'request-1', onDispatch, file);
    expect(result).toEqual({ ...receipt, screenshot: { status: 'attached' } });
    const [path, body, admission, refresh, dispatch, options] = mutation.post.mock.calls[0];
    expect(path).toBe('/orders/order%201%2Fx/problem-reports');
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(Array.from(form.keys())).toEqual(['category', 'description', 'request_id', 'screenshot']);
    expect([form.get('category'), form.get('description'), form.get('request_id')]).toEqual(['download', 'It stopped', 'request-1']);
    const part = form.get('screenshot') as File;
    expect(part.size).toBe(1000);
    expect(part.type).toBe('image/png');
    expect(part.name).toBe('screenshot'); // the customer's own file name is not sent
    expect([admission, refresh]).toEqual([undefined, undefined]);
    expect(dispatch).toBe(onDispatch);
    expect(options).toEqual({ timeout: 60000 });
  });

  it('never logs the file', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => {}));
    mutation.post.mockRejectedValueOnce(Object.assign(new Error('Request failed'), { response: { status: 413, data: { detail: 'x' } } }));
    await expect(sendProblemReport('o', { category: 'other', description: 'x' }, 'r', undefined, image(PNG, 10, 'image/png'))).rejects.toThrow();
    spies.forEach(spy => { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); });
  });
});

describe('problemReportUploadReceipt', () => {
  it.each(SCREENSHOT_REASONS.map(reason => [reason]))('keeps the reason code %s', reason => {
    expect(problemReportUploadReceipt({ ...receipt, screenshot: { status: 'not_attached', attachment_id: null, reason } }))
      .toEqual({ ...receipt, screenshot: { status: 'not_attached', reason } });
  });
  it('knows every code of backend #1696, including the two its description leaves out', () => {
    expect([...SCREENSHOT_REASONS].sort()).toEqual(['account_not_ready', 'already_received', 'animated', 'busy', 'request_closed',
      'storage_unavailable', 'timeout', 'too_large', 'too_many_attempts', 'too_many_pixels', 'unavailable', 'unreadable',
      'unsupported_type']);
  });
  it('treats a code it does not know as not added without a reason', () => {
    expect(problemReportUploadReceipt({ ...receipt, screenshot: { status: 'not_attached', reason: 'new_code' } }).screenshot)
      .toEqual({ status: 'not_attached', reason: null });
  });
  it.each([undefined, null, {}, { status: 'maybe' }, 'attached'])('a filed report with screenshot %j is still filed; the screenshot is unconfirmed', shot => {
    expect(problemReportUploadReceipt({ ...receipt, screenshot: shot })).toEqual({ ...receipt, screenshot: { status: 'unconfirmed' } });
  });
  it('refuses a malformed report receipt as before', () => {
    expect(() => problemReportUploadReceipt({ screenshot: { status: 'attached' } })).toThrow('Invalid report receipt');
  });
  it('drops the attachment ID: the page has nowhere to use it', () => {
    expect(problemReportUploadReceipt({ ...receipt, screenshot: { status: 'attached', attachment_id: 'a1' } }).screenshot).toEqual({ status: 'attached' });
  });
});

describe('screenshot reason texts', () => {
  it('has a plain sentence ending for every code and promises no reply time or other way to send the picture', () => {
    for (const reason of SCREENSHOT_REASONS.filter(code => code !== 'already_received')) {
      const text = SCREENSHOT_REASON_TEXT[reason as Exclude<typeof reason, 'already_received'>];
      expect(text).toMatch(/^[a-z].*\.$/);
      expect(text).not.toMatch(/\b(days?|minutes?|soon|within|we will|we’ll|email|reply|send it|attach)\b/i);
    }
  });
  it('already_received claims neither that the earlier screenshot was added nor that it was not', () => {
    expect(SCREENSHOT_ALREADY_RECEIVED).toBe('An earlier attempt to send this report already included a screenshot. We could not confirm whether it was added.');
    expect(screenshotNotAddedLine('already_received')).toBe(SCREENSHOT_ALREADY_RECEIVED);
    expect(SCREENSHOT_ALREADY_RECEIVED).not.toMatch(/could not be saved|was not added|not saved/);
  });
  it('storage_unavailable does not blame file storage alone', () => {
    expect(SCREENSHOT_REASON_TEXT.storage_unavailable).toBe('we could not save it at that moment.');
  });
  it('writes MB for customers, never MiB', () => {
    const texts = [...Object.values(SCREENSHOT_PROBLEM_TEXT), ...Object.values(SCREENSHOT_REASON_TEXT), ...Object.values(PROBLEM_REPORT_FAILURE_TEXT)];
    for (const text of texts) expect(text).not.toMatch(/MiB/);
  });
  it('matches the server limits in code (16 million pixels, 8,000 per side), not the 40 MP in the PR description', () => {
    expect(SCREENSHOT_REASON_TEXT.too_many_pixels).toBe('the image is too big. It can be at most 8,000 pixels wide or high and 16 million pixels in total.');
  });
});

describe('413 and 422: nothing was filed', () => {
  const response = (status: number, detail?: unknown) => ({ isAxiosError: true, response: { status, data: { detail } } });
  it('sorts 413 as too large, with a sentence that says it was not sent', () => {
    expect(problemReportFailure(response(413, 'Your report was not sent because the request is larger than 6 MiB. …'), true)).toBe('too_large');
    expect(PROBLEM_REPORT_FAILURE_TEXT.too_large).toBe('Your report was not sent because it was larger than 6 MB. Choose a smaller screenshot (up to 5 MB) or remove it, then press Send again.');
  });
  it('keeps 422 as rejected, with a screenshot sentence for multipart', () => {
    expect(problemReportFailure(response(422, 'Unexpected or repeated form field'), true)).toBe('rejected');
    expect(REJECTED_WITH_SCREENSHOT).toBe('Your report was not sent because something in it was not accepted. Check the text, or remove the screenshot, then press Send again.');
  });
  it('413 does not settle an earlier unknown attempt: the server refuses it before looking up the request ID', () => {
    expect(SETTLES_UNKNOWN.has('too_large')).toBe(false);
  });
  it('422 does not settle an earlier unknown attempt either, and its sentences do not say "not sent"', () => {
    expect(SETTLES_UNKNOWN.has('rejected')).toBe(false);
    expect(REJECTED_AFTER_UNKNOWN).toBe('This attempt was not accepted, but your earlier attempt may still have arrived. Press Send again, or choose "Change my report" if you want to change it.');
    expect(REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT).toBe('This attempt was not accepted, but your earlier attempt may still have arrived. To send your report without the screenshot, choose "Change my report" and remove it.');
    for (const text of [REJECTED_AFTER_UNKNOWN, REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT]) expect(text).not.toMatch(/not sent/);
  });
  it('an unknown outcome with a screenshot offers sending it without one', () => {
    expect(UNKNOWN_OUTCOME_WITH_SCREENSHOT).toBe('We could not confirm that your report arrived. Press Send again. It will not be filed twice. If this keeps happening, choose "Change my report", remove the screenshot and press Send. If that does not help, write to support@ai.market.');
  });
});
