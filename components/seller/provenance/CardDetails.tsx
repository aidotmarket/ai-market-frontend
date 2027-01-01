import type { ReactNode } from 'react';
import { safetyKeys, type Completed } from '@/api/sellerProvenance';
import type { ProvenanceCard } from '@/lib/provenanceCard';
import { useText } from './Form';
import { countryName, optionLabel, toAnswers, type Field } from './fields';
import { copy, type TextKey } from './copy';

type Row = [TextKey, ReactNode];

function Rows({ title, rows, zh }: { title: TextKey; rows: Row[]; zh: boolean }) {
  const t = useText(zh);
  return <section className="space-y-2">
    <h4 className="font-semibold text-gray-900">{t(title)}</h4>
    <dl className="divide-y divide-gray-100 border-t border-gray-200">
      {rows.map(([key, value]) => <div key={key} className="grid gap-1 py-2 sm:grid-cols-2 sm:gap-4">
        <dt className="text-gray-600">{t(key)}</dt>
        <dd className="min-w-0 font-medium whitespace-pre-wrap wrap-anywhere" dir="auto">{value || t('unspecified')}</dd>
      </div>)}
    </dl>
  </section>;
}

export default function CardDetails({ card, zh, publicCard, listingTitle }: {
  listingTitle?: string; card: Completed; zh: boolean; publicCard?: ProvenanceCard;
}) {
  const t = useText(zh);
  const privateAnswers = toAnswers(card);
  const answers = publicCard ? toAnswers(publicCard) : privateAnswers;
  const selected = (key: Field, values = answers): Row => [key, t(optionLabel(key, values[key] ?? 'unspecified'))];
  const yesNo = (value: boolean | null) => t(value === null ? 'unspecified' : value ? 'yes' : 'no');
  const rights = publicCard?.model_weight_and_commercial_rights;
  const facts = publicCard?.platform_checked_facts;
  const share = (publicCard ?? card).source_and_creation.synthetic_share_pct;
  return <div className="space-y-5 text-sm leading-6">
    <Rows title="target" zh={zh} rows={[[card.target.kind, listingTitle?.trim() || t(card.target.kind === 'workspace_draft' ? 'draftListing' : 'thisListing')]]} />
    <section className="space-y-4 rounded-xl border border-indigo-200 p-3 sm:p-5">
      <h3 className="text-lg font-semibold text-indigo-950">{t('publicView')}</h3>
      <Rows title="source" zh={zh} rows={[
        selected('origin_kind'), selected('human_synthetic_split'),
        ['previewShare', share == null ? null : <>{100 - share}% {t('human')}, {share}% {t('synthetic')}</>],
        selected('frontier_model_mixing'), ['frontier_model_families', answers.frontier_model_families],
      ]} />
      <Rows title="privacy" zh={zh} rows={[selected('privacy_consent_status'),
        ['screening', t(publicCard?.privacy_and_consent.cross_border_eligibility ?? 'notEvaluated')]]} />
      {publicCard && <p>{publicCard.privacy_and_consent.eligibility_disclaimer}</p>}
      <Rows title="freshness" zh={zh} rows={[
        ['collection_window_start', answers.collection_window_start], ['collection_window_end', answers.collection_window_end],
        ['edition', publicCard?.freshness_and_exposure.edition_model],
        selected('refresh_cadence'), selected('public_web_exposure'), selected('contamination_attestation'),
        ['benchmark_exclusions', answers.benchmark_exclusions],
      ]} />
      <Rows title="declaration" zh={zh} rows={[selected('rights_attestation_status'), ['seller_notes', answers.seller_notes]]} />
      <div className="space-y-4 rounded-lg bg-indigo-50 p-3">
        <h4 className="font-semibold">{t('platform')}</h4>
        {!publicCard && <p>{t('after')}</p>}
        {rights && <Rows title="licence" zh={zh} rows={[
          ['aiRights', t(Object.hasOwn(copy, rights.ai_rights_scope) ? rights.ai_rights_scope as TextKey : 'unspecified')],
          ['commercial', yesNo(rights.commercial_training_allowed)], ['weights', yesNo(rights.permanent_model_weights_retained)],
          ['licenceCode', rights.license_code], ['licenceVersion', rights.license_version], ['licenceHash', rights.license_sha256],
        ]} />}
        {facts && <><Rows title="checks" zh={zh} rows={[
          ['hashes', facts.file_hashes.join('\n')], ['scan', t(facts.schema_row_scan_status === 'verified' ? 'verified' : 'notRun')],
          ['domain', facts.verified_org_domain], ['signature', yesNo(facts.license_signature_verified)],
          ['region', yesNo(facts.storage_region_proven)],
        ]} /><p className="wrap-anywhere">{facts.disclaimer}</p></>}
      </div>
    </section>
    <section className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-3 sm:p-5">
      <h3 className="text-lg font-semibold">{t('privateView')}</h3>
      <Rows title="safety" zh={zh} rows={[
        ...safetyKeys.map(key => selected(key, privateAnswers)),
        ['entity_jurisdiction', countryName(privateAnswers.entity_jurisdiction)],
        selected('export_attestation', privateAnswers), ['rights_evidence_ref', card.rights_evidence_ref],
      ]} />
    </section>
  </div>;
}
