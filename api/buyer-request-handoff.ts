import { isAxiosError } from 'axios';
import { postSessionMutation } from './session-mutation';
import { readBuyerRequestOffer, type BuyerRequestSave } from '@/lib/buyer-request-handoff';
import { isRequestId } from '@/lib/buyer-request-publication';

const privateFetch = { cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' } as const;

// Keep the admitted response outside the shared search client and its cache,
// error propagation and 401 replay. The ordinary data-filtered GET stays intact.
export async function searchBuyerRequestOffer(query: string, limit: number, token: string, signal: AbortSignal) {
  const params = new URLSearchParams({ q: query, limit: String(limit), offset: '0', output_version: 'confidence_v1' });
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
  try {
    const response = await fetch(`${base}/api/v1/search/listings?${params}`, {
      ...privateFetch,
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
    if (response.status === 200) return readBuyerRequestOffer(await response.json(), query);
  } catch {
    // Transport and parse errors can carry private request/response data.
  }
  return null;
}

type SaveOutcome =
  | { kind: 'saved'; id: string }
  | { kind: 'rejected' | 'conflict' | 'unresolved' };

export async function saveBuyerRequestDraft(
  body: BuyerRequestSave,
  buyerId: string,
  assertAdmission: (token: string) => void,
  onDispatch: () => void,
  signal: AbortSignal,
): Promise<SaveOutcome> {
  let dispatched = false;
  try {
    const result = await postSessionMutation<{ id?: unknown; status?: unknown; buyer_id?: unknown }>(
      '/data-requests', body, headers => assertAdmission(headers.Authorization.slice('Bearer '.length)),
      undefined, () => {
        dispatched = true;
        onDispatch();
      }, {
        adapter: 'fetch', fetchOptions: privateFetch, signal, timeout: 15_000,
        validateStatus: status => status === 201,
      },
    );
    if (result?.status === 'draft' && result.buyer_id === buyerId
      && typeof result.id === 'string' && isRequestId(result.id)) {
      return { kind: 'saved', id: result.id };
    }
  } catch (error) {
    if (!dispatched) return { kind: 'rejected' };
    const status = isAxiosError(error) ? error.response?.status : undefined;
    if (status === 409) return { kind: 'conflict' };
    if (status === 401 || status === 403 || status === 422) return { kind: 'rejected' };
  }
  return { kind: 'unresolved' };
}
