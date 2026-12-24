import { beforeEach, describe, expect, it, vi } from 'vitest';

const mutation = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('./session-mutation', () => ({ postSessionMutation: mutation.post }));
import {
  PROBLEM_CATEGORIES, PROBLEM_REPORT_FAILURE_TEXT, problemReportFailure, problemReportReceipt, sendProblemReport,
} from './orderProblemReport';

const receipt = { ticket_number: 'T-2026-000123', received_at: '2026-12-23T21:20:51.123456+00:00', replies_in_account: true };
beforeEach(() => { mutation.post.mockReset(); });

describe('sendProblemReport', () => {
  it('posts the strict body to the order path with the session guard and returns the receipt', async () => {
    mutation.post.mockResolvedValue(receipt);
    const result = await sendProblemReport('order 1/x', { category: 'download', description: 'It stopped at file 2' }, 'request-1');
    expect(result).toEqual(receipt);
    expect(mutation.post).toHaveBeenCalledOnce();
    const [path, body, admission, refresh, dispatch, options] = mutation.post.mock.calls[0];
    expect(path).toBe('/orders/order%201%2Fx/problem-reports');
    expect(body).toEqual({ category: 'download', description: 'It stopped at file 2', request_id: 'request-1' });
    expect(Object.keys(body)).toEqual(['category', 'description', 'request_id']);
    expect([admission, refresh, dispatch]).toEqual([undefined, undefined, undefined]);
    expect(options).toEqual({ timeout: 30000 });
  });
  it('passes the dispatch callback through so a failure can be sorted as before or after sending', async () => {
    mutation.post.mockResolvedValue(receipt);
    const onDispatch = vi.fn();
    await sendProblemReport('order-1', { category: 'other', description: 'x' }, 'request-1', onDispatch);
    expect(mutation.post.mock.calls[0][4]).toBe(onDispatch);
  });
  it('drops unknown receipt fields and refuses a malformed receipt', async () => {
    expect(problemReportReceipt({ ...receipt, extra: 1 })).toEqual(receipt);
    for (const bad of [null, {}, { ...receipt, ticket_number: 7 }, { ...receipt, ticket_number: '<b>x</b>' },
      { ...receipt, replies_in_account: 'false' }, { ...receipt, received_at: undefined }]) {
      expect(() => problemReportReceipt(bad)).toThrow('Invalid report receipt');
    }
  });
  it('offers exactly the four categories of the contract', () => {
    expect(PROBLEM_CATEGORIES).toEqual(['download', 'wrong_data', 'payment', 'other']);
  });
});

describe('problemReportFailure', () => {
  const response = (status: number, detail?: unknown) => ({ isAxiosError: true, response: { status, data: { detail } } });
  const timeout = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
  const network = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
  it.each([
    [network, 'unknown_outcome'],
    [timeout, 'unknown_outcome'],
    [new Error('Authentication operation superseded'), 'unknown_outcome'],
    [response(401, 'Token has expired'), 'signed_out'],
    [response(401, 'FIRST_PARTY_SESSION_REQUIRED'), 'signed_out'],
    [response(403, 'CSRF_REQUIRED'), 'refresh'],
    [response(403, 'BAD_ORIGIN'), 'refresh'],
    [response(403, 'Current customer session required'), 'refresh'],
    [response(403, 'SSO_REQUIRED'), 'sso'],
    [response(403, 'Access denied'), 'not_allowed'],
    [response(404, 'Order not found'), 'not_allowed'],
    [response(404, 'Not Found'), 'unavailable'],
    [response(405, 'Method Not Allowed'), 'unavailable'],
    [response(409, 'This request ID was already used for a different report'), 'changed'],
    [response(422, [{ loc: ['body', 'description'] }]), 'rejected'],
    [response(429, 'Too many support requests right now. Please try again later.'), 'too_many'],
    [response(503, 'Report outcome unknown; send again with the same request ID'), 'unknown_outcome'],
    [response(500), 'unknown_outcome'],
    [new Error('Invalid report receipt'), 'unknown_outcome'],
    [response(418), 'unexpected'],
  ])('after dispatch sorts %j as %s', (error, reason) => {
    expect(problemReportFailure(error, true)).toBe(reason);
  });
  it.each([
    [network, 'not_sent'],
    [timeout, 'not_sent'],
    [new Error('Scoped session recovery in progress'), 'not_sent'],
    [new Error('Session refresh already in progress'), 'not_sent'],
    [new Error('Invalid session refresh'), 'not_sent'],
    [response(500), 'not_sent'],
    [new Error('FIRST_PARTY_SESSION_REQUIRED'), 'signed_out'],
    [response(401, 'Refresh token expired'), 'signed_out'],
    [new Error('Authentication operation superseded'), 'refresh'],
  ])('before dispatch sorts %j as %s: nothing reached the server', (error, reason) => {
    expect(problemReportFailure(error, false)).toBe(reason);
  });
  it('never says "was not sent" for a time-out or dropped connection after dispatch', () => {
    for (const error of [timeout, network]) {
      expect(PROBLEM_REPORT_FAILURE_TEXT[problemReportFailure(error, true)]).not.toMatch(/not sent/);
    }
  });
  it('gives every reason a plain sentence without a promised reply time or email', () => {
    for (const text of Object.values(PROBLEM_REPORT_FAILURE_TEXT)) {
      expect(text).toMatch(/\.$/);
      expect(text).not.toMatch(/\b(days?|minutes?|soon|within|we will|we’ll|email you|reply to you|get back)\b/i);
    }
    // The only time named is the rate-limit wait, which follows the hourly counters.
    expect(Object.values(PROBLEM_REPORT_FAILURE_TEXT).filter(text => /\bhours?\b/.test(text)))
      .toEqual([PROBLEM_REPORT_FAILURE_TEXT.too_many]);
  });
  it('names support@ai.market when the server keeps failing', () => {
    expect(PROBLEM_REPORT_FAILURE_TEXT.unknown_outcome).toContain('support@ai.market');
  });
});
