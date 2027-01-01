import publicSchema from '@/public/schemas/provenance-card-public.v1.json';

// Only the v1 schemas’ structural keywords are supported. Seller cross-field checks run separately.
type Rule = {
  type?: string | string[];
  const?: string;
  enum?: (string | null)[];
  required?: string[];
  properties?: Record<string, Rule>;
  items?: Rule;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: string;
};

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validFormat(value: string, format: string) {
  if (format === 'date') return validDate(value);
  if (format === 'uuid') return /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
  if (format === 'date-time') {
    return validDate(value.slice(0, 10)) &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value);
  }
  return false;
}

export function matchesProvenanceFields(rule: Rule, value: unknown): boolean {
  if (rule.const !== undefined) return value === rule.const;
  if (rule.enum) return rule.enum.some(item => item === value);
  if (value === null) return Array.isArray(rule.type) && rule.type.includes('null');
  const type = Array.isArray(rule.type) ? rule.type[0] : rule.type;
  switch (type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const fields = rule.properties!;
      return (rule.required ?? []).every(key => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, item]) => Object.hasOwn(fields, key) && matchesProvenanceFields(fields[key], item));
    }
    case 'array':
      return Array.isArray(value) && value.length <= (rule.maxItems ?? Infinity) &&
        value.every(item => matchesProvenanceFields(rule.items!, item));
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) &&
        value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
    case 'boolean':
      return typeof value === 'boolean';
    case 'string': {
      if (typeof value !== 'string') return false;
      const length = Array.from(value).length;
      return length >= (rule.minLength ?? 0) && length <= (rule.maxLength ?? Infinity) &&
        (!rule.pattern || new RegExp(rule.pattern).test(value)) &&
        (!rule.format || validFormat(value, rule.format));
    }
    default:
      return false;
  }
}

export interface ProvenanceCard {
  schema_version: string;
  source_and_creation: {
    origin_kind: string;
    human_synthetic_split: string;
    synthetic_share_pct: number | null;
    frontier_model_mixing: string;
    frontier_model_families: string[];
  };
  privacy_and_consent: {
    privacy_consent_status: string;
    cross_border_eligibility: 'green_eligible' | 'amber_reviewed' | null;
    eligibility_disclaimer: string;
  };
  model_weight_and_commercial_rights: {
    ai_rights_scope: string;
    commercial_training_allowed: boolean | null;
    permanent_model_weights_retained: boolean | null;
    license_code: string;
    license_version: string;
    license_sha256: string;
  };
  freshness_and_exposure: {
    collection_window_start: string | null;
    collection_window_end: string | null;
    contamination_attestation: string;
    benchmark_exclusions: string[];
    public_web_exposure: string;
    refresh_cadence: string;
    edition_model: string | null;
  };
  seller_declaration: {
    status: 'seller_confirmed';
    rights_attestation_status: 'self_attested' | 'documented';
    rights_assurance_label: string;
    seller_notes: string | null;
    attested_at: string;
    card_sha256: string;
    attestation_id?: string;
  };
  platform_checked_facts: {
    file_hashes: string[];
    file_hashes_total?: number;
    schema_row_scan_status: 'verified' | 'not_run';
    verified_org_domain: string | null;
    license_signature_verified: boolean;
    storage_region_proven: boolean;
    disclaimer: string;
  };
  completeness_state: 'minimal_safety_only' | 'partial' | 'complete';
  enterprise_procurement_ready: boolean;
}

export function readProvenanceCard(listing: { provenance_card?: unknown }): ProvenanceCard | null {
  const card = listing.provenance_card;
  return matchesProvenanceFields(publicSchema, card) ? card as ProvenanceCard : null;
}
