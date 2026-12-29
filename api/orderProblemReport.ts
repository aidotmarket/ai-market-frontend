import { postSessionMutation } from './session-mutation';

// POST /orders/{order_id}/problem-reports (backend #1684; screenshot #1696).
// The order comes only from the path; the body is strict. Without a
// screenshot the request is the JSON body below, unchanged. With one it is
// multipart with the same three fields and one file part.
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

// --- Optional screenshot (backend #1696) ---
// Build-time setting, off unless literally "true". Off: no file field, and
// every request is the JSON request above.
export const supportScreenshotsEnabled = () => process.env.NEXT_PUBLIC_SUPPORT_SCREENSHOTS_ENABLED === 'true';
export const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const SCREENSHOT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ScreenshotProblem = 'empty' | 'too_large' | 'wrong_type';
export const SCREENSHOT_PROBLEM_TEXT: Record<ScreenshotProblem, string> = {
  empty: 'This file is empty. Choose a different file.',
  too_large: 'This file is larger than 5 MB. Choose a smaller screenshot.',
  wrong_type: 'This file is not a PNG, JPEG or WebP image. Choose a different file.',
};

// The first bytes of each allowed type, as the server checks them.
function imageKind(head: Uint8Array): typeof SCREENSHOT_TYPES[number] | null {
  const starts = (bytes: number[], at = 0) => bytes.every((byte, index) => head[at + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

// Checked in the browser before anything is sent: size and the file's first
// bytes, as the server does. The browser's type is ignored: it is empty or
// different for some real images. The server checks the content again.
export async function screenshotProblem(file: Blob): Promise<ScreenshotProblem | null> {
  if (file.size === 0) return 'empty';
  if (file.size > SCREENSHOT_MAX_BYTES) return 'too_large';
  try {
    return imageKind(new Uint8Array(await file.slice(0, 12).arrayBuffer())) ? null : 'wrong_type';
  } catch {
    return 'wrong_type';
  }
}

export const SCREENSHOT_REASONS = ['unavailable', 'account_not_ready', 'too_large', 'unsupported_type', 'too_many_pixels',
  'animated', 'unreadable', 'busy', 'timeout', 'storage_unavailable', 'already_received', 'request_closed',
  'too_many_attempts'] as const;
export type ScreenshotReason = typeof SCREENSHOT_REASONS[number];
// attached; not_attached with a known reason or null (a code this page does
// not know yet); unconfirmed: the answer did not say what happened to it.
export type ScreenshotResult = { status: 'attached' } | { status: 'not_attached'; reason: ScreenshotReason | null } | { status: 'unconfirmed' };
export interface ProblemReportUploadReceipt extends ProblemReportReceipt { screenshot: ScreenshotResult }

// The report is filed in every 201. A malformed screenshot part never turns
// a filed report into a failure; it only makes the screenshot unconfirmed.
export function problemReportUploadReceipt(value: unknown): ProblemReportUploadReceipt {
  const receipt = problemReportReceipt(value);
  const shot = (value as { screenshot?: { status?: unknown; reason?: unknown } }).screenshot;
  let screenshot: ScreenshotResult = { status: 'unconfirmed' };
  if (shot?.status === 'attached') screenshot = { status: 'attached' };
  else if (shot?.status === 'not_attached') {
    screenshot = { status: 'not_attached', reason: SCREENSHOT_REASONS.includes(shot.reason as ScreenshotReason) ? shot.reason as ScreenshotReason : null };
  }
  return { ...receipt, screenshot };
}

// Why the screenshot was not added, in the customer's words. Shown after
// "Your screenshot was not added because". Sizes follow backend #1696's code
// (5 MiB, so "5 MB" stays true).
export const SCREENSHOT_REASON_TEXT: Record<Exclude<ScreenshotReason, 'already_received'>, string> = {
  unavailable: 'screenshots cannot be added right now.',
  account_not_ready: 'your account is not fully set up yet, so you would not be able to see or delete it.',
  too_large: 'it was still larger than 5 MB after we tried to make it smaller.',
  unsupported_type: 'it is not a PNG, JPEG or WebP image.',
  too_many_pixels: 'the image is too big. It can be at most 8,000 pixels wide or high and 16 million pixels in total.',
  animated: 'it is an animated image. Only still images can be added.',
  unreadable: 'the file seems to be damaged or incomplete.',
  busy: 'we were too busy to process it at that moment.',
  timeout: 'it took too long to process.',
  storage_unavailable: 'we could not save it at that moment.',
  request_closed: 'this request is already closed.',
  too_many_attempts: 'too many screenshots were tried in the last hour.',
};

// already_received: a retry under the same request ID found a screenshot from
// an earlier attempt. That one may still be stored (the first attempt may
// still be running), so the page claims neither way.
export const SCREENSHOT_ALREADY_RECEIVED = 'An earlier attempt to send this report already included a screenshot. We could not confirm whether it was added.';

// The line that says the screenshot was not added, and why when the code is known.
export function screenshotNotAddedLine(reason: ScreenshotReason | null): string {
  if (reason === 'already_received') return SCREENSHOT_ALREADY_RECEIVED;
  return reason ? 'Your screenshot was not added because ' + SCREENSHOT_REASON_TEXT[reason] : 'Your screenshot was not added.';
}

// One requestId per submitted report. Sending the same report again with the
// same requestId returns the first receipt; the server never files it twice,
// and keeps at most one screenshot for it. onDispatch runs just before the
// request leaves, after sign-in checks. The file name is replaced, as the
// server ignores it; the file is never logged or stored here.
export async function sendProblemReport(orderId: string, report: ProblemReport, requestId: string, onDispatch?: () => void): Promise<ProblemReportReceipt>;
export async function sendProblemReport(orderId: string, report: ProblemReport, requestId: string, onDispatch: (() => void) | undefined, screenshot: Blob): Promise<ProblemReportUploadReceipt>;
export async function sendProblemReport(orderId: string, report: ProblemReport, requestId: string, onDispatch?: () => void, screenshot?: Blob): Promise<ProblemReportReceipt | ProblemReportUploadReceipt> {
  const path = '/orders/' + encodeURIComponent(orderId) + '/problem-reports';
  if (!screenshot) {
    const body = { category: report.category, description: report.description, request_id: requestId };
    return problemReportReceipt(await postSessionMutation<unknown>(path, body, undefined, undefined, onDispatch, { timeout: 30000 }));
  }
  const form = new FormData();
  form.append('category', report.category);
  form.append('description', report.description);
  form.append('request_id', requestId);
  form.append('screenshot', screenshot, 'screenshot');
  // Longer than JSON: the server may spend up to 10 s on the image and 30 s on storage.
  return problemReportUploadReceipt(await postSessionMutation<unknown>(path, form, undefined, undefined, onDispatch, { timeout: 60000 }));
}

export type ProblemReportFailure = 'not_sent' | 'signed_out' | 'sso' | 'refresh' | 'not_allowed' | 'unavailable'
  | 'too_many' | 'unknown_outcome' | 'changed' | 'rejected' | 'too_large' | 'unexpected';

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
  if (status === 413) return 'too_large';
  if (status === 422) return 'rejected';
  if (status === 429) return 'too_many';
  if (status !== undefined && status >= 500) return 'unknown_outcome';
  return 'unexpected';
}

// Failures that prove the server holds no report under this request ID: it
// looks up an earlier filing before it applies rate limits. Not 422 in
// general: with a screenshot it can come from the form alone (for example a
// screenshot sent while the server's setting is off), so an earlier attempt
// may still have arrived. The form settles on a 422 as #568 did when no
// screenshot can be involved: the setting is off and no attempt under the
// request ID carried one (OrderProblemReport, rejectedSettles).
export const SETTLES_UNKNOWN: ReadonlySet<ProblemReportFailure> = new Set(['changed', 'too_many']);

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
  too_large: 'Your report was not sent because it was larger than 6 MB. Choose a smaller screenshot (up to 5 MB) or remove it, then press Send again.',
  unexpected: `Your report was not sent. Press Send again, or write to ${SUPPORT_EMAIL}.`,
};

// rejected (422) when a screenshot was part of the request: nothing was filed.
export const REJECTED_WITH_SCREENSHOT = 'Your report was not sent because something in it was not accepted. Check the text, or remove the screenshot, then press Send again.';

// unknown_outcome when a screenshot was part of the attempt: a large file on a
// slow connection can run out of time on every attempt. The fields are locked
// then, so the sentence names the way out, as the 422 text does.
export const UNKNOWN_OUTCOME_WITH_SCREENSHOT = `We could not confirm that your report arrived. Press Send again. It will not be filed twice. If this keeps happening, choose "Change my report", remove the screenshot and press Send. If that does not help, write to ${SUPPORT_EMAIL}.`;

// rejected (422) after an attempt whose outcome is unknown: this attempt was
// refused, but the earlier one may still have arrived.
export const REJECTED_AFTER_UNKNOWN = 'This attempt was not accepted, but your earlier attempt may still have arrived. Press Send again, or choose "Change my report" if you want to change it.';
export const REJECTED_AFTER_UNKNOWN_WITH_SCREENSHOT = 'This attempt was not accepted, but your earlier attempt may still have arrived. To send your report without the screenshot, choose "Change my report" and remove it.';

// Added when an earlier attempt is still unconfirmed and this one failed for another reason.
export const EARLIER_STILL_UNKNOWN = 'We still cannot tell whether your earlier attempt arrived. Pressing Send again will not file it twice.';
