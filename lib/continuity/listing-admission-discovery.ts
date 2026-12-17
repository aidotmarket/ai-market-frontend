import { canonicalUUID, type ListingAdmissionSelector, type ListingReadbackFence } from './listing-admission-http';

export const LISTING_TAB_FENCE = 'ai-market:listing-admission:v1';

export type ListingDiscovery = ListingReadbackFence & { admission: ListingAdmissionSelector };
type Locator = Pick<ListingDiscovery, 'admission' | 'startedAt' | 'expiresAt'>
  & Pick<ListingDiscovery['scope'], 'visitId' | 'generation' | 'flowId'> & { version: 1 };

/** Recovery metadata alone conveys no authority. The credential stays in the sealed envelope. */
export function readListingDiscovery(raw: string | null): ListingDiscovery | undefined {
  // The selector can use the whole transport budget. Allow space for the scope and fixed clocks.
  if (!raw || raw.length > 4608) return;
  try {
    const { version, admission, visitId, generation, flowId, startedAt, expiresAt }: Locator = JSON.parse(raw);
    if (version !== 1 || !admission || typeof admission.admissionId !== 'string' || admission.admissionId.length !== 36
      || !canonicalUUID.test(admission.admissionId) || typeof admission.listingId !== 'string'
      || typeof admission.destination !== 'string' || generation !== '1'
      || typeof visitId !== 'string' || visitId.length !== 64 || !/^[a-f0-9]+$/.test(visitId)
      || typeof flowId !== 'string' || flowId.length !== 36 || !canonicalUUID.test(flowId)
      || !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(expiresAt) || startedAt <= 0
      || expiresAt <= startedAt || expiresAt - startedAt > 3_600_000) return;
    return {
      admission, startedAt, expiresAt,
      scope: { kind: 'listing', visitId, generation, flowId, resourceId: admission.listingId, destination: admission.destination },
    };
  } catch { /* Older or incomplete fences block further admission. */ }
}

export function encodeListingDiscovery({ admission, scope, startedAt, expiresAt }: ListingDiscovery) {
  const { admissionId, listingId, destination } = admission;
  const { visitId, generation, flowId } = scope;
  return JSON.stringify({
    version: 1, admission: { admissionId, listingId, destination },
    visitId, generation, flowId, startedAt, expiresAt,
  } satisfies Locator);
}
