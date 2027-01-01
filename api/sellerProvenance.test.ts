import { afterEach, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from './client';
import { useAuthStore } from '@/store/auth';
import { sessionCsrf } from '@/lib/session-csrf';
import { ai, card, empty, receipt, target } from '@/tests/sellerProvenanceFixture';
import { confirmProvenance, previewProvenance, readProvenance, saveProvenanceDraft, type Target } from './sellerProvenance';

const auth = useAuthStore.getInitialState();
afterEach(() => {
  useAuthStore.setState(auth, true);
  vi.restoreAllMocks();
});

it.each<[Target, string]>([
  [target, target.draft_id],
  [{ kind: 'listing_version', listing_id: 'listing', listing_version_id: 'version' }, 'version'],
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

it.each([{ expected_card_sha256: 'bad' }, { preview_token: '' }, { expires_at: 'unknown' }])(
  'rejects malformed preview data %o', async invalid => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: { ...receipt, ...invalid } });
    await expect(previewProvenance(card)).rejects.toThrow('Invalid provenance preview');
  },
);
