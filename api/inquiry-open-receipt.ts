import { isAxiosError } from 'axios';
import { api, type OwnedRequest } from './client';
import { actorBoundPrivateReadOptions, type ActorRequestScope } from './privateReads';
import type {
  ListingOpenReceiptBinding, ListingOpenReceiptResult, ListingReceiptModel,
} from '@/lib/continuity/listing-receipts';
import { UUID } from '@/lib/publicPresentation';

/**
 * Dormant Gate 2 readback for an already-issued OPEN. The caller supplies the
 * independently authorized, immutable binding between the flow, buyer, listing,
 * question/revision, attempt number, command key and original target (if any).
 * isCurrent must fence that grant and attempt across dispatch and completion.
 * Bind null on observed scope revocation, per the receipt provider lifecycle.
 *
 * A replacement owner first hydrates the attempt through its complete authorized
 * inventory via model.refresh. An original owner uses its existing reservation
 * together with independent evidence that the OPEN was issued.
 * The lookup only checks that exact attempt. Backend #1450 returns identifiers for
 * a committed seller-thread message. Email delivery needs independent evidence,
 * and issuance readiness still comes from the complete inventory.
 */
export function reconcileListingOpenReceipt(
  model: ListingReceiptModel,
  binding: ListingOpenReceiptBinding,
  { actor, isCurrent }: ActorRequestScope,
  signal: AbortSignal,
): Promise<ListingOpenReceiptResult> {
  const { scope: { resourceId, accountId }, attempt: { commandId }, targetInquiryId } = binding;
  if (actor !== accountId || !UUID.test(resourceId) || !UUID.test(commandId)
    || (targetInquiryId !== undefined && !UUID.test(targetInquiryId))) {
    return Promise.resolve({ kind: 'unresolved' });
  }

  return model.reconcileOpen(binding, () => !signal.aborted && isCurrent(), async (current) => {
    try {
      const options = {
        ...actorBoundPrivateReadOptions({ actor, isCurrent: current }, signal),
        skipAuthReplay: true,
      } satisfies Pick<OwnedRequest, 'adapter' | 'fetchOptions' | 'skipAuthReplay' | 'timeout' | 'signal'>;
      const { status, data } = await api.post<unknown>('/inquiries/command-receipts/lookup', {
        kind: 'open',
        listing_id: resourceId,
        command_key: commandId,
        ...(targetInquiryId !== undefined && { target_inquiry_id: targetInquiryId }),
      }, options);
      if (current() && status === 200 && isOpenReceipt(data)
        && (targetInquiryId === undefined || data.inquiry_id === targetInquiryId)) {
        return { kind: 'committed', inquiryId: data.inquiry_id, messageId: data.message_id };
      }
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      if ((status === 401 || status === 403) && current()) return { kind: 'access-lost' };
    }
    // The disabled route and an absent receipt share a 404. Any non-positive
    // response leaves the attempt unresolved and never triggers a retry.
    return { kind: 'unresolved' };
  });
}

function isOpenReceipt(data: unknown): data is { inquiry_id: string; message_id: string } {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 2) return false;
  const receipt = data as Record<string, unknown>;
  return typeof receipt.inquiry_id === 'string' && UUID.test(receipt.inquiry_id)
    && typeof receipt.message_id === 'string' && UUID.test(receipt.message_id);
}
