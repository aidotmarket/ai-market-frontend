import { isAxiosError } from 'axios';
import { api, type OwnedRequest } from './client';
import { privateReadOptions } from './privateReads';
import { UUID } from '@/lib/publicPresentation';
import { customerActionError, customerRefusal, INQUIRY_REFUSALS } from '@/lib/customerMessages';
import { isConversationAccessLoss } from '@/lib/conversationAccess';

const requestOptions = (signal: AbortSignal) => ({
  ...privateReadOptions,
  fetchOptions: { ...privateReadOptions.fetchOptions, referrerPolicy: 'no-referrer', redirect: 'error' },
  skipAuthReplay: true,
  timeout: 30_000,
  signal,
} satisfies Pick<OwnedRequest, 'adapter' | 'fetchOptions' | 'skipAuthReplay' | 'timeout' | 'signal'>);

export const REPLY_MEDIATION_DISCLOSURE = 'Messages are mediated for privacy and safety';
const replyRefusals = {
  ...INQUIRY_REFUSALS,
  'Please revise your message and try again.': INQUIRY_REFUSALS['Message held for review. Please revise.'],
};

type ReplyOutcome =
  | { kind: 'accepted'; messageId: string; mediated: boolean }
  | { kind: 'refused'; feedback: string; accessLost: boolean }
  | { kind: 'uncertain' };

function record(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

export const isInquiryCommandId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export async function writeInquiryReply(
  inquiryId: string, commandKey: string, content: string, signal: AbortSignal,
): Promise<ReplyOutcome> {
  try {
    const { data, status } = await api.post<unknown>(
      `/conversations/${encodeURIComponent(inquiryId)}/reply`,
      { content, command_key: commandKey }, requestOptions(signal),
    );
    const ack = record(data);
    if (status === 200 && ack.success === true && isInquiryCommandId(ack.message_id) && typeof ack.filtered === 'boolean') {
      return { kind: 'accepted', messageId: ack.message_id,
        mediated: ack.filtered || ack.mediation_disclosure === REPLY_MEDIATION_DISCLOSURE };
    }
  } catch (error) {
    // These are pre-commit replies from the writer. A bound key or an unknown
    // conflict can belong to a prior write and must be reconciled.
    const status = isAxiosError(error) ? error.response?.status : undefined;
    const detail = isAxiosError(error) ? record(error.response?.data).detail : undefined;
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422 ||
      (status === 409 && (detail === 'Inquiry changed during reply' || detail === 'Inquiry participant unavailable'))) {
      return { kind: 'refused', accessLost: isConversationAccessLoss(error),
        feedback: customerRefusal(error, replyRefusals, customerActionError('send your reply')) };
    }
  }
  return { kind: 'uncertain' };
}

export async function lookupInquiryReply(
  inquiryId: string, commandKey: string, signal: AbortSignal,
): Promise<string | null> {
  try {
    const { data, status } = await api.post<unknown>('/inquiries/command-receipts/lookup',
      { kind: 'reply', inquiry_id: inquiryId, command_key: commandKey }, requestOptions(signal));
    const receipt = record(data);
    if (status === 200 && receipt.inquiry_id === inquiryId && isInquiryCommandId(receipt.message_id)) {
      return receipt.message_id;
    }
  } catch {
    // Keep lookup bindings and transport diagnostics local.
  }
  return null;
}
