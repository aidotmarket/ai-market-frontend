import { postSessionMutation } from './session-mutation';

// POST /orders/{order_id}/problem-reports (backend #1684). The order comes
// only from the path; the body is strict, so add a field here (for example a
// later screenshot reference) only once the server accepts it.
export const PROBLEM_CATEGORIES = ['download', 'wrong_data', 'payment', 'other'] as const;
export type ProblemCategory = typeof PROBLEM_CATEGORIES[number];
export const PROBLEM_DESCRIPTION_MAX = 4000; // UTF-16 code units, the same unit as String.length
export const SUPPORT_EMAIL = 'support@ai.market';

export interface ProblemReport {
  category: ProblemCategory;
  description: string;
}
export interface ProblemReportReceipt {
  ticket_number: string;
  received_at: string;
  replies_in_account: boolean;
}

export function problemReportReceipt(value: unknown): ProblemReportReceipt {
  const data = value as ProblemReportReceipt | null;
  if (!data || typeof data.ticket_number !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(data.ticket_number)
    || typeof data.received_at !== 'string' || typeof data.replies_in_account !== 'boolean') throw new Error('Invalid report receipt');
  return { ticket_number: data.ticket_number, received_at: data.received_at, replies_in_account: data.replies_in_account };
}

// One requestId per submitted report. Sending the same report again with the
// same requestId returns the first receipt; the server never files it twice.
// onDispatch runs just before the request leaves, after sign-in checks.
export async function sendProblemReport(orderId: string, report: ProblemReport, requestId: string, onDispatch?: () => void): Promise<ProblemReportReceipt> {
  const body = { category: report.category, description: report.description, request_id: requestId };
  return problemReportReceipt(await postSessionMutation<unknown>(
    '/orders/' + encodeURIComponent(orderId) + '/problem-reports', body, undefined, undefined, onDispatch, { timeout: 30000 }));
}

export type ProblemReportFailure = 'not_sent' | 'signed_out' | 'sso' | 'refresh' | 'not_allowed' | 'unavailable'
  | 'too_many' | 'unknown_outcome' | 'changed' | 'rejected' | 'unexpected';

// Sorts a failed send into a reason a person can act on. Before dispatch
// nothing reached the server, so the report was certainly not sent. After
// dispatch, a failure without an answer (time-out, dropped connection, a
// sign-in change noticed once the answer came) leaves the outcome unknown.
export function problemReportFailure(error: unknown, dispatched: boolean): ProblemReportFailure {
  const value = error as { message?: string; response?: { status?: number; data?: { detail?: unknown } } } | null;
  const status = value?.response?.status;
  const detail = typeof value?.response?.data?.detail === 'string' ? value.response.data.detail : undefined;
  const marker = detail ?? value?.message;
  if (marker === 'FIRST_PARTY_SESSION_REQUIRED' || status === 401) return 'signed_out';
  if (!dispatched) return marker === 'Authentication operation superseded' ? 'refresh' : 'not_sent';
  if (!value?.response) return 'unknown_outcome';
  if (marker === 'CSRF_REQUIRED' || marker === 'BAD_ORIGIN' || marker === 'Current customer session required') return 'refresh';
  if (status === 403) return marker === 'SSO_REQUIRED' ? 'sso' : 'not_allowed';
  // A 404 without the order's own detail means the route itself is missing.
  if (status === 404) return detail === 'Order not found' ? 'not_allowed' : 'unavailable';
  if (status === 405) return 'unavailable';
  if (status === 409) return 'changed';
  if (status === 422) return 'rejected';
  if (status === 429) return 'too_many';
  if (status !== undefined && status >= 500) return 'unknown_outcome';
  return 'unexpected';
}

// Failures that prove the server holds no report under this request ID: it
// looks up an earlier filing before it applies rate limits.
export const SETTLES_UNKNOWN: ReadonlySet<ProblemReportFailure> = new Set(['changed', 'rejected', 'too_many']);

export const PROBLEM_REPORT_FAILURE_TEXT: Record<ProblemReportFailure, string> = {
  not_sent: 'Your report was not sent. Press Send again.',
  signed_out: 'Your report was not sent because you are signed out. Sign in again in this tab and come back to this order. What you wrote stays in this tab for the same account.',
  sso: 'Your report was not sent because your organisation needs you to sign in through its single sign-on. Sign in that way in this tab and come back to this order. What you wrote stays in this tab for the same account.',
  refresh: 'Your report was not sent because your sign-in changed. Reload this page and press Send again. What you wrote stays in this tab for the same account.',
  not_allowed: 'Your report was not sent because this order is not available to your account.',
  unavailable: `Reports cannot be sent from this page yet. Write to ${SUPPORT_EMAIL} and include your order number.`,
  too_many: 'Your report was not sent because too many reports were sent recently. Press Send again later. This can take up to an hour.',
  unknown_outcome: `We could not confirm that your report arrived. Press Send again. It will not be filed twice. If this keeps happening, write to ${SUPPORT_EMAIL}.`,
  changed: 'Your report was not sent because it changed after an earlier attempt. Press Send again to send it as it is now.',
  rejected: 'Your report was not sent because something in it was not accepted. Check the text, then press Send again.',
  unexpected: `Your report was not sent. Press Send again, or write to ${SUPPORT_EMAIL}.`,
};

// Added when an earlier attempt is still unconfirmed and this one failed for another reason.
export const EARLIER_STILL_UNKNOWN = 'We still cannot tell whether your earlier attempt arrived. Pressing Send again will not file it twice.';
