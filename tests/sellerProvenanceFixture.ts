import { safetyKeys, type AssistedDraft, type Completed, type SellerState, type Preview } from '@/api/sellerProvenance';
import { fullCard } from './provenanceFixture';

export const target = { kind: 'workspace_draft', draft_id: '15722e17-79a5-43eb-9a9c-f57c73338413' } as const;
const { edition_model: _edition, ...freshness } = fullCard.freshness_and_exposure;
export const card: Completed = {
  schema_version: 'ai_market.provenance_card.v1', target,
  source_and_creation: fullCard.source_and_creation,
  privacy_and_consent: {
    privacy_consent_status: 'consent_backed',
    entity_jurisdiction: 'ES', export_attestation: 'confirmed_export_lawful',
    safety_declarations: {
      public_road_driving_or_hd_maps: false, biometrics: true, genomics_or_clinical_health: false,
      scraped_platform_data: false, regulated_personal_data: false,
    },
  },
  freshness_and_exposure: freshness, rights_attestation_status: 'documented',
  rights_evidence_ref: 'Private agreement 102', seller_notes: fullCard.seller_declaration.seller_notes,
};

export const empty: SellerState = {
  latest_ai_draft: null, latest_confirmed_card: null, review_status: 'none',
  active_confirmed_card_id: null, seller_visible_reason_codes: [], pending_confirm_action_id: null,
};
export const ai: SellerState = {
  ...empty,
  latest_ai_draft: {
    ...card, draft_id: 'd1b3c047-8ae6-4f3a-ad3c-8f03098143ab', draft_model: 'allai',
    privacy_and_consent: {
      ...card.privacy_and_consent,
      safety_declarations: { ...card.privacy_and_consent.safety_declarations, genomics_or_clinical_health: null },
    }, missing_required_fields: ['decl_genomics_or_clinical_health'],
  },
};
export const receipt: Preview = {
  public_card: fullCard,
  expected_card_sha256: fullCard.seller_declaration.card_sha256, preview_token: 'opaque-preview-token',
  expires_at: new Date(Date.now() + 900_000).toISOString(),
};

export const assisted: AssistedDraft = {
  draft_id: '615df152-3f9f-45bf-91eb-46bbcd424522',
  draft: {
    ...card,
    privacy_and_consent: {
      ...card.privacy_and_consent,
      safety_declarations: Object.fromEntries(safetyKeys.map(key => [key, null])),
    },
  },
  missing_required_fields: safetyKeys.map(key => 'decl_' + key),
  warnings: ['Check the collection dates.'],
};
