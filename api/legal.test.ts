import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptTerms, getCurrentTerms, getTermsAcceptanceStatus } from './legal';

const client = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('./client', () => ({ api: client }));

const request = {
  scope: 'individual' as const,
  terms_version: '1.2', terms_hash_sha256: 'hash-1.2',
  signer_full_name: 'Ada Buyer', signer_title: 'Director', business_legal_name: 'Buyer Ltd',
  authority_ack: true, ack_box1: true, ack_box2: true, ack_box3: true,
};

beforeEach(() => { client.post.mockResolvedValue({ data: { accepted: true } }); });

it.each(['buyer', 'seller'] as const)('posts %s context', async (context) => {
  await acceptTerms(context === 'seller' ? { ...request, context } : request);
  expect(client.post).toHaveBeenCalledWith('/legal/terms/accept', { ...request, context });
});

it.each([
  ['1.1', '1.1', true], ['1.2', '1.1', false], ['1.2', '1.2', true], ['1.1', '1.2', false],
  ['1.3', '1.3', true], ['1.3', '1.2', true], ['1.3', '1.2', false], ['1.3', '1.1', false],
])('normalizes current %s and accepted %s to accepted=%s', async (current_version, accepted_version, accepted) => {
  client.get.mockResolvedValue({ data: { accepted, current_version, accepted_version } });
  expect(await getTermsAcceptanceStatus({ scope: 'individual' }, 'buyer_checkout')).toEqual(expect.objectContaining({ accepted, current_version, accepted_version }));
});

it('refuses a stale acceptance even if the response also carries an accepted alias', async () => {
  client.get.mockResolvedValue({ data: { has_accepted: true, current_version: '1.2', accepted_version: '1.1' } });
  expect((await getTermsAcceptanceStatus({ scope: 'individual' }, 'buyer_checkout')).accepted).toBe(false);
});

it('requires explicit backend acceptance to honor the 1.2 to 1.3 transition', async () => {
  client.get.mockResolvedValue({ data: { accepted: false, has_accepted: true, current_version: '1.3', accepted_version: '1.2' } });
  expect((await getTermsAcceptanceStatus({ scope: 'individual' }, 'buyer_checkout')).accepted).toBe(false);
});

it('bypasses cached metadata and acceptance status using the fetch adapter', async () => {
  client.get.mockResolvedValue({ data: { terms_version: '1.2', accepted: false } });
  await getCurrentTerms();
  await getTermsAcceptanceStatus({ scope: 'individual' }, 'buyer_checkout');
  expect(client.get).toHaveBeenCalledWith('/legal/terms/current', { adapter: 'fetch', fetchOptions: { cache: 'no-store' } });
  expect(client.get).toHaveBeenCalledWith('/legal/terms/acceptance-status', { params: { scope: 'individual', purpose: 'buyer_checkout' }, adapter: 'fetch', fetchOptions: { cache: 'no-store' } });
});

describe('purpose answers', () => {
  const purposeAnswer = (purpose: string, accepted: boolean, terms_required: boolean, extra: Record<string, unknown> = {}) => ({
    document_kind: 'platform', accepted, current_version: '1.3', accepted_version: accepted ? '1.3' : null, scope: null, accepted_at: null,
    purpose, terms_required, ...extra,
  });

  it('sends the purpose next to the party scope', async () => {
    client.get.mockResolvedValue({ data: purposeAnswer('seller_publication', true, true) });
    await getTermsAcceptanceStatus({ scope: 'organization', party_id: 'user-1', org_id: 'org-1' }, 'seller_publication');
    expect(client.get).toHaveBeenCalledWith('/legal/terms/acceptance-status', {
      params: { scope: 'organization', party_id: 'user-1', org_id: 'org-1', purpose: 'seller_publication' }, adapter: 'fetch', fetchOptions: { cache: 'no-store' },
    });
  });

  it.each([true, false])('takes the gate answer accepted=%s as it is', async (accepted) => {
    client.get.mockResolvedValue({ data: purposeAnswer('buyer_checkout', accepted, true) });
    expect(await getTermsAcceptanceStatus({ scope: 'organization' }, 'buyer_checkout'))
      .toEqual(expect.objectContaining({ accepted, purpose: 'buyer_checkout', terms_required: true }));
  });

  it('reports an older own version as not accepted and keeps it for display', async () => {
    client.get.mockResolvedValue({ data: purposeAnswer('buyer_checkout', false, true, { accepted_version: '0.9', scope: 'individual' }) });
    expect(await getTermsAcceptanceStatus({ scope: 'individual' }, 'buyer_checkout'))
      .toEqual(expect.objectContaining({ accepted: false, accepted_version: '0.9', terms_required: true }));
  });

  it.each(['order_download', 'order_confirm_receipt', 'order_mark_delivered'] as const)('treats %s as needing no Terms', async (purpose) => {
    client.get.mockResolvedValue({ data: purposeAnswer(purpose, true, false) });
    expect(await getTermsAcceptanceStatus({ scope: 'organization' }, purpose))
      .toEqual(expect.objectContaining({ accepted: true, purpose, terms_required: false }));
  });

  it.each([
    ['no purpose fields', { accepted: false, current_version: '1.3', accepted_version: null }, false],
    ['no purpose fields, accepted', { accepted: true, current_version: '1.3', accepted_version: '1.3' }, true],
    ['purpose without terms_required', { accepted: true, current_version: '1.3', accepted_version: '1.2', purpose: 'buyer_checkout' }, true],
    ['terms_required without purpose', { accepted: false, terms_required: false }, false],
    ['another purpose echoed', { accepted: false, purpose: 'seller_publication', terms_required: false }, false],
    ['stale version under the old rules', { accepted: true, current_version: '1.2', accepted_version: '1.1' }, false],
  ])('reads an older server answer (%s) as before', async (_label, data, accepted) => {
    client.get.mockResolvedValue({ data });
    expect(await getTermsAcceptanceStatus({ scope: 'organization' }, 'buyer_checkout'))
      .toEqual(expect.objectContaining({ accepted, purpose: null, terms_required: null }));
  });
});
