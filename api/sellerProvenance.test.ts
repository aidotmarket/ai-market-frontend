import { afterEach, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from './client';
import { useAuthStore } from '@/store/auth';
import { sessionCsrf } from '@/lib/session-csrf';
import { ai, assisted, card, empty, receipt, target } from '@/tests/sellerProvenanceFixture';
import { assistProvenance, confirmProvenance, previewProvenance, readProvenance, saveProvenanceDraft, type Target } from './sellerProvenance';

const auth = useAuthStore.getInitialState();
afterEach(() => {
  useAuthStore.setState(auth, true);
  vi.restoreAllMocks();
});

it.each<[Target, string]>([
  [target, target.draft_id],
  [{ kind: 'listing_version', listing_version_id: 'version' }, 'version'],
  [{ kind: 'legacy_listing', listing_id: 'listing' }, 'listing'],
])('queries the precise target %o', async (target, id) => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: empty });
  const signal = new AbortController().signal;
  expect(await readProvenance(target, signal)).toEqual(empty);
  expect(get).toHaveBeenCalledWith('/seller/provenance', { params: { target_kind: target.kind, target_id: id }, signal });
});

it('treats only GET 404 as disabled', async () => {
  const get = vi.spyOn(api, 'get');
  const signal = new AbortController().signal;
  get.mockRejectedValueOnce(new AxiosError('missing', undefined, undefined, undefined, { status: 404 } as never));
  expect(await readProvenance(target, signal)).toBeNull();
  get.mockRejectedValueOnce(new Error('offline'));
  await expect(readProvenance(target, signal)).rejects.toThrow('offline');
});

it('accepts complete seller reads with draft and confirmed metadata', async () => {
  const data = {
    ...ai, latest_confirmed_card: { ...card, card_sha256: receipt.expected_card_sha256, attested_at: '2026-01-01T00:00:00Z' },
    model_weight_and_commercial_rights: receipt.public_card.model_weight_and_commercial_rights,
    platform_checked_facts: receipt.public_card.platform_checked_facts,
  };
  vi.spyOn(api, 'get').mockResolvedValue({ data });
  expect(await readProvenance(target, new AbortController().signal)).toEqual(data);
});

it.each([null, target.draft_id])('accepts a matching version with an echoed listing ID %s', async listing_id => {
  const version = { kind: 'listing_version', listing_version_id: assisted.draft_id } as const;
  const data = { ...ai, latest_ai_draft: { ...ai.latest_ai_draft, target: { ...version, listing_id } } };
  vi.spyOn(api, 'get').mockResolvedValue({ data });
  expect(await readProvenance(version, new AbortController().signal)).toEqual(data);
});

it('rejects a different listing version', async () => {
  const version = { kind: 'listing_version', listing_version_id: assisted.draft_id } as const;
  const data = { ...ai, latest_ai_draft: { ...ai.latest_ai_draft, target: { ...version, listing_version_id: target.draft_id } } };
  vi.spyOn(api, 'get').mockResolvedValue({ data });
  await expect(readProvenance(version, new AbortController().signal)).rejects.toThrow('Invalid provenance state');
});

it.each([
  { latest_ai_draft: {} },
  { latest_ai_draft: { ...ai.latest_ai_draft, missing_required_fields: [null] } },
  { latest_ai_draft: { ...ai.latest_ai_draft, target: { ...target, draft_id: assisted.draft_id } } },
  { latest_confirmed_card: { ...card, source_and_creation: {} } },
  { seller_visible_reason_codes: 'policy_deny' },
  { seller_visible_reason_codes: [{}] },
  { platform_checked_facts: { file_hashes: [null] } },
  { model_weight_and_commercial_rights: { ai_rights_scope: {} } },
  { publication_requires_confirmation: 'false' },
])('rejects malformed seller state %o', async invalid => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { ...empty, ...invalid } });
  await expect(readProvenance(target, new AbortController().signal)).rejects.toThrow('Invalid provenance state');
});

it('sends only writable fields, preserves the preview binding and takes CSRF from the current token', async () => {
  const requests: InternalAxiosRequestConfig[] = [];
  const adapter = api.defaults.adapter;
  api.defaults.adapter = async request => {
    requests.push(request);
    return { data: receipt, status: 200, statusText: 'OK', headers: {}, config: request };
  };
  const draft = ai.latest_ai_draft!;
  await saveProvenanceDraft(draft);
  const completed = { ...draft, ...card, derived_from_attestation_id: draft.draft_id };
  const preview = await previewProvenance(completed);
  useAuthStore.setState({ token: 'rotated' });
  await confirmProvenance(completed, preview);
  api.defaults.adapter = adapter;
  expect(requests.map(request => request.url)).toEqual(['/seller/provenance/draft', '/seller/provenance/preview', '/seller/provenance/confirm']);
  expect(requests.map(request => JSON.parse(request.data))).toEqual([
    { ...card, privacy_and_consent: draft.privacy_and_consent },
    { ...card, derived_from_attestation_id: draft.draft_id },
    { ...card, derived_from_attestation_id: draft.draft_id, expected_card_sha256: receipt.expected_card_sha256, preview_token: receipt.preview_token },
  ]);
  expect(requests[2].headers.get('Authorization')).toBe('Bearer rotated');
  expect(requests[2].headers.get('X-CSRF-Token')).toBe(sessionCsrf('rotated'));
  expect(requests[2]).toMatchObject({ skipAuthReplay: true, refreshAuthWithoutReplay: true });
});

it('requires a first-party session to confirm', async () => {
  const post = vi.spyOn(api, 'post');
  await expect(confirmProvenance(card, receipt)).rejects.toThrow('FIRST_PARTY_SESSION_REQUIRED');
  expect(post).not.toHaveBeenCalled();
});

it('accepts a preview with only the token, expected hash and public card', async () => {
  const { expires_at: _expiry, ...data } = receipt;
  vi.spyOn(api, 'post').mockResolvedValue({ data });
  expect(await previewProvenance(card)).toEqual(data);
});

it.each([{ expected_card_sha256: '6'.repeat(64) }, { expected_card_sha256: 'bad' }, { preview_token: '' }, { expires_at: 'unknown' },
  { public_card: undefined }, { public_card: {} }])(
  'rejects malformed preview data %o', async invalid => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: { ...receipt, ...invalid } });
    await expect(previewProvenance(card)).rejects.toThrow('Invalid provenance preview');
  },
);

it('posts only the target, locale and optional source with an abort signal and no automatic replay', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: assisted });
  const signal = new AbortController().signal;
  expect(await assistProvenance(target, 'zh-CN', '数据说明', signal)).toEqual(assisted);
  await assistProvenance(target, 'en', '  ', signal);
  const config = { signal, skipAuthReplay: true, refreshAuthWithoutReplay: true };
  expect(post).toHaveBeenNthCalledWith(1, '/seller/provenance/assist', { target, locale: 'zh-CN', source_text: '数据说明' }, config);
  expect(post).toHaveBeenNthCalledWith(2, '/seller/provenance/assist', { target, locale: 'en' }, config);
});

it.each([
  { draft_id: '' }, { warnings: [{}] }, { missing_required_fields: null }, { draft: {} },
  { draft: { ...card, target: { ...target, draft_id: assisted.draft_id } } },
])('rejects unusable assist responses before replacing input %o', async invalid => {
  vi.spyOn(api, 'post').mockResolvedValue({ data: { ...assisted, ...invalid } });
  await expect(assistProvenance(target, 'en', '', new AbortController().signal)).rejects.toThrow('Invalid assisted draft');
});
