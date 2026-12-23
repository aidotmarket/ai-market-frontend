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
  it.each([
    [Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }), 'connection'],
    [Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }), 'connection'],
    [new Error('FIRST_PARTY_SESSION_REQUIRED'), 'signed_out'],
    [response(401, 'Token has expired'), 'signed_out'],
    [response(401, 'FIRST_PARTY_SESSION_REQUIRED'), 'signed_out'],
    [response(403, 'CSRF_REQUIRED'), 'refresh'],
    [response(403, 'BAD_ORIGIN'), 'refresh'],
    [response(403, 'Current customer session required'), 'refresh'],
    [new Error('Authentication operation superseded'), 'refresh'],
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
  ])('sorts %j as %s', (error, reason) => {
    expect(problemReportFailure(error)).toBe(reason);
  });
  it('gives every reason a plain sentence without a promised time or email', () => {
    for (const text of Object.values(PROBLEM_REPORT_FAILURE_TEXT)) {
      expect(text).toMatch(/\.$/);
      expect(text).not.toMatch(/\b(hours?|days?|minutes? (?:to|for) (?:a )?reply|we will (?:email|reply|contact)|email you|within)\b/i);
    }
  });
});
