import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getContentType } from 'next/dist/server/serve-static';
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { expect, it } from 'vitest';
import { config } from '@/middleware';
import nextConfig from '@/next.config';
import { fullCard, minimalCard, nullEligibility, unknownField } from '@/tests/provenanceFixture';
import { readProvenanceCard } from './provenanceCard';

it.each([
  ['draft', 'a61ea8b51bdd036bd377f3451c08318347f7045434c89fcd95d1077b7009e01b'],
  ['confirm', 'b584abaceacb690a155cf56ad3669f57660945d9bc83161f7a35587167732fca'],
  ['public', '7c49b520a96ef73cf69df8092e4a45f0178e6a912a6c71505e88fd8ca51fdf40'],
])('publishes the pinned %s schema as JSON on the apex host', async (kind, digest) => {
  const path = `/schemas/provenance-card-${kind}.v1.json`;
  const url = `https://ai.market${path}`;
  const bytes = readFileSync(`public${path}`);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  expect(JSON.parse(bytes.toString()).$id).toBe(url);
  expect(getContentType('json')).toBe('application/json');
  expect(unstable_doesMiddlewareMatch({ config, url, nextConfig })).toBe(false);
  const response = await unstable_getResponseFromNextConfig({ url, nextConfig });
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBeNull();
});

it('accepts public cards with and without the optional UUID, including nulls and zero', () => {
  for (const card of [fullCard, minimalCard, nullEligibility, {
    ...fullCard, source_and_creation: { ...fullCard.source_and_creation, synthetic_share_pct: 0 },
    seller_declaration: { ...fullCard.seller_declaration, seller_notes: '😀'.repeat(500) },
  }]) expect(readProvenanceCard({ provenance_card: card })).toEqual(card);
});

it('accepts an optional nonnegative integer hash total without an upper bound', () => {
  for (const total of [0, 5000, -1, 1.5, null, '5000']) {
    const card = { ...fullCard, platform_checked_facts: { ...fullCard.platform_checked_facts, file_hashes_total: total } };
    expect(readProvenanceCard({ provenance_card: card })).toEqual(total === 0 || total === 5000 ? card : null);
  }
});

it('fails closed on absent, extra and missing fields at every object level', () => {
  expect(readProvenanceCard({})).toBeNull();
  for (const card of [null, [], false, unknownField, { ...fullCard, extra: true },
    JSON.parse(JSON.stringify(fullCard).replace('{', '{"__proto__":{},'))]) {
    expect(readProvenanceCard({ provenance_card: card })).toBeNull();
  }
  for (const [section, fields] of Object.entries(fullCard)) {
    const missing = { ...fullCard };
    delete missing[section as keyof typeof fullCard];
    expect(readProvenanceCard({ provenance_card: missing })).toBeNull();
    if (typeof fields !== 'object') continue;
    for (const extra of ['tier', 'ai_draft', 'decl_biometrics', 'rights_evidence_ref', 'constructor', 'unknown']) {
      const card = { ...fullCard, [section]: { ...fields, [extra]: 1 } };
      expect(readProvenanceCard({ provenance_card: card })).toBeNull();
    }
    for (const key of Object.keys(fields).filter(key => key !== 'attestation_id')) {
      const partial = { ...fields } as Record<string, unknown>;
      delete partial[key];
      expect(readProvenanceCard({ provenance_card: { ...fullCard, [section]: partial } })).toBeNull();
    }
  }
});

it.each([
  ['source_and_creation', 'synthetic_share_pct', [false, '1', 1.5, -1, 101]],
  ['source_and_creation', 'frontier_model_families', ['gpt', [null], ['GPT'], ['a'.repeat(33)], Array(17).fill('gpt')]],
  ['privacy_and_consent', 'cross_border_eligibility', ['green', false]],
  ['privacy_and_consent', 'eligibility_disclaimer', ['', null, 'x'.repeat(401)]],
  ['model_weight_and_commercial_rights', 'license_sha256', ['b'.repeat(63), 'F'.repeat(64)]],
  ['model_weight_and_commercial_rights', 'commercial_training_allowed', [0, 'true']],
  ['freshness_and_exposure', 'collection_window_start', ['2025-02-29', '2025-13-01', '2025-1-01']],
  ['freshness_and_exposure', 'benchmark_exclusions', [Array(33).fill('x'), ['x'.repeat(65)]]],
  ['seller_declaration', 'status', ['ai_draft']],
  ['seller_declaration', 'attestation_id', [null, '1234']],
  ['seller_declaration', 'attested_at', ['2025-01-01', '2025-01-01T10:00:00', '2025-01-01T25:00:00Z']],
  ['seller_declaration', 'seller_notes', [false, 'x'.repeat(501)]],
  ['platform_checked_facts', 'file_hashes', [['invalid'], null]],
  ['platform_checked_facts', 'license_signature_verified', [null, 1]],
] as const)('rejects invalid %s.%s values', (section, field, invalid) => {
  for (const value of invalid) {
    const card = { ...fullCard, [section]: { ...fullCard[section], [field]: value } };
    expect(readProvenanceCard({ provenance_card: card })).toBeNull();
  }
});

it('requires the public version, known completeness state and a literal readiness boolean', () => {
  for (const invalid of [{ schema_version: 'v2' }, { completeness_state: 'unknown' }, { enterprise_procurement_ready: 'true' }]) {
    expect(readProvenanceCard({ provenance_card: { ...fullCard, ...invalid } })).toBeNull();
  }
});
