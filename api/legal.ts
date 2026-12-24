import { api } from './client';

export type TermsAcceptanceScope = 'individual' | 'organization';
export type TermsAcceptanceContext = 'buyer' | 'seller';
export type TermsDocumentKind = 'held_seller';

/**
 * The action the Terms status is asked for. The server answers with the same rule its gate for
 * that action enforces; `scope` is then ignored and only matters when recording a new acceptance.
 */
export type TermsPurpose =
  | 'seller_publication'
  | 'seller_listing_create'
  | 'buyer_checkout'
  | 'order_download'
  | 'order_confirm_receipt'
  | 'order_mark_delivered';

export interface TermsPartyContext {
  scope: TermsAcceptanceScope;
  party_id?: string;
  org_id?: string;
}

export interface TermsAcceptanceStatus {
  accepted: boolean;
  accepted_at?: string | null;
  terms_version?: string | null;
  current_version?: string | null;
  accepted_version?: string | null;
  /** Echoed by a server that knows `purpose`; null from one that does not. */
  purpose?: TermsPurpose | null;
  /** False when the server checks no Terms for this action; null from a server that does not know `purpose`. */
  terms_required?: boolean | null;
}

export interface TermsAcceptRequest extends TermsPartyContext {
  document_kind?: TermsDocumentKind;
  context?: TermsAcceptanceContext;
  terms_version: string;
  terms_hash_sha256: string;
  signer_full_name: string;
  signer_title: string;
  business_legal_name: string;
  jurisdiction?: string;
  authority_ack: boolean;
  ack_box1: boolean;
  ack_box2: boolean;
  ack_box3: boolean;
}

export interface CurrentTerms {
  terms_version: string;
  terms_hash_sha256: string;
  effective_at: string | null;
  markdown?: string;
  text_url?: string;
  checkbox_snapshot?: { ack_box1?: string; ack_box2?: string; ack_box3?: string };
}

export async function getCurrentTerms(documentKind?: TermsDocumentKind): Promise<CurrentTerms> {
  const res = await api.get<CurrentTerms>('/legal/terms/current', {
    adapter: 'fetch',
    fetchOptions: { cache: 'no-store' },
    ...(documentKind ? { params: { document_kind: documentKind } } : {}),
  });
  if (!documentKind) return res.data;

  const documentPath = '/legal/terms/document';
  return {
    ...res.data,
    text_url: res.data.text_url === `/api/v1${documentPath}?document_kind=${documentKind}`
      ? api.getUri({ url: documentPath, params: { document_kind: documentKind } })
      : undefined,
  };
}

export interface TermsAcceptResponse extends TermsAcceptanceStatus {
  id?: string;
}

// `scope` is still sent: a server that does not know `purpose` answers for that scope, exactly as before.
export async function getTermsAcceptanceStatus(context: TermsPartyContext, purpose: TermsPurpose): Promise<TermsAcceptanceStatus> {
  const res = await api.get<Record<string, unknown>>('/legal/terms/acceptance-status', {
    params: { ...context, purpose },
    adapter: 'fetch',
    fetchOptions: { cache: 'no-store' },
  });
  return normalizeTermsStatus(res.data, purpose);
}

export async function acceptTerms(payload: TermsAcceptRequest): Promise<TermsAcceptResponse> {
  const res = await api.post<TermsAcceptResponse>('/legal/terms/accept', { ...payload, context: payload.context ?? 'buyer' });
  return res.data;
}

function normalizeTermsStatus(data: Record<string, unknown>, purpose: TermsPurpose): TermsAcceptanceStatus {
  const informational = {
    current_version: typeof data.current_version === 'string' ? data.current_version : null,
    accepted_version: typeof data.accepted_version === 'string' ? data.accepted_version : null,
    accepted_at: typeof data.accepted_at === 'string' ? data.accepted_at : null,
    terms_version: typeof data.terms_version === 'string' ? data.terms_version : null,
  };
  // A purpose answer is the gate's own predicate (version and hash included): take it as it is.
  // A missing field, or a different purpose echoed, means an older server: read it as before.
  if (data.purpose === purpose && typeof data.terms_required === 'boolean') {
    return {
      ...informational,
      accepted: data.terms_required === false || data.accepted === true,
      purpose,
      terms_required: data.terms_required,
    };
  }

  const accepted =
    data.accepted === true ||
    data.has_accepted === true ||
    data.terms_accepted === true ||
    data.is_accepted === true;
  const { current_version: currentVersion, accepted_version: acceptedVersion } = informational;
  // The platform backend explicitly honors 1.2 acceptances when 1.3 is current.
  const acceptedUnderTransition = data.accepted === true && currentVersion === '1.3' && acceptedVersion === '1.2';

  return {
    ...informational,
    accepted: accepted && (currentVersion === null || acceptedVersion === null || currentVersion === acceptedVersion || acceptedUnderTransition),
    purpose: null,
    terms_required: null,
  };
}
