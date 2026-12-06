import type { CreateDataRequestPayload } from '@/types';

export const BUYER_REQUEST_HANDOFF_VERSION = 'buyer_request_handoff_v1';
export const BUYER_REQUEST_OFFER_MS = 600_000;
export const BUYER_REQUEST_LIST_PATH = '/dashboard/requests';

export interface BuyerRequestOffer {
  version: typeof BUYER_REQUEST_HANDOFF_VERSION;
  decision_id: string;
  proof: string;
  expires_at: number;
}

export type BuyerRequestSave = Readonly<Omit<BuyerRequestOffer, 'expires_at'> & {
  draft: Readonly<CreateDataRequestPayload>;
}>;

const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const opaqueProof = /^[A-Za-z0-9_-]+={0,2}$/;

export function isExactSearchZero(value: unknown, query: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return result.query === query && Array.isArray(result.results) && result.results.length === 0
    && result.total === 0 && result.has_more === false && result.match_state === 'no_matches'
    && (result.fallback == null || result.fallback === false)
    && result.fallback_reason == null && result.suggested_query == null
    && (result.hint == null || result.hint === 'no_results_try_other_words');
}

export function readBuyerRequestOffer(value: unknown, query: string): BuyerRequestOffer | null {
  if (!isExactSearchZero(value, query)) return null;
  const { search_assessment, buyer_request_handoff, suggested_action } = value as Record<string, unknown>;
  if (!search_assessment || typeof search_assessment !== 'object' || suggested_action != null) return null;
  const assessment = search_assessment as Record<string, unknown>;
  if (assessment.version !== 'confidence_v1' || assessment.status !== 'evaluated'
    || assessment.confidence !== 'none' || assessment.reason !== 'zero_results'
    || assessment.completion !== 'complete' || assessment.page_state !== 'empty_first'
    || assessment.filtered_scope !== false || !Array.isArray(assessment.issues) || assessment.issues.length) return null;

  if (!buyer_request_handoff || typeof buyer_request_handoff !== 'object') return null;
  const { version, decision_id, proof, expires_at } = buyer_request_handoff as Record<string, unknown>;
  if (version !== BUYER_REQUEST_HANDOFF_VERSION || typeof decision_id !== 'string' || !uuid4.test(decision_id)
    || typeof proof !== 'string' || proof.length > 1024 || !opaqueProof.test(proof)
    || typeof expires_at !== 'number' || !Number.isSafeInteger(expires_at)) return null;
  const remaining = expires_at * 1000 - Date.now();
  return remaining > 0 && remaining <= BUYER_REQUEST_OFFER_MS
    ? { version, decision_id, proof, expires_at }
    : null;
}
