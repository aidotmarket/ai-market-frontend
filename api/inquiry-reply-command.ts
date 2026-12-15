import { isAxiosError } from 'axios';
import { api, type OwnedRequest } from './client';
import { actorBoundPrivateReadOptions, type ActorRequestScope } from './privateReads';
import { UUID } from '@/lib/publicPresentation';
import { customerActionError, customerRefusal, INQUIRY_REFUSALS } from '@/lib/customerMessages';

export const REPLY_MEDIATION_DISCLOSURE = 'Messages are mediated for privacy and safety';
const replyRefusals = {
  ...INQUIRY_REFUSALS,
  'Please revise your message and try again.': INQUIRY_REFUSALS['Message held for review. Please revise.'],
};
const commandOptions = (scope: ActorRequestScope, signal: AbortSignal) => ({
  ...actorBoundPrivateReadOptions(scope, signal),
  skipAuthReplay: true,
} satisfies Pick<OwnedRequest, 'adapter' | 'fetchOptions' | 'skipAuthReplay' | 'timeout' | 'signal'>);

type ReplyOutcome =
  | { kind: 'accepted'; messageId: string; mediated: boolean }
  | { kind: 'refused'; feedback: string; accessLost: boolean }
  | { kind: 'conflict' }
  | { kind: 'uncertain'; accessLost?: boolean };

type ReceiptOutcome =
  | { kind: 'found'; messageId: string }
  | { kind: 'missing' | 'unavailable' | 'access-lost' };

function record(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

export const isInquiryCommandId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export async function writeInquiryReply(
  inquiryId: string, commandKey: string, content: string, scope: ActorRequestScope, signal: AbortSignal,
): Promise<ReplyOutcome> {
  try {
    const { data, status } = await api.post<unknown>(
      `/conversations/${encodeURIComponent(inquiryId)}/reply`,
      { content, command_key: commandKey }, commandOptions(scope, signal),
    );
    const ack = record(data);
    if (status === 200 && ack.success === true && isInquiryCommandId(ack.message_id) && typeof ack.filtered === 'boolean') {
      return { kind: 'accepted', messageId: ack.message_id,
        mediated: ack.filtered || ack.mediation_disclosure === REPLY_MEDIATION_DISCLOSURE };
    }
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    const detail = isAxiosError(error) ? record(error.response?.data).detail : undefined;
    if (status === 409 && detail === 'Inquiry command key already bound') return { kind: 'conflict' };
    if (status === 404 && detail !== 'Inquiry reply command unavailable') {
      return { kind: 'uncertain', accessLost: detail === 'Inquiry not found' };
    }
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422 ||
      (status === 409 && (detail === 'Inquiry changed during reply' || detail === 'Inquiry participant unavailable'))) {
      return { kind: 'refused', accessLost: status === 401 || status === 403,
        feedback: customerRefusal(error, replyRefusals, customerActionError('send your reply')) };
    }
  }
  return { kind: 'uncertain' };
}

export async function lookupInquiryReply(
  inquiryId: string, commandKey: string, scope: ActorRequestScope, signal: AbortSignal,
): Promise<ReceiptOutcome> {
  try {
    const { data, status } = await api.post<unknown>('/inquiries/command-receipts/lookup',
      { kind: 'reply', inquiry_id: inquiryId, command_key: commandKey }, commandOptions(scope, signal));
    const receipt = record(data);
    if (status === 200 && receipt.inquiry_id === inquiryId && isInquiryCommandId(receipt.message_id)) {
      return { kind: 'found', messageId: receipt.message_id };
    }
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    if (status === 401 || status === 403) return { kind: 'access-lost' };
    if (status === 404 && isAxiosError(error) && record(error.response?.data).detail === 'Inquiry command receipt not found') {
      return { kind: 'missing' };
    }
  }
  return { kind: 'unavailable' };
}
