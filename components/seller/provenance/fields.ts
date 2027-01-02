import { safetyKeys, type Draft, type Completed, type Target } from '@/api/sellerProvenance';
import type { ProvenanceCard } from '@/lib/provenanceCard';
import { SELLER_COUNTRIES } from '@/api/sellerLegalIdentityCountries';
import { copy, type TextKey } from './copy';

export const options = {
  origin_kind: ['first_party', 'licensed_third_party', 'public_source_curated', 'synthetic_generated', 'mixed'],
  human_synthetic_split: ['human_only', 'synthetic_only', 'hybrid'],
  frontier_model_mixing: ['none', 'mixed', 'synthetic_only'],
  privacy_consent_status: ['no_personal_data', 'anonymized_deidentified', 'consent_backed'],
  refresh_cadence: ['one_time', 'monthly', 'quarterly', 'annual', 'continuous'],
  public_web_exposure: ['never_public', 'partially_public', 'public_catalog'],
  contamination_attestation: ['disclosed_clean', 'holdout_available', 'contains_public_benchmarks'],
  rights_attestation_status: ['self_attested', 'documented'],
} satisfies Record<string, TextKey[]>;

export type SelectField = keyof typeof options;
export type Field = SelectField | typeof safetyKeys[number] | 'entity_jurisdiction' | 'export_attestation' |
  'synthetic_share_pct' | 'frontier_model_families' | 'collection_window_start' | 'collection_window_end' |
  'benchmark_exclusions' | 'rights_evidence_ref' | 'seller_notes';
export type Answers = Partial<Record<Field, string>>;
const privateAnswers = [...safetyKeys, 'entity_jurisdiction', 'export_attestation'] as const;
export const required = [...privateAnswers, 'rights_attestation_status'] as const;
export const isPrivateAnswer = (key: Field) => privateAnswers.some(field => field === key);
export const countryName = (code?: string) => SELLER_COUNTRIES.find(country => country.code === code)?.name;

export const optional = (Object.keys(options) as SelectField[]).filter(key => key !== 'rights_attestation_status');

export function optionLabel(field: Field, value: string): TextKey {
  if (field === 'frontier_model_mixing' && value === 'mixed') return 'mixedOutput';
  if (field === 'frontier_model_mixing' && value === 'synthetic_only') return 'onlyOutput';
  return Object.hasOwn(copy, value) ? value as TextKey : 'unspecified';
}

export function toAnswers(card: Draft | ProvenanceCard): Answers {
  const source = card.source_and_creation;
  const privacy = card.privacy_and_consent;

  const fresh = card.freshness_and_exposure;
  const answers: Answers = {
    origin_kind: source.origin_kind,
    human_synthetic_split: source.human_synthetic_split,
    synthetic_share_pct: source.synthetic_share_pct?.toString(),
    frontier_model_mixing: source.frontier_model_mixing,
    frontier_model_families: source.frontier_model_families.join(', '),
    privacy_consent_status: privacy.privacy_consent_status,
    collection_window_start: fresh.collection_window_start ?? undefined,
    collection_window_end: fresh.collection_window_end ?? undefined,
    refresh_cadence: fresh.refresh_cadence,
    public_web_exposure: fresh.public_web_exposure,
    contamination_attestation: fresh.contamination_attestation,
    benchmark_exclusions: fresh.benchmark_exclusions.join('\n'),
  };
  if (!('target' in card)) {
    return {
      ...answers, rights_attestation_status: card.seller_declaration.rights_attestation_status,
      seller_notes: card.seller_declaration.seller_notes ?? undefined,
    };
  }
  answers.rights_attestation_status = card.rights_attestation_status;
  answers.seller_notes = card.seller_notes ?? undefined;
  answers.rights_evidence_ref = card.rights_evidence_ref ?? undefined;
  answers.entity_jurisdiction = card.privacy_and_consent.entity_jurisdiction ?? undefined;
  answers.export_attestation = card.privacy_and_consent.export_attestation ?? undefined;
  for (const key of safetyKeys) {
    const value = card.privacy_and_consent.safety_declarations?.[key];
    if (typeof value === 'boolean') answers[key] = value ? 'yes' : 'no';
  }
  return answers;
}

export function initialAnswers(card: Draft | null, ai: boolean) {
  const answers = card ? toAnswers(card) : {};
  const suggestions: Answers = {};
  for (const field of Object.keys(answers) as Field[]) {
    const value = answers[field];
    if (ai && value && value !== 'unspecified') suggestions[field] = value;
    if (required.some(key => key === field)) delete answers[field];
  }
  return { answers, suggestions };
}

export function acceptSuggestions(answers: Answers, suggestions: Answers) {
  const next = { ...answers };
  const remaining = { ...suggestions };
  for (const field of Object.keys(remaining) as Field[]) {
    if (isPrivateAnswer(field)) continue;
    next[field] = remaining[field];
    delete remaining[field];
  }
  return { answers: next, suggestions: remaining };
}

export function needsFamilies(answers: Answers) {
  return answers.frontier_model_mixing === 'mixed' || answers.frontier_model_mixing === 'synthetic_only';
}

export function change(answers: Answers, field: Field, value: string) {
  const next = { ...answers, [field]: value };
  if (field === 'human_synthetic_split') {
    if (value !== 'hybrid') delete next.synthetic_share_pct;
    if (value === 'human_only' && needsFamilies(next)) next.frontier_model_mixing = 'unspecified';
  }
  if (!needsFamilies(next)) delete next.frontier_model_families;
  if (field === 'rights_attestation_status' && value !== 'documented') delete next.rights_evidence_ref;
  return next;
}

export const families = (answers: Answers) => (answers.frontier_model_families ?? '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
const exclusions = (answers: Answers) => (answers.benchmark_exclusions ?? '').split('\n').map(s => s.trim()).filter(Boolean);

export function problems(answers: Answers, draft = false) {
  const errors: Partial<Record<Field, TextKey>> = {};
  for (const field of required) {
    if (!answers[field] && (!draft || field === 'rights_attestation_status')) errors[field] = 'missing';
  }
  if (answers.entity_jurisdiction && !countryName(answers.entity_jurisdiction)) errors.entity_jurisdiction = 'countryHelp';
  const hybrid = answers.human_synthetic_split === 'hybrid';
  if (hybrid ? !/^(?:\d{1,2}|100)$/.test(answers.synthetic_share_pct ?? '') : !!answers.synthetic_share_pct) {
    errors.synthetic_share_pct = 'shareError';
  }
  if (needsFamilies(answers)) {
    const list = families(answers);
    if (!list.length || list.length > 16 || list.some(item => !/^[a-z0-9._-]{1,32}$/.test(item))) {
      errors.frontier_model_families = 'familiesHelp';
    }
    if (answers.human_synthetic_split === 'human_only') errors.frontier_model_mixing = 'humanError';
  } else if (answers.frontier_model_families) {
    errors.frontier_model_families = 'familiesHelp';
  }
  if (answers.collection_window_end && answers.collection_window_start &&
      answers.collection_window_end < answers.collection_window_start) errors.collection_window_end = 'dateError';
  const excluded = exclusions(answers);
  if (excluded.length > 32 || excluded.some(name => Array.from(name).length > 64)) errors.benchmark_exclusions = 'exclusionsHelp';
  if ((answers.rights_attestation_status === 'self_attested' && answers.rights_evidence_ref) ||
      (answers.rights_attestation_status === 'documented' &&
       (!answers.rights_evidence_ref?.trim() || Array.from(answers.rights_evidence_ref).length > 256))) {
    errors.rights_evidence_ref = 'referenceHelp';
  }
  if (Array.from(answers.seller_notes ?? '').length > 500) errors.seller_notes = 'notesHelp';
  return errors;
}

export function buildDraft(target: Target, answers: Answers): Draft {
  const value = (key: SelectField) => answers[key] || 'unspecified';
  return {
    schema_version: 'ai_market.provenance_card.v1', target,
    source_and_creation: {
      origin_kind: value('origin_kind'),
      human_synthetic_split: value('human_synthetic_split'),
      synthetic_share_pct: answers.human_synthetic_split === 'hybrid' ? Number(answers.synthetic_share_pct) : null,
      frontier_model_mixing: value('frontier_model_mixing'),
      frontier_model_families: needsFamilies(answers) ? families(answers) : [],
    },
    privacy_and_consent: {
      privacy_consent_status: value('privacy_consent_status'),
      entity_jurisdiction: answers.entity_jurisdiction || null,
      export_attestation: answers.export_attestation as Draft['privacy_and_consent']['export_attestation'] || null,
      safety_declarations: Object.fromEntries(safetyKeys.map(key => [key, answers[key] ? answers[key] === 'yes' : null])),
    },
    freshness_and_exposure: {
      collection_window_start: answers.collection_window_start || null,
      collection_window_end: answers.collection_window_end || null,
      refresh_cadence: value('refresh_cadence'),
      public_web_exposure: value('public_web_exposure'),
      contamination_attestation: value('contamination_attestation'),
      benchmark_exclusions: exclusions(answers),
    },
    rights_attestation_status: answers.rights_attestation_status as Draft['rights_attestation_status'],
    rights_evidence_ref: answers.rights_attestation_status === 'documented' ? answers.rights_evidence_ref?.trim() : null,
    seller_notes: answers.seller_notes || null,
  };
}

export function completedCard(target: Target, answers: Answers, draftId?: string): Completed {
  if (Object.keys(problems(answers)).length) throw new Error('Incomplete card');
  return { ...buildDraft(target, answers), derived_from_attestation_id: draftId } as Completed;
}

export function fieldName(path: string): Field | undefined {
  const name = path.split(/[./]/).at(-1)?.replace(/^decl_/, '');
  return name && (required.some(key => key === name) || optional.some(key => key === name) ||
    ['synthetic_share_pct', 'frontier_model_families', 'collection_window_start', 'collection_window_end',
      'benchmark_exclusions', 'rights_evidence_ref', 'seller_notes'].includes(name)) ? name as Field : undefined;
}
