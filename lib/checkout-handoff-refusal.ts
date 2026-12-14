import { checkoutErrorCode, checkoutOutcome, checkoutWebPath } from '@/lib/checkout-domain';

const guidance: Record<string, string> = {
  HANDOFF_PURCHASE_BINDING_CHANGED: 'Return to your agent to approve the updated checkout, or review the current listing.',
  HELD_AGREEMENT_REQUIRED: 'Review the current buyer agreement before purchasing.',
  HELD_AGREEMENT_STALE: 'The buyer agreement changed. Review the current listing before continuing.',
  BUYER_APPROVAL_REQUIRED: 'The seller must approve your access before you can purchase.',
  generated_sample_display_only: 'This sample is for display only.',
  public_source_reference: 'This listing provides access through a public source.',
};

export function handoffRefusal(error: unknown, source: 'inspection' | 'purchase') {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const code = checkoutErrorCode(error) ?? '';
  const outcome = checkoutOutcome(error);
  if (code === 'HANDOFF_PURCHASE_BINDING_CHANGED') return 'binding-changed';
  if (code === 'CHECKOUT_PURCHASE_BINDING_CHANGED' || code === 'CHECKOUT_PROVIDER_BINDING_CONFLICT') return 'binding-terminal';
  if (outcome === 'terminal' || [
    'HANDOFF_UNAVAILABLE', 'HANDOFF_TERMS_CHANGED', 'CHECKOUT_FACTS_CHANGED',
    'CHECKOUT_REVIEW_REQUIRED', 'CHECKOUT_REQUEST_CHANGED',
  ].includes(code) || (source === 'inspection' && status === 404)) return 'terminal';
  if (outcome === 'operator') return 'receipt';
  if (code === 'STALE_ORDER_NEEDS_RECONCILIATION' || code === 'CHECKOUT_ALREADY_IN_PROGRESS') {
    return source === 'purchase' ? 'retry' : 'transient';
  }
  if (outcome === 'rejected' || (status === 409 && Object.hasOwn(guidance, code))) return 'gate';
  if (status === 409) return 'receipt';
  return 'transient';
}

export function handoffGateGuidance(error: unknown) {
  const code = checkoutErrorCode(error) ?? '';
  const detail = (error as { response?: { data?: { detail?: { web_path?: unknown } } } })?.response?.data?.detail;
  return {
    message: Object.hasOwn(guidance, code) ? guidance[code] : undefined,
    webPath: checkoutWebPath(detail?.web_path),
  };
}
