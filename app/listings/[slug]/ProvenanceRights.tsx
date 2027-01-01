'use client';

import type { ReactNode } from 'react';
import type { ProvenanceCard } from '@/lib/provenanceCard';
import FileHash from './FileHash';
import ProcurementDownload from './ProcurementDownload';

const completeness = {
  minimal_safety_only: 'Basic safety information only',
  partial: 'Partly complete',
  complete: 'Complete',
};
const eligibility = {
  green_eligible: 'Eligible under our screening rules',
  amber_reviewed: 'Reviewed by ai.market under our screening rules',
};
const labels: Record<string, string> = {
  unspecified: 'Not stated by the seller',
  first_party: 'Collected by the seller',
  licensed_third_party: 'Licensed from a third party',
  public_source_curated: 'Curated from public sources',
  synthetic_generated: 'Generated data',
  mixed: 'Mixed sources',
  human_only: 'Human only',
  synthetic_only: 'Synthetic only',
  hybrid: 'Human and synthetic',
  no_personal_data: 'No personal data',
  anonymized_deidentified: 'Anonymised or de-identified',
  consent_backed: 'Consent obtained',
  training_allowed: 'AI training allowed',
  evaluation_only: 'Evaluation only',
  no_ai_training: 'AI training prohibited',
  disclosed_clean: 'Seller reports no overlap',
  holdout_available: 'A separate test set is available',
  contains_public_benchmarks: 'Includes public benchmarks',
  never_public: 'Never public',
  partially_public: 'Partly public',
  public_catalog: 'Listed in a public catalogue',
  one_time: 'One-time release',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Annually',
  continuous: 'Continuous',
};
const mixing: Record<string, string> = {
  none: 'No',
  mixed: 'Yes, mixed with other data',
  synthetic_only: 'Yes, model output only',
  unspecified: labels.unspecified,
};
const notStated = 'Not stated';
const attestedTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});

function yesNo(value: boolean | null) {
  return value === null ? notStated : value ? 'Yes' : 'No';
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <section aria-label={title} className="space-y-3">
    <div>
      <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
      <p className="mt-1 text-sm leading-6 text-gray-600">{description}</p>
    </div>
    <dl className="divide-y divide-gray-100 border-t border-gray-200 text-sm leading-6">{children}</dl>
  </section>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid py-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-4 sm:py-3">
    <dt className="text-gray-600">{label}</dt>
    <dd className="min-w-0 font-medium text-gray-900 wrap-anywhere">{children}</dd>
  </div>;
}

function List({ items, name, hashes = false }: { items: string[]; name: string; hashes?: boolean }) {
  if (!items.length) return notStated;
  const rows = items.map((item, index) => hashes
    ? <FileHash key={index} hash={item} index={index} />
    : <li key={index}>{item || notStated}</li>);
  return <>
    <ul>{rows.slice(0, 3)}</ul>
    {rows.length > 3 && <details>
      <summary className="min-h-11 cursor-pointer py-2 text-indigo-700 underline">More {name} ({rows.length - 3})</summary>
      <ul>{rows.slice(3)}</ul>
    </details>}
  </>;
}

type BuyerCard = Omit<ProvenanceCard, 'schema_version' | 'seller_declaration'> & {
  seller_declaration: Pick<ProvenanceCard['seller_declaration'], 'attested_at' | 'rights_assurance_label' | 'seller_notes'>;
};

export default function ProvenanceRights({ card, listingId, slug }: {
  card: BuyerCard;
  listingId: string;
  slug: string;
}) {
  const {
    source_and_creation: source, privacy_and_consent: privacy, model_weight_and_commercial_rights: rights,
    freshness_and_exposure: freshness, seller_declaration: seller, platform_checked_facts: checks,
  } = card;
  const share = source.synthetic_share_pct;
  const hashCount = checks.file_hashes_total ?? checks.file_hashes.length;
  return <div className="space-y-6 sm:space-y-8">
    <div className="space-y-4 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 sm:p-6">
      {card.enterprise_procurement_ready ? <div>
        <span className="inline-block rounded-full bg-teal-100 px-3 py-1 text-sm font-semibold text-teal-900">
          Enterprise Procurement Ready
        </span>
        <p className="mt-2 text-sm leading-6 text-gray-800">The card is complete and passed screening. This does not provide legal clearance.</p>
      </div> : <p className="text-sm font-medium text-gray-700">{completeness[card.completeness_state]}</p>}
      <ProcurementDownload listingId={listingId} slug={slug} />
    </div>

    <Section title="Source and creation" description="The seller describes where the data came from and how it was created.">
      <Row label="Origin">{labels[source.origin_kind]}</Row>
      <Row label="Human and synthetic data">{labels[source.human_synthetic_split]}</Row>
      <Row label="Share of the data">{share === null ? notStated : `${100 - share}% human, ${share}% synthetic`}</Row>
      <Row label="Includes output from large AI models">{mixing[source.frontier_model_mixing]}</Row>
      <Row label="Model families"><List name="model families" items={source.frontier_model_families} /></Row>
    </Section>

    <Section title="Privacy and consent" description="The seller reports the privacy status and ai.market provides the cross-border screening result.">
      <Row label="Privacy status">{labels[privacy.privacy_consent_status]}</Row>
      <Row label="Cross-border eligibility">
        {privacy.cross_border_eligibility === null ? 'Not yet evaluated' : eligibility[privacy.cross_border_eligibility]}
        <p className="mt-1 font-normal text-gray-700">{privacy.eligibility_disclaimer}</p>
      </Row>
    </Section>

    <Section title="Model weights and commercial rights" description="The locked licence sets the terms for training and keeping model weights.">
      <Row label="AI rights">{labels[rights.ai_rights_scope]}</Row>
      <Row label="Commercial training allowed">{yesNo(rights.commercial_training_allowed)}</Row>
      <Row label="Keep trained model weights permanently">{yesNo(rights.permanent_model_weights_retained)}</Row>
      <Row label="Licence code">{rights.license_code}</Row>
      <Row label="Licence version">{rights.license_version}</Row>
      <Row label="Licence SHA-256"><code className="break-all text-xs leading-5">{rights.license_sha256}</code></Row>
      <Row label="Licence terms"><a className="text-indigo-700 underline" href="#listing-licence">View the Licence tab</a></Row>
    </Section>

    <Section title="Freshness and public exposure" description="The seller reports when the data was collected and where it has appeared.">
      <Row label="Collection start">{freshness.collection_window_start ?? notStated}</Row>
      <Row label="Collection end">{freshness.collection_window_end ?? notStated}</Row>
      <Row label="Refresh schedule">{labels[freshness.refresh_cadence]}</Row>
      <Row label="Edition">{freshness.edition_model || notStated}</Row>
      <Row label="Public web exposure">{labels[freshness.public_web_exposure]}</Row>
      <Row label="Benchmark overlap">{labels[freshness.contamination_attestation]}</Row>
      <Row label="Excluded benchmarks"><List name="exclusions" items={freshness.benchmark_exclusions} /></Row>
    </Section>

    <div className="space-y-4">
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 sm:p-6">
        <Section title="What the seller declares" description="The seller confirmed the information in this card.">
          <Row label="Attested by">Seller</Row>
          <Row label="Attested on"><time dateTime={seller.attested_at}>{attestedTime.format(new Date(seller.attested_at))} UTC</time></Row>
          <Row label="Rights assurance">{seller.rights_assurance_label}</Row>
          <Row label="Seller notes"><span dir="auto" className="whitespace-pre-wrap font-normal">{seller.seller_notes || notStated}</span></Row>
        </Section>
      </div>
      <div className="space-y-3 rounded-xl border border-indigo-200 bg-white p-4 sm:p-6">
        <Section title="What ai.market checked" description="ai.market records the results of its technical checks here.">
          <Row label="File hashes (SHA-256)">
            {hashCount > checks.file_hashes.length && <p className="mb-2 text-sm font-normal">
              Showing {checks.file_hashes.length} of {hashCount.toLocaleString('en-US')} file hashes. Download the procurement sheet for the full list.
            </p>}
            <List name="file hashes" items={checks.file_hashes} hashes />
          </Row>
          <Row label="Schema and row scan">{checks.schema_row_scan_status === 'verified' ? 'Verified' : 'Not run'}</Row>
          <Row label="Verified organisation domain">{checks.verified_org_domain || notStated}</Row>
          <Row label="Licence signature verified">{yesNo(checks.license_signature_verified)}</Row>
          <Row label="Storage region verified">{yesNo(checks.storage_region_proven)}</Row>
        </Section>
        <p className="text-sm leading-6 text-gray-700">{checks.disclaimer}</p>
      </div>
    </div>
  </div>;
}
