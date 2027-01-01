import type { ProvenanceCard } from '@/lib/provenanceCard';

export const fullCard: ProvenanceCard = {
  schema_version: 'ai_market.provenance_card.v1',
  source_and_creation: {
    origin_kind: 'mixed', human_synthetic_split: 'hybrid', synthetic_share_pct: 25,
    frontier_model_mixing: 'mixed', frontier_model_families: ['gpt', 'claude', 'gemini', 'llama'],
  },
  privacy_and_consent: {
    privacy_consent_status: 'consent_backed', cross_border_eligibility: 'green_eligible',
    eligibility_disclaimer: 'Eligibility status reflects automated/internal screening rules (including dual-use, price/rights, and policy checks) at time of evaluation, not legal clearance or insurance.',
  },
  model_weight_and_commercial_rights: {
    ai_rights_scope: 'training_allowed', commercial_training_allowed: true,
    permanent_model_weights_retained: true, license_code: 'standard', license_version: '1.1',
    license_sha256: 'a83d429b'.repeat(8),
  },
  freshness_and_exposure: {
    collection_window_start: '2025-01-01', collection_window_end: '2025-12-31',
    contamination_attestation: 'disclosed_clean', benchmark_exclusions: ['MMLU', 'GSM8K', 'HumanEval', 'HellaSwag'],
    public_web_exposure: 'partially_public', refresh_cadence: 'quarterly', edition_model: '2025 edition',
  },
  seller_declaration: {
    status: 'seller_confirmed', rights_attestation_status: 'documented',
    rights_assurance_label: 'Seller-supplied documentation (not independently verified)',
    seller_notes: 'We collected the original records from participating retailers in Spain.',
    attested_at: '2026-01-12T10:30:00+00:00', card_sha256: 'b'.repeat(64),
    attestation_id: '13dc7fa8-7697-4e51-9928-a769f5ac51dc',
  },
  platform_checked_facts: {
    file_hashes: ['0bc1f4a8', 'aafe7313', 'ed440955', 'b690c960'].map(value => value.repeat(8)),
    schema_row_scan_status: 'verified', verified_org_domain: 'retail.example',
    license_signature_verified: true, storage_region_proven: false,
    disclaimer: 'Platform checks verify technical integrity and locked license metadata only; not independent legal verification or insurance.',
  },
  completeness_state: 'complete', enterprise_procurement_ready: true,
};

export const nullEligibility: ProvenanceCard = {
  ...fullCard, enterprise_procurement_ready: false,
  privacy_and_consent: { ...fullCard.privacy_and_consent, cross_border_eligibility: null },
};

export const minimalCard: ProvenanceCard = {
  ...nullEligibility, completeness_state: 'minimal_safety_only',
  source_and_creation: {
    origin_kind: 'unspecified', human_synthetic_split: 'unspecified', synthetic_share_pct: null,
    frontier_model_mixing: 'unspecified', frontier_model_families: [],
  },
  privacy_and_consent: { ...nullEligibility.privacy_and_consent, privacy_consent_status: 'unspecified' },
  model_weight_and_commercial_rights: {
    ...fullCard.model_weight_and_commercial_rights, ai_rights_scope: 'unspecified',
    commercial_training_allowed: false, permanent_model_weights_retained: null,
  },
  freshness_and_exposure: {
    collection_window_start: null, collection_window_end: null, contamination_attestation: 'unspecified',
    benchmark_exclusions: [], public_web_exposure: 'unspecified', refresh_cadence: 'unspecified', edition_model: null,
  },
  seller_declaration: {
    status: 'seller_confirmed', rights_attestation_status: 'self_attested',
    rights_assurance_label: 'Seller self-attested', seller_notes: null,
    attested_at: '2026-01-12T10:30:00Z', card_sha256: 'b'.repeat(64),
  },
  platform_checked_facts: {
    ...fullCard.platform_checked_facts, file_hashes: [], schema_row_scan_status: 'not_run',
    verified_org_domain: null, license_signature_verified: false,
  },
};

export const chineseNotes = '数据来自经授权的零售商。';
export const hostileNotes = '<img src=x onerror=alert(1)><script>alert(1)</script> [link](javascript:alert(1))';
export const unknownField = { ...fullCard, reviewer_user_id: 'private-value' };
