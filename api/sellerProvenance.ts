import axios, { type AxiosRequestConfig } from 'axios';
import { api, type OwnedRequest } from './client';
import { useAuthStore } from '@/store/auth';
import { sessionCsrf } from '@/lib/session-csrf';
import { matchesProvenanceFields, readProvenanceCard, type ProvenanceCard } from '@/lib/provenanceCard';
import publicSchema from '@/public/schemas/provenance-card-public.v1.json';
import confirmSchema from '@/public/schemas/provenance-card-confirm.v1.json';
import draftSchema from '@/public/schemas/provenance-card-draft.v1.json';

export type Target =
  | { kind: 'workspace_draft'; draft_id: string }
  | { kind: 'listing_version'; listing_version_id: string }
  | { kind: 'legacy_listing' | 'direct_staged'; listing_id: string }
  | { kind: 'connector_preparation'; preparation_id: string };

export const safetyKeys = [
  'public_road_driving_or_hd_maps', 'biometrics', 'genomics_or_clinical_health',
  'scraped_platform_data', 'regulated_personal_data',
] as const;
export type SafetyKey = typeof safetyKeys[number];
type ExportAnswer = 'confirmed_export_lawful' | 'domestic_only';
type Rights = 'self_attested' | 'documented';

export interface Draft {
  schema_version: 'ai_market.provenance_card.v1';
  target: Target;
  source_and_creation: ProvenanceCard['source_and_creation'];
  privacy_and_consent: {
    privacy_consent_status: string;
    safety_declarations?: Partial<Record<SafetyKey, boolean | null>> | null;
    entity_jurisdiction?: string | null;
    export_attestation?: ExportAnswer | null;
  };
  freshness_and_exposure: Omit<ProvenanceCard['freshness_and_exposure'], 'edition_model'>;
  rights_attestation_status: Rights;
  rights_evidence_ref?: string | null;
  seller_notes?: string | null;
}

export interface Completed extends Draft {
  privacy_and_consent: {
    privacy_consent_status: string;
    safety_declarations: Record<SafetyKey, boolean>;
    entity_jurisdiction: string;
    export_attestation: ExportAnswer;
  };
  derived_from_attestation_id?: string | null;
}

export interface SellerState {
  latest_ai_draft: (Draft & { draft_id: string; missing_required_fields: string[]; draft_model?: string | null }) | null;
  latest_confirmed_card: (Completed & { card_sha256: string; attested_at: string }) | null;
  active_confirmed_card_id: string | null;
  review_status: 'none' | 'waiting' | 'approved' | 'rejected' | 'blocked';
  seller_visible_reason_codes: string[];
  pending_confirm_action_id: string | null;
  publication_requires_confirmation?: boolean;
  model_weight_and_commercial_rights?: ProvenanceCard['model_weight_and_commercial_rights'];
  platform_checked_facts?: ProvenanceCard['platform_checked_facts'];
}

export interface Preview {
  expected_card_sha256: string;
  preview_token: string;
  expires_at?: string;
  public_card: ProvenanceCard;
}

const path = '/seller/provenance';
const singleAttempt: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay' | 'refreshAuthWithoutReplay'> = {
  skipAuthReplay: true, refreshAuthWithoutReplay: true,
};

function sessionHeaders() {
  const token = useAuthStore.getState().token;
  if (!token) throw new Error('FIRST_PARTY_SESSION_REQUIRED');
  return { Authorization: `Bearer ${token}`, 'X-CSRF-Token': sessionCsrf(token) };
}

export function targetId(target: Target) {
  switch (target.kind) {
    case 'workspace_draft': return target.draft_id;
    case 'connector_preparation': return target.preparation_id;
    case 'listing_version': return target.listing_version_id;
    default: return target.listing_id;
  }
}

const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
const nonempty = (value: unknown) => typeof value === 'string' && !!value.trim();

function matchesTarget(actual: Target, target: Target) {
  return actual.kind === target.kind && targetId(actual) === targetId(target);
}

const aiDraftSchema = {
  ...draftSchema,
  required: [...draftSchema.required, 'draft_id', 'missing_required_fields'],
  properties: {
    ...draftSchema.properties,
    draft_id: { type: 'string', minLength: 1 },
    missing_required_fields: { type: 'array', items: { type: 'string' } },
  },
};
const confirmedSchema = {
  ...confirmSchema,
  required: [...confirmSchema.required, 'card_sha256', 'attested_at'],
  properties: {
    ...confirmSchema.properties,
    card_sha256: publicSchema.properties.seller_declaration.properties.card_sha256,
    attested_at: publicSchema.properties.seller_declaration.properties.attested_at,
  },
};

function validState(data: SellerState, target: Target) {
  if (!data || !['none', 'waiting', 'approved', 'rejected', 'blocked'].includes(data.review_status) ||
      !strings(data.seller_visible_reason_codes) ||
      (data.active_confirmed_card_id !== null && !nonempty(data.active_confirmed_card_id)) ||
      (data.pending_confirm_action_id !== null && !nonempty(data.pending_confirm_action_id)) ||
      (data.publication_requires_confirmation !== undefined && typeof data.publication_requires_confirmation !== 'boolean')) {
    return false;
  }
  const draft = data.latest_ai_draft;
  const confirmed = data.latest_confirmed_card;
  const rights = data.model_weight_and_commercial_rights;
  const facts = data.platform_checked_facts;
  return (draft === null || (matchesProvenanceFields(aiDraftSchema, draft) &&
      nonempty(draft.draft_id) && matchesTarget(draft.target, target))) &&
    (confirmed === null || (matchesProvenanceFields(confirmedSchema, confirmed) && matchesTarget(confirmed.target, target))) &&
    (rights === undefined || matchesProvenanceFields(publicSchema.properties.model_weight_and_commercial_rights, rights)) &&
    (facts === undefined || matchesProvenanceFields(publicSchema.properties.platform_checked_facts, facts));
}

export async function readProvenance(target: Target, signal: AbortSignal) {
  try {
    const { data } = await api.get<SellerState>(path, {
      params: { target_kind: target.kind, target_id: targetId(target) }, signal, headers: sessionHeaders(),
    });
    if (!validState(data, target)) throw new Error('Invalid provenance state');
    return data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 404) return null;
    throw error;
  }
}

// Only the writable fields travel back. A draft can carry model, review and lineage metadata.
function writeFields(card: Draft): Draft {
  const { schema_version, target, source_and_creation, privacy_and_consent, freshness_and_exposure,
    rights_attestation_status, rights_evidence_ref, seller_notes } = card;
  return { schema_version, target, source_and_creation, privacy_and_consent, freshness_and_exposure,
    rights_attestation_status, rights_evidence_ref, seller_notes };
}

export interface AssistedDraft {
  draft_id: string;
  draft: Draft;
  missing_required_fields: string[];
  warnings: string[];
}

export async function assistProvenance(target: Target, locale: 'en' | 'zh-CN', source: string, signal: AbortSignal) {
  const { data } = await api.post<AssistedDraft>(path + '/assist', {
    target, locale, ...(source.trim() && { source_text: source }),
  }, { ...singleAttempt, signal, headers: sessionHeaders() });
  if (!nonempty(data?.draft_id) ||
      !matchesProvenanceFields(draftSchema, data.draft) || !strings(data.missing_required_fields) ||
      !strings(data.warnings) || !matchesTarget(data.draft.target, target)) {
    throw new Error('Invalid assisted draft');
  }
  return data;
}

export async function saveProvenanceDraft(card: Draft) {
  const { data } = await api.post<{ draft_id: string; missing_required_fields: string[] }>(
    path + '/draft', writeFields(card), { ...singleAttempt, headers: sessionHeaders() },
  );
  return data;
}

function previewFields(card: Completed) {
  return { ...writeFields(card), derived_from_attestation_id: card.derived_from_attestation_id };
}

export async function previewProvenance(card: Completed) {
  const { data } = await api.post<Preview>(path + '/preview', previewFields(card), {
    ...singleAttempt, headers: sessionHeaders(),
  });
  if (typeof data?.expected_card_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.expected_card_sha256) ||
    typeof data.preview_token !== 'string' || data.preview_token.length < 16 || data.preview_token.length > 256 ||
    (data.expires_at !== undefined && !Number.isFinite(Date.parse(data.expires_at))) ||
    !readProvenanceCard({ provenance_card: data.public_card }) ||
    data.public_card.seller_declaration.card_sha256 !== data.expected_card_sha256) throw new Error('Invalid provenance preview');
  return data;
}

export async function confirmProvenance(card: Completed, preview: Preview) {
  const { expected_card_sha256, preview_token } = preview;
  await api.post(path + '/confirm', { ...previewFields(card), expected_card_sha256, preview_token }, {
    ...singleAttempt, headers: sessionHeaders(),
  });
}

export function provenanceError(error: unknown) {
  const response = axios.isAxiosError(error) ? error.response : undefined;
  const detail = response?.data?.detail ?? response?.data?.error ?? response?.data;
  const code = typeof detail === 'string' ? detail : detail?.code ?? response?.data?.code;
  const issues = Array.isArray(detail) ? detail.map(issue => Array.isArray(issue?.loc)
    ? issue.loc.filter((part: unknown) => typeof part === 'string').join('.') : undefined) : [];
  const missing = detail?.missing_required_fields ?? detail?.details?.missing_required_fields ??
    response?.data?.missing_required_fields ?? issues;
  return {
    status: response?.status,
    code: typeof code === 'string' ? code : undefined,
    missing: Array.isArray(missing) ? missing.filter((field): field is string => typeof field === 'string') : [],
  };
}
