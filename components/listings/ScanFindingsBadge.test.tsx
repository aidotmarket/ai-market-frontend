// @vitest-environment jsdom

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PublishedScanFindings, ScanFindings, SellerScanFindings, VerificationObjectId } from '@/types';
import ScanFindingsBadge, { decodeHtmlEscapeEntities } from './ScanFindingsBadge';

const ATTESTATION = "On 2026-08-23 12:00:00 UTC, at the data owner's authorization and expense, ai.market directed AIM Data to scan the seller-designated source for this listing inside the owner's environment; the structural facts below were computed by ai.market-authored conduit code executed by the owner's AIM Data installation, and the findings are published unedited.";
const DISCLAIMER = 'This is a seller-published, point-in-time scan of what the seller-designated source exposed through AIM Data on 2026-08-23; the source may change at any time, and this is not a continuing audit, warranty, compliance certification, or guarantee that data delivered later will match or remain available, accurate, complete, or unchanged. Verification does not assess data accuracy, legality, or fitness for any purpose.';
const OBJECT_ID = 'a'.repeat(64) as VerificationObjectId;

type V1Findings = Extract<PublishedScanFindings, { artifact_version: 'data-verification-public-artifact-v1' }>;

function makePublishedFindings(overrides: Partial<V1Findings> = {}): V1Findings {
  return {
    publication_state: 'PUBLISHED',
    artifact_version: 'data-verification-public-artifact-v1',
    verification_series_id: '11111111-1111-4111-8111-111111111111',
    epoch_id: '22222222-2222-4222-8222-222222222222',
    listing_id: '33333333-3333-4333-8333-333333333333',
    title: 'Scan findings — 2026-08-23',
    scan_date_utc: '2026-08-23T12:00:00Z',
    scanned_at_utc: '2026-08-23T11:59:58Z',
    completed_at_utc: '2026-08-23T12:00:00Z',
    duration_ms: 2000,
    published_at_utc: '2026-08-23T12:01:00Z',
    spec: {
      id: 'scan-spec-v1',
      version: '1',
      hash: 'b'.repeat(64),
      depth_class: 'complete_standard_v1',
      canonicalization_version: 'python-json-sort-compact-v1',
    },
    execution: {
      agent_version: 'aim-data-1.0.0',
      connector_type: 'eolymp',
      connector_version: 'eolymp-v1',
      content_sha256_reference: 'c'.repeat(12),
    },
    methods: {
      row_count_algorithm_version: 'exact-v1',
      distinct_algorithm_version: 'hll-sha256-v1',
      histogram_version: 'fixed-buckets-v1',
      numeric_bucket_version: 'fixed-buckets-v1',
    },
    coverage: {
      objects_discovered: 2,
      objects_scanned: 1,
      objects_skipped_by_reason: {
        permission_denied: 1,
        unsupported_type: 0,
        timeout: 0,
      },
      skipped: [{ object_id: 'd'.repeat(64) as VerificationObjectId, reason: 'permission_denied' }],
    },
    deterministic_facts: [{
      object_id: OBJECT_ID,
      columns: [{
        position: 0,
        null_rate: '0.125000',
        approx_distinct_count: {
          algorithm: 'hll-sha256-v1',
          estimate: 7,
          relative_error_ppm: 1200,
        },
        length_histogram: [1, 2, 3],
        numeric_range_buckets: 'suppressed_low_occupancy',
      }],
    }],
    fingerprint_hash: 'e'.repeat(64),
    narrative_state: 'grounded',
    narrative: 'The dataset&#x27;s A &amp; B source contains one readable object.',
    listing_claim_comparison: 'The listing says &quot;A &amp; B&quot;; one object was scanned and one was skipped.',
    narrative_notice: null,
    seller_context_provided: true,
    preview_requested: true,
    schema_preview: [{
      object_id: OBJECT_ID,
      columns: [{ name: '&lt;script&gt;alert(1)&lt;/script&gt;', type: 'string' }],
    }],
    row_counts: [{ object_id: OBJECT_ID, count: 12, method: 'exact' }],
    attestation: ATTESTATION,
    disclaimer: DISCLAIMER,
    ...overrides,
  };
}

function render(scanFindings: ScanFindings | SellerScanFindings | null): string {
  return renderToStaticMarkup(<ScanFindingsBadge scanFindings={scanFindings} />);
}

function renderText(scanFindings: ScanFindings | SellerScanFindings | null): string {
  document.body.innerHTML = render(scanFindings);
  return document.body.textContent ?? '';
}

describe('ScanFindingsBadge', () => {
  it('renders the complete published artifact, D8 fields, coverage, and exact public wording', () => {
    const findings = makePublishedFindings();
    const html = render(findings);

    for (const expected of [
      findings.title,
      findings.scan_date_utc,
      findings.scanned_at_utc,
      findings.completed_at_utc,
      String(findings.duration_ms),
      findings.published_at_utc,
      findings.artifact_version,
      findings.verification_series_id,
      findings.epoch_id,
      findings.listing_id,
      findings.spec.id,
      findings.spec.hash,
      findings.spec.depth_class,
      findings.spec.canonicalization_version,
      findings.execution.agent_version,
      findings.execution.connector_type,
      findings.execution.connector_version,
      'Content SHA-256 reference',
      'c'.repeat(12),
      findings.fingerprint_hash,
      findings.methods.row_count_algorithm_version,
      findings.methods.distinct_algorithm_version,
      findings.methods.histogram_version,
      findings.methods.numeric_bucket_version,
      DISCLAIMER,
      'Objects discovered',
      'Objects scanned',
      'permission_denied',
      '0.125000',
      'hll-sha256-v1',
      '1200',
      'method: exact',
    ]) {
      expect(html).toContain(expected);
    }
    expect(html).toContain(ATTESTATION.replaceAll("'", '&#x27;'));
    expect(html).toContain('View full report');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');

    const text = renderText(findings);
    expect(text).toContain("The dataset's A & B source contains one readable object.");
    expect(text).toContain('The listing says "A & B"; one object was scanned and one was skipped.');
    expect(text).toContain('<script>alert(1)</script>');
    expect(document.body.querySelector('script')).toBeNull();
  });

  it('preserves both hash rows for v1 artifacts', () => {
    renderText(makePublishedFindings());
    const fields = Object.fromEntries(Array.from(document.body.querySelectorAll('dt'), dt => [
      dt.textContent, dt.nextElementSibling?.textContent,
    ]));

    expect(fields['Spec SHA-256']).toBe('b'.repeat(64));
    expect(fields['Content SHA-256 reference']).toBe('c'.repeat(12));
  });

  it('omits both hash rows for v2 artifacts without them', () => {
    const { spec, execution, ...base } = makePublishedFindings();
    const { hash: _hash, ...v2Spec } = spec;
    const { content_sha256_reference: _reference, ...v2Execution } = execution;
    const findings: PublishedScanFindings = {
      ...base,
      artifact_version: 'data-verification-public-artifact-v2',
      spec: v2Spec,
      execution: v2Execution,
    };
    const text = renderText(findings);

    expect(text).toContain('data-verification-public-artifact-v2');
    expect(text).toContain('Report provenance');
    expect(text).not.toContain('Spec SHA-256');
    expect(text).not.toContain('Content SHA-256 reference');
    expect(text).not.toMatch(/\b(?:undefined|null)\b/);
  });

  it.each(['', undefined, null, 0, false])('omits empty or non-string hashes (%s)', value => {
    const findings = makePublishedFindings();
    // Exercise malformed wire values without widening the supported string types.
    Object.assign(findings.spec, { hash: value });
    Object.assign(findings.execution, { content_sha256_reference: value });
    const text = renderText(findings);

    expect(text).not.toContain('Spec SHA-256');
    expect(text).not.toContain('Content SHA-256 reference');
    expect(text).not.toMatch(/\b(?:undefined|null)\b/);
  });

  it('decodes only the five entities emitted by Python html.escape', () => {
    expect(decodeHtmlEscapeEntities('&amp; &lt; &gt; &#x27; &quot; &nbsp; &#39;'))
      .toBe('& < > \' " &nbsp; &#39;');
  });

  it('renders only the exact withdrawal marker inside the backend window', () => {
    const marker = 'Scan findings withdrawn by seller on 2026-08-23';
    const html = render({
      publication_state: 'WITHDRAWN',
      withdrawn_at_utc: '2026-08-23T12:00:00Z',
      marker,
    });

    expect(html).toContain(`>${marker}</time>`);
    expect(html).not.toContain('View full report');
    expect(html).not.toContain('Report provenance');
  });

  it('renders nothing for a withdrawn artifact after the backend window', () => {
    expect(render(null)).toBe('');
  });

  it('renders only the later active artifact after supersession', () => {
    const html = render(makePublishedFindings({
      epoch_id: '44444444-4444-4444-8444-444444444444',
      title: 'Scan findings — 2026-08-24',
      narrative: 'Later active artifact narrative.',
    }));

    expect(html).toContain('Scan findings — 2026-08-24');
    expect(html).toContain('Later active artifact narrative.');
    expect(html).not.toContain('22222222-2222-4222-8222-222222222222');
  });

  it('renders nothing when public scan findings are absent', () => {
    expect(render(null)).toBe('');
  });

  it('does not derive D8 content when the backend omits it', () => {
    const findings = makePublishedFindings({
      preview_requested: false,
      schema_preview: undefined,
      row_counts: undefined,
    });
    const html = render(findings);

    expect(html).not.toContain('Schema preview and row counts');
    expect(html).not.toContain('method: exact');
  });

  it('contains no score or unqualified truth, accuracy, compliance, fitness, monitoring, or delivery claim', () => {
    const html = render(makePublishedFindings()).toLowerCase();
    const forbiddenClaims = [
      'quality score',
      'truth status',
      'certified accurate',
      'guaranteed accurate',
      'compliant data',
      'fit for purpose',
      'continuously monitored',
      'will match the scanned artifact',
    ];

    for (const forbidden of forbiddenClaims) {
      expect(html).not.toContain(forbidden);
    }
    expect(html).not.toMatch(/\bverified\b/);
    expect(html).toContain('does not assess data accuracy');
    expect(html).toContain('not a continuing audit, warranty, compliance certification, or guarantee');
  });
});

describe('S1791 immutable server-supplied provenance', () => {
  it.each([
    ['gateway', 'self-hosted AIM Data gateway'],
    ['aws', 'AWS account'],
    ['r2', 'Cloudflare account'],
    ['cloudflare', 'Cloudflare account'],
  ] as const)('renders %s copy verbatim with its covered version', (kind, environment) => {
    const provenance = `Facts computed in the seller's own ${environment}`;
    const attestation = `On 2026-08-23 12:00:00 UTC, at the data owner's authorization and expense, ai.market directed a scan of the seller-designated source for this listing inside the owner's own ${environment}; the structural facts below were computed by ai.market-authored open-source scanner code (version 1.2.3) executed in that owner-controlled environment, and the findings are published unedited.`;
    const disclaimer = `This is a seller-published, point-in-time scan of what the seller-designated source exposed to the scanner in the owner's own ${environment} on 2026-08-23; the source may change at any time, and this is not a continuing audit, warranty, compliance certification, or guarantee that data delivered later will match or remain available, accurate, complete, or unchanged. Verification does not assess data accuracy, legality, or fitness for any purpose.`;
    const artifact = makePublishedFindings({ provenance_label: provenance, attestation, disclaimer });
    artifact.spec.listing_version_id = 'frozen-listing-version';
    artifact.execution = { ...artifact.execution, runner_kind: kind, scanner_version: '1.2.3', connector_type: kind === 'aws' ? 'aws_s3_verifier' : kind === 'cloudflare' ? 'r2_verifier' : 'aim_gateway', connector_version: kind === 'aws' ? 'aws_s3_verifier-v1' : kind === 'cloudflare' ? 'r2_verifier-v1' : 'aim_gateway-v1' };
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<ScanFindingsBadge scanFindings={artifact} />);
    expect(container.textContent).toContain(provenance);
    expect(container.textContent).toContain(attestation);
    expect(container.textContent).toContain(disclaimer);
    expect(container.textContent).toContain('Covered listing version IDfrozen-listing-version');
    expect(container.textContent).toContain('Scanner version1.2.3');
  });
});


describe.each(['PUBLISHED', 'NOT_PUBLISHED'] as const)('optional scan text in %s findings', publicationState => {
  const notice = 'allAI interpretation withheld because grounding validation failed';

  function findings(overrides: Partial<V1Findings> = {}): SellerScanFindings {
    return {
      ...makePublishedFindings(overrides),
      publication_state: publicationState,
      published_at_utc: publicationState === 'PUBLISHED' ? '2026-08-23T12:01:00Z' : null,
    };
  }

  function fields(artifact: SellerScanFindings): Record<string, string | null> {
    document.body.innerHTML = render(artifact);
    return Object.fromEntries(Array.from(document.body.querySelectorAll('dt'), dt => [
      dt.textContent, dt.nextElementSibling?.textContent ?? null,
    ]));
  }

  it.each([
    ['approx_distinct_count', 'Approximate distinct count'],
    ['null_rate', 'Null rate'],
  ] as const)('renders readable suppression for %s', (aggregate, label) => {
    const artifact = findings();
    artifact.deterministic_facts[0].columns[0][aggregate] = 'suppressed_low_occupancy';
    const rendered = fields(artifact);

    expect(rendered[label]).toBe('Hidden for privacy (fewer than 10)');
    expect(document.body.textContent).not.toContain('suppressed_low_occupancy');
    expect(document.body.textContent).not.toMatch(/\b(?:null|undefined)\b/);
  });

  it.each(['length_histogram', 'numeric_range_buckets'] as const)('omits absent %s and renders supplied aggregates', aggregate => {
    const label = aggregate === 'length_histogram' ? 'Length histogram' : 'Numeric range buckets';
    for (const value of [undefined, null, 'suppressed_low_occupancy', [], [1, 2, 3]] as (undefined | null | 'suppressed_low_occupancy' | number[])[]) {
      const artifact = findings();
      const column = artifact.deterministic_facts[0].columns[0];
      if (value === undefined) {
        // The wire payload can omit inapplicable aggregates despite the declared type.
        Reflect.deleteProperty(column, aggregate);
      } else {
        column[aggregate] = Array.isArray(value) ? [...value] : value;
      }
      const input = JSON.stringify(artifact);
      const rendered = fields(artifact);
      if (value == null) {
        expect(rendered).not.toHaveProperty(label);
      } else {
        expect(rendered[label]).toBe(value === 'suppressed_low_occupancy'
          ? 'Hidden for privacy (fewer than 10)'
          : JSON.stringify(value));
      }
      expect(document.body.textContent).not.toMatch(/\b(?:null|undefined)\b/);
      expect(document.body.textContent).not.toContain('suppressed_low_occupancy');
      expect(JSON.stringify(artifact)).toBe(input);
    }
  });

  it.each([
    ['both omitted', undefined, undefined],
    ['narrative omitted', undefined, null],
    ['comparison omitted', null, undefined],
    ['explicit nulls', null, null],
  ] as const)('preserves the withheld report with %s', (_name, narrative, comparison) => {
    const artifact = findings({
      narrative_state: 'withheld_grounding_failed',
      narrative: null,
      listing_claim_comparison: null,
      narrative_notice: notice,
      provenance_label: "Facts computed in the seller's own Cloudflare account",
    });
    if (narrative === undefined) delete artifact.narrative;
    if (comparison === undefined) delete artifact.listing_claim_comparison;
    const input = JSON.stringify(artifact);
    const rendered = fields(artifact);

    expect(rendered['Narrative state']).toBe('withheld_grounding_failed');
    expect(rendered).not.toHaveProperty('Narrative');
    expect(rendered).not.toHaveProperty('Listing claim comparison');
    expect(rendered['Narrative notice']).toBe(notice);
    expect(document.body.textContent).not.toMatch(/\b(?:null|undefined)\b/);
    expect(rendered['Publication state']).toBe(publicationState === 'PUBLISHED' ? 'PUBLISHED' : 'Private — not published');
    expect(rendered['Published timestamp (UTC)']).toBe(publicationState === 'PUBLISHED' ? artifact.published_at_utc : 'Not published');
    expect(rendered['Epoch fingerprint']).toBe(artifact.fingerprint_hash);
    expect(rendered['Null rate']).toBe('0.125000');
    expect(rendered['Approximate distinct estimate']).toBe('7');
    expect(document.body.textContent).toContain(artifact.provenance_label);
    expect(document.body.textContent).toContain(artifact.attestation);
    expect(document.body.textContent).toContain(artifact.disclaimer);
    expect(document.body.textContent).not.toContain('one readable object');
    expect(document.body.textContent).not.toContain('The listing says');
    expect(JSON.stringify(artifact)).toBe(input);

    // Apart from the interpretation, the complete report is identical to the
    // existing explicit-null representation, including facts and provenance.
    const actual = document.body.cloneNode(true) as HTMLElement;
    actual.querySelector('[aria-labelledby="scan-interpretation-heading"]')?.remove();
    fields({ ...artifact, narrative: null, listing_claim_comparison: null });
    document.body.querySelector('[aria-labelledby="scan-interpretation-heading"]')?.remove();
    expect(actual.innerHTML).toBe(document.body.innerHTML);
  });

  it.each(['narrative', 'listing_claim_comparison'] as const)('keeps the supplied sibling when %s is omitted', omitted => {
    const artifact = findings();
    delete artifact[omitted];
    const rendered = fields(artifact);
    expect(rendered.Narrative).toBe(omitted === 'narrative' ? undefined : "The dataset's A & B source contains one readable object.");
    expect(rendered['Listing claim comparison']).toBe(omitted === 'listing_claim_comparison' ? undefined : 'The listing says "A & B"; one object was scanned and one was skipped.');
    expect(rendered['Narrative state']).toBe('grounded');
  });

  it('renders grounded strings as escaped text and tolerates an omitted notice', () => {
    const encoded = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#x27; &amp;lt;';
    const artifact = findings({ narrative: encoded, listing_claim_comparison: encoded });
    delete artifact.narrative_notice;
    const rendered = fields(artifact);
    expect(rendered.Narrative).toBe('<img src=x onerror="alert(1)"> & \' &lt;');
    expect(rendered['Listing claim comparison']).toBe(rendered.Narrative);
    expect(rendered).not.toHaveProperty('Narrative notice');
    expect(document.body.querySelector('img, script')).toBeNull();
    expect(fields(findings({ narrative: '', listing_claim_comparison: '' })).Narrative).toBe('');
  });
});

describe('scan text contract boundaries', () => {
  it.each(['narrative', 'listing_claim_comparison'] as const)('does not coerce malformed %s into supported text', field => {
    for (const value of [0, false, {}, []]) {
      const artifact = { ...makePublishedFindings(), [field]: value } as unknown as PublishedScanFindings;
      expect(() => render(artifact)).toThrow(TypeError);
    }
  });
});
