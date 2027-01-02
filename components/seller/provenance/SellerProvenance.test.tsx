// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import { fullCard } from '@/tests/provenanceFixture';
import getEmpty from '@/tests/fixtures/provenance_contracts/get_empty.json';
import getDraftOnly from '@/tests/fixtures/provenance_contracts/get_draft_only.json';
import getConfirmed from '@/tests/fixtures/provenance_contracts/get_confirmed.json';
import previewResponse from '@/tests/fixtures/provenance_contracts/preview_response.json';
import { ai, assisted, card, empty, receipt, target } from '@/tests/sellerProvenanceFixture';
import { safetyKeys, type SellerState } from '@/api/sellerProvenance';
import { copy, type TextKey } from './copy';
import { buildDraft, change, completedCard, problems, toAnswers } from './fields';
import SellerProvenance, { publicationRefusal } from './SellerProvenance';

const mocks = vi.hoisted(() => ({
  locale: 'en', assist: vi.fn(), read: vi.fn(), save: vi.fn(), preview: vi.fn(), confirm: vi.fn(),
}));
vi.mock('@/components/allai/AllAIContext', () => ({ useAllAILocale: () => mocks.locale }));
vi.mock('@/api/sellerProvenance', async original => ({
  ...await original<typeof import('@/api/sellerProvenance')>(),
  assistProvenance: mocks.assist, readProvenance: mocks.read, saveProvenanceDraft: mocks.save,
  previewProvenance: mocks.preview, confirmProvenance: mocks.confirm,
}));

const auth = useAuthStore.getInitialState();
beforeEach(() => {
  useAuthStore.setState({ token: 'seller' });
  mocks.locale = 'en';
  mocks.read.mockResolvedValue(empty);
  mocks.assist.mockResolvedValue(assisted);
  mocks.preview.mockResolvedValue(receipt);
  mocks.save.mockResolvedValue({ draft_id: ai.latest_ai_draft!.draft_id, missing_required_fields: ['decl_biometrics'] });
  mocks.confirm.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  useAuthStore.setState(auth, true);
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const button = (key: TextKey) => screen.getByRole('button', { name: copy[key][0] });
const click = (key: TextKey) => fireEvent.click(button(key));
const field = (key: TextKey) => screen.getByLabelText(copy[key][0]);
const set = (key: TextKey, value: string) => fireEvent.change(field(key), { target: { value } });
const group = (key: TextKey) => within(screen.getByRole('group', { name: copy[key][0] }));
const answer = (key: TextKey, value: TextKey) => fireEvent.click(group(key).getByRole('radio', { name: copy[value][0] }));
const leave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const failure = (status: number, code: string, missing_required_fields?: string[]) =>
  new AxiosError('failure', undefined, undefined, undefined, {
    status, data: { detail: { code, missing_required_fields, message: 'Private server message' } },
  } as never);

async function start(state: SellerState = empty, props: { listingTitle?: string; legalCountry?: string } = {}) {
  mocks.read.mockResolvedValue(state);
  const view = render(<SellerProvenance target={target} {...props} />);
  await screen.findByText(copy.title[0]);
  if (!state.latest_ai_draft && !state.publication_requires_confirmation) click(state.review_status === 'none' ? 'start' : 'edit');
  return view;
}
function fill() {
  for (const key of safetyKeys) answer(key, 'no');
  set('entity_jurisdiction', 'ES');
  answer('export_attestation', 'confirmed_export_lawful');
  set('rights_attestation_status', 'self_attested');
}
async function preview() {
  click('preview');
  await screen.findByText(copy.publicView[0]);
}

it('accepts the backend provenance contracts from b31c579a67 and opens each seller form', async () => {
  const { readProvenance, previewProvenance } = await vi.importActual<typeof import('@/api/sellerProvenance')>('@/api/sellerProvenance');
  mocks.read.mockImplementation(readProvenance);
  const get = vi.spyOn(api, 'get');
  for (const data of [getEmpty, getDraftOnly, getConfirmed]) {
    const listing = { kind: 'legacy_listing', listing_id: data.target.listing_id } as const;
    expect(listing).toEqual(data.target);
    get.mockResolvedValue({ data });
    const view = render(<SellerProvenance target={listing} />);
    await screen.findByText(copy.title[0]);
    if (!data.latest_ai_draft) click('start');
    expect(field('entity_jurisdiction')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
  }
  vi.spyOn(api, 'post').mockResolvedValue({ data: previewResponse });
  expect(await previewProvenance(card)).toEqual(previewResponse);
});

it('leaves no UI on 404 and only reads when the step is active', async () => {
  mocks.read.mockResolvedValue(null);
  const view = render(<SellerProvenance target={target} active={false} />);
  expect(mocks.read).not.toHaveBeenCalled();
  await act(async () => view.rerender(<SellerProvenance target={target} active />));
  expect(mocks.read).toHaveBeenCalledOnce();
  expect(view.container.innerHTML).toBe('');
});

it.each([new Error('offline'), failure(503, 'unavailable'), new AxiosError('timeout', 'ECONNABORTED')])(
  'keeps the first failed read silent %o', async error => {
    mocks.read.mockRejectedValueOnce(error);
    const view = render(<SellerProvenance target={target} />);
    await act(async () => {});
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(view.container.innerHTML).toBe('');
  },
);

it('renders nothing on a malformed first read', async () => {
  const { readProvenance } = await vi.importActual<typeof import('@/api/sellerProvenance')>('@/api/sellerProvenance');
  mocks.read.mockImplementation(readProvenance);
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: {} });
  const view = render(<SellerProvenance target={target} />);
  await act(async () => {});
  expect(get).toHaveBeenCalledOnce();
  expect(view.container.innerHTML).toBe('');
});

it.each(['malformed response', '404'])('preserves unsaved answers on refresh with %s and retries', async response => {
  const { readProvenance } = await vi.importActual<typeof import('@/api/sellerProvenance')>('@/api/sellerProvenance');
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { ...empty, review_status: 'waiting' } });
  if (response === '404') get.mockRejectedValueOnce(failure(404, 'missing'));
  else get.mockResolvedValueOnce({ data: {} });
  await start();
  mocks.read.mockImplementation(readProvenance);
  fill();
  set('seller_notes', 'Unsaved notes');
  await preview();
  mocks.confirm.mockRejectedValueOnce(failure(409, 'ELIGIBILITY_AMBER_REVIEW_REQUIRED'));
  fireEvent.click(screen.getByRole('checkbox'));
  click('confirm');
  const retry = await screen.findByRole('button', { name: copy.retry[0] });
  expect(retry.closest('[role="alert"]')).toBeTruthy();
  expect(screen.getByDisplayValue('Unsaved notes')).toBeTruthy();
  expect(leave()).toBe(false);
  fireEvent.click(retry);
  await screen.findByText(copy.waitingFirst[0]);
  expect(screen.queryByText(copy.retry[0])).toBeNull();
  expect(screen.getByDisplayValue('Unsaved notes')).toBeTruthy();
  expect(leave()).toBe(false);
  expect(mocks.confirm).toHaveBeenCalledOnce();
});

it('offers retry after an established read fails without repeating the write', async () => {
  await start();
  fill();
  await preview();
  mocks.read.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('checkbox'));
  click('confirm');
  await screen.findByText(copy.failure[0]);
  click('retry');
  await waitFor(() => expect(screen.queryByText(copy.failure[0])).toBeNull());
  expect(mocks.read).toHaveBeenCalledTimes(3);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.confirm).toHaveBeenCalledOnce();
});

it('shows optional publishing, retains blank answers and requires each declaration, country, export and rights', async () => {
  await start();
  expect(screen.getByText(copy.optional[0])).toBeTruthy();
  expect(screen.getByText(copy.goal[0])).toBeTruthy();
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  expect((field('entity_jurisdiction') as HTMLSelectElement).value).toBe('');
  click('preview');
  expect(mocks.preview).not.toHaveBeenCalled();
  fill();
  expect(screen.getByText(copy.more[0])).toBeTruthy();
  await preview();
  const body = mocks.preview.mock.calls[0][0];
  expect(body.privacy_and_consent.entity_jurisdiction).toBe('ES');
  expect(body.source_and_creation).toEqual({ origin_kind: 'unspecified', human_synthetic_split: 'unspecified',
    synthetic_share_pct: null, frontier_model_mixing: 'unspecified', frontier_model_families: [] });
  expect(body.freshness_and_exposure.benchmark_exclusions).toEqual([]);
  expect(body.seller_notes).toBeNull();
});

it('shows required publication when indicated and translates gate refusals', async () => {
  await start({ ...empty, publication_requires_confirmation: true });
  expect(screen.getByText(copy.required[0])).toBeTruthy();
  for (const code of ['ELIGIBILITY_ATTESTATION_REQUIRED', 'PROVENANCE_CONFIRMATION_REQUIRED']) {
    expect(publicationRefusal(failure(409, code), true)).toContain(copy.required[1]);
  }
  for (const code of ['ELIGIBILITY_AMBER_REVIEW_REQUIRED', 'ELIGIBILITY_RED_ZONE_BLOCKED'] as const) {
    expect(publicationRefusal(failure(409, code), false)).toBe(copy[code][0]);
  }
  for (const code of ['unrelated', 'CSRF_REQUIRED', 'ELIGIBILITY_STATE_UNAVAILABLE',
    'PROVENANCE_DRAFT_HASH_MISMATCH', 'PROVENANCE_PREVIEW_INVALID_OR_EXPIRED']) {
    expect(publicationRefusal(failure(409, code), false)).toBeUndefined();
  }
});

it('marks AI values until edited or accepted, never answers on the seller’s behalf', async () => {
  await start(ai);
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  expect(group('biometrics').getByText('AI suggests: Yes')).toBeTruthy();
  expect(group('scraped_platform_data').getByText('AI suggests: No')).toBeTruthy();
  expect(group('genomics_or_clinical_health').queryByText(/AI suggests/)).toBeNull();
  expect(group('export_attestation').getByText('AI suggests: Lawful for buyers abroad')).toBeTruthy();
  expect((field('entity_jurisdiction') as HTMLSelectElement).value).toBe('');
  expect((field('origin_kind') as HTMLSelectElement).value).toBe('mixed');
  expect((field('synthetic_share_pct') as HTMLInputElement).value).toBe('25');
  const origin = within(field('origin_kind').parentElement!);
  expect(origin.getByText(copy.ai[0])).toBeTruthy();
  expect((field('rights_attestation_status') as HTMLSelectElement).selectedOptions[0].textContent).toBe(copy.unspecified[0]);
  expect(screen.getByText('AI suggests: Seller-supplied documentation')).toBeTruthy();
  expect((field('rights_attestation_status') as HTMLSelectElement).value).toBe('');
  expect((field('rights_evidence_ref') as HTMLInputElement).value).toBe(card.rights_evidence_ref);
  expect(screen.getByText(copy.details[0]).closest('details')?.open).toBe(true);
  expect(screen.queryByRole('button', { name: /Accept suggestion/ })).toBeNull();
  set('seller_notes', 'My own notes');
  expect(within(field('seller_notes').parentElement!).queryByText(copy.ai[0])).toBeNull();
  click('acceptAll');
  expect(screen.queryByText(copy.ai[0])).toBeNull();
  expect(screen.queryByRole('button', { name: copy.acceptAll[0] })).toBeNull();
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('My own notes');
  expect((field('rights_evidence_ref') as HTMLInputElement).value).toBe(card.rights_evidence_ref);
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  expect((field('entity_jurisdiction') as HTMLSelectElement).value).toBe('');
  expect(group('biometrics').getByText('AI suggests: Yes')).toBeTruthy();
  expect(screen.getByText('AI suggests: Spain')).toBeTruthy();
  click('save');
  await screen.findByText(copy.saved[0]);
  expect(mocks.save.mock.calls[0][0].privacy_and_consent).toMatchObject({ entity_jurisdiction: null, export_attestation: null });
  expect(mocks.save.mock.calls[0][0].privacy_and_consent.safety_declarations).toEqual(
    Object.fromEntries(safetyKeys.map(key => [key, null])),
  );
  expect(leave()).toBe(true);
  fill();
  await preview();
  expect(mocks.preview.mock.calls[0][0].derived_from_attestation_id).toBe(ai.latest_ai_draft!.draft_id);
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('requires a valid share, model families and evidence and clears incompatible values', () => {
  const full = toAnswers(card);
  expect(problems(full)).toEqual({});
  for (const key of [...safetyKeys, 'entity_jurisdiction', 'export_attestation', 'rights_attestation_status']) {
    expect(problems({ ...full, [key]: undefined })).toHaveProperty(key);
  }
  for (const value of ['', '-1', '101', '1.1']) {
    expect(problems({ ...full, synthetic_share_pct: value })).toHaveProperty('synthetic_share_pct');
  }
  for (const mixing of ['mixed', 'synthetic_only']) {
    for (const value of ['', 'ABC', 'a'.repeat(33), Array(17).fill('a').join(',')]) {
      expect(problems({ ...full, frontier_model_mixing: mixing, frontier_model_families: value })).toHaveProperty('frontier_model_families');
    }
  }
  expect(problems({ ...full, rights_evidence_ref: '  ' })).toHaveProperty('rights_evidence_ref');
  expect(problems({ ...full, rights_evidence_ref: 'a'.repeat(257) })).toHaveProperty('rights_evidence_ref');
  expect(problems({ ...full, entity_jurisdiction: 'USA' })).toHaveProperty('entity_jurisdiction');
  expect(problems({ ...full, seller_notes: '🧡'.repeat(501) })).toHaveProperty('seller_notes');
  expect(problems({ ...full, seller_notes: '🧡'.repeat(500) })).toEqual({});
  expect(problems({ ...full, benchmark_exclusions: 'a'.repeat(65) })).toHaveProperty('benchmark_exclusions');
  expect(problems({ ...full, benchmark_exclusions: Array(33).fill('a').join('\n') })).toHaveProperty('benchmark_exclusions');
  expect(problems({ ...full, collection_window_start: '2026-01-01' })).toHaveProperty('collection_window_end');
  expect(() => completedCard(target, { ...full, human_synthetic_split: 'human_only' })).toThrow();
  const human = change(full, 'human_synthetic_split', 'human_only');
  expect(buildDraft(target, human).source_and_creation).toMatchObject({
    synthetic_share_pct: null, frontier_model_mixing: 'unspecified', frontier_model_families: [],
  });
  expect(buildDraft(target, change(full, 'rights_attestation_status', 'self_attested')).rights_evidence_ref).toBeNull();
});

it('protects pasted source alone and preserves it when navigation is cancelled', async () => {
  await start();
  set('sourceText', 'README');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const link = document.createElement('a');
  link.href = '/dashboard';
  document.body.append(link);
  expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false);
  link.remove();
  expect(confirm).toHaveBeenCalledWith(copy.leave[0]);
  expect(leave()).toBe(false);
  expect((field('sourceText') as HTMLTextAreaElement).value).toBe('README');
  set('sourceText', '');
  expect(leave()).toBe(true);
});

it('keeps unsaved data on a failed draft request and allows the seller to cancel navigation', async () => {
  await start();
  set('rights_attestation_status', 'self_attested');
  set('seller_notes', 'Still here');
  mocks.save.mockRejectedValueOnce(new Error('offline'));
  click('save');
  await screen.findByText(copy.failure[0]);
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Still here');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const link = document.createElement('a');
  link.href = '/dashboard';
  document.body.append(link);
  expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false);
  link.remove();
  expect(confirm).toHaveBeenCalledWith(copy.leave[0]);
  expect(leave()).toBe(false);
});

it('withholds confirmation when the public projection has a different hash', async () => {
  const { previewProvenance } = await vi.importActual<typeof import('@/api/sellerProvenance')>('@/api/sellerProvenance');
  mocks.preview.mockImplementationOnce(previewProvenance);
  vi.spyOn(api, 'post').mockResolvedValue({ data: { ...receipt, expected_card_sha256: '6'.repeat(64) } });
  await start();
  fill();
  click('preview');
  await screen.findByText(copy.previewUnavailable[0]);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: copy.confirm[0] })).toBeNull();
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('uses the server projection of the notes and keeps private details out of the public preview', async () => {
  mocks.preview.mockResolvedValueOnce({ ...receipt, public_card: {
    ...fullCard, seller_declaration: { ...fullCard.seller_declaration, seller_notes: 'Public summary' },
    source_and_creation: { ...fullCard.source_and_creation, frontier_model_families: ['public-family'] },
    freshness_and_exposure: { ...fullCard.freshness_and_exposure, benchmark_exclusions: ['Public benchmark'] },
  } });
  await start();
  fill();
  set('seller_notes', 'Unscrubbed text');
  await preview();
  expect(screen.getByText('Public summary')).toBeTruthy();
  expect(screen.getByText('public-family')).toBeTruthy();
  expect(screen.getByText('Public benchmark')).toBeTruthy();
  expect(screen.getByText(copy.consent_backed[0])).toBeTruthy();
  expect(screen.getByText(copy.documented[0])).toBeTruthy();
  expect(screen.queryByText('Unscrubbed text')).toBeNull();
  expect(screen.getByText(fullCard.model_weight_and_commercial_rights.license_sha256)).toBeTruthy();
  expect(screen.getByText(copy.green_eligible[0])).toBeTruthy();
  expect(screen.queryByText('Enterprise Procurement Ready')).toBeNull();
});

it('separates private details and server facts, binds the exact preview and sends only once', async () => {
  await start({ ...ai, model_weight_and_commercial_rights: fullCard.model_weight_and_commercial_rights,
    platform_checked_facts: fullCard.platform_checked_facts });
  fill();
  set('rights_attestation_status', 'documented');
  set('rights_evidence_ref', card.rights_evidence_ref!);
  answer('biometrics', 'yes');
  await preview();
  const buyers = within(screen.getByText(copy.publicView[0]).parentElement!);
  expect(buyers.getByText(card.seller_notes!)).toBeTruthy();
  expect(buyers.getByText(fullCard.model_weight_and_commercial_rights.license_sha256)).toBeTruthy();
  expect(buyers.getByText('retail.example')).toBeTruthy();
  expect(buyers.queryByText(card.rights_evidence_ref!)).toBeNull();
  expect(buyers.queryByText('ES')).toBeNull();
  expect(buyers.queryByText(copy.biometrics[0])).toBeNull();
  const privateView = within(screen.getByText(copy.privateView[0]).parentElement!);
  expect(privateView.getByText(card.rights_evidence_ref!)).toBeTruthy();
  expect(privateView.getByText('Spain')).toBeTruthy();
  expect(privateView.getByText(copy.yes[0])).toBeTruthy();
  expect(screen.getByText(copy.statement[1])).toBeTruthy();
  expect(screen.getByText(copy.binding[0])).toBeTruthy();
  expect((button('confirm') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  const confirm = button('confirm');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText(copy.confirmed[0]);
  expect(mocks.confirm).toHaveBeenCalledOnce();
  expect(mocks.confirm).toHaveBeenCalledWith(mocks.preview.mock.calls[0][0], receipt);
  expect(leave()).toBe(true);
});

it('invalidates preview and consent on edit, preserving changes across token rotation and failed requests', async () => {
  const view = await start();
  fill();
  await preview();
  fireEvent.click(screen.getByRole('checkbox'));
  click('edit');
  set('seller_notes', 'Local edits');
  expect(leave()).toBe(false);
  act(() => useAuthStore.setState({ token: 'new-token' }));
  view.rerender(<SellerProvenance target={target} active={false} />);
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Local edits');
  mocks.preview.mockRejectedValueOnce(new Error('offline'));
  click('preview');
  await screen.findByText(copy.previewUnavailable[0]);
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Local edits');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: copy.confirm[0] })).toBeNull();
  click('retry');
  await screen.findByText(copy.publicView[0]);
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(mocks.preview).toHaveBeenCalledTimes(3);
  expect(localStorage.length).toBe(0);
});

const changedListing = 'ELIGIBILITY_CANDIDATE_CHANGED';
const refusals = [
  ['preview', 409, 'PROVENANCE_LOCKED_LICENSE_REQUIRED', 'PROVENANCE_LOCKED_LICENSE_REQUIRED'],
  ['save', 429, 'PROVENANCE_DRAFT_QUOTA_EXCEEDED', 'limit'],
  ['preview', 429, 'PROVENANCE_PREVIEW_QUOTA_EXCEEDED', 'limit'],
  ['confirm', 429, 'other', 'limit'],
  ['save', 409, 'PROVENANCE_USE_LISTING_VERSION', 'reloadListing'],
  ['preview', 409, 'PROVENANCE_VERSION_NOT_ACTIVE', 'reloadListing'],
  ['confirm', 409, 'INVALID_DERIVED_ATTESTATION_ID', 'reloadListing'],
  ['confirm', 409, changedListing, changedListing],
  ['save', 422, 'PROVENANCE_SCHEMA_INVALID', 'checkAnswers'],
  ['save', 422, 'PROVENANCE_USE_LISTING_VERSION', 'reloadListing'],
  ['preview', 422, 'PROVENANCE_VERSION_NOT_ACTIVE', 'reloadListing'],
  ['preview', 422, 'INVALID_TARGET_IDS', 'checkTarget'],
  ['preview', 422, 'INVALID_DERIVED_ATTESTATION_ID', 'reloadListing'],
  ['preview', 422, 'INVALID_PRICE', 'checkPrice'],
  ['preview', 422, 'INVALID_SOURCE_URL', 'checkSource'],
  ['confirm', 422, 'PROVENANCE_CONFIRM_REQUIRES_PREVIEW', 'checkPreview'],
  ['preview', 422, 'INVALID_SYNTHETIC_SHARE', 'checkShare'],
  ['preview', 422, 'unrecognized', 'checkAnswers'],
  ['preview', 503, 'unrecognized', 'previewUnavailable'],
] as const;

it.each(refusals)('shows the bilingual %s refusal for %i %s and keeps typed text', async (action, status, code, message) => {
  mocks.locale = 'zh-Hans';
  render(<SellerProvenance target={target} />);
  fireEvent.click(await screen.findByRole('button', { name: /Fill in card/ }));
  for (const radio of screen.getAllByRole('radio', { name: /^No / })) fireEvent.click(radio);
  fireEvent.change(screen.getByRole('combobox', { name: /Country of the legal entity/ }), { target: { value: 'ES' } });
  fireEvent.click(screen.getByRole('radio', { name: /Domestic buyers only/ }));
  fireEvent.change(screen.getByRole('combobox', { name: /Rights assurance/ }), { target: { value: 'self_attested' } });
  const notes = () => screen.getByRole('textbox', { name: /Seller notes/ }) as HTMLTextAreaElement;
  fireEvent.change(notes(), { target: { value: '  My notes  ' } });
  if (action === 'confirm') {
    fireEvent.click(screen.getByRole('button', { name: /Preview card/ }));
    fireEvent.click(await screen.findByRole('checkbox'));
  }
  mocks[action].mockRejectedValueOnce(failure(status, code));
  fireEvent.click(screen.getByRole('button', { name: copy[action].join(' ') }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(copy[message].join(' '));
  expect(notes().value).toBe('  My notes  ');
  expect(leave()).toBe(false);
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('renews a changed candidate and confirms with the original answers', async () => {
  await start();
  fill();
  set('seller_notes', 'Preserve me');
  await preview();
  mocks.confirm.mockRejectedValueOnce(failure(409, changedListing));
  fireEvent.click(screen.getByRole('checkbox'));
  click('confirm');
  expect((await screen.findByRole('alert')).textContent).toBe(
    'The listing changed. Check the saved listing and your answers, then create a new preview.',
  );
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Preserve me');
  const renewed = { ...receipt, preview_token: 'renewed-preview-token' };
  mocks.preview.mockResolvedValueOnce(renewed);
  fireEvent.click(screen.getByRole('button', { name: 'Create a new preview' }));
  fireEvent.click(await screen.findByRole('checkbox'));
  click('confirm');
  await screen.findByText(copy.confirmed[0]);
  expect(mocks.preview).toHaveBeenCalledTimes(2);
  expect(mocks.preview.mock.calls[1][0]).toEqual(mocks.preview.mock.calls[0][0]);
  expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ seller_notes: 'Preserve me' }), renewed);
});

it.each([
  ['gpt， mistral.ai', true],
  ['gpt.4, mistral', false],
] as const)('handles a schema refusal without paths for model families %s', async (value, address) => {
  await start();
  fill();
  set('frontier_model_mixing', 'mixed');
  set('frontier_model_families', value);
  mocks.preview.mockRejectedValueOnce(failure(422, 'PROVENANCE_SCHEMA_INVALID'));
  click('preview');
  const alert = await screen.findByRole('alert');
  expect(field('frontier_model_families').getAttribute('aria-invalid')).toBe(String(address));
  if (address) {
    expect(screen.getByText('Write model names without web addresses, for example mistral instead of mistral.ai.')).toBeTruthy();
  } else {
    expect(alert.textContent).toBe('Check your card answers and try again.');
  }
});

it('marks only answered fields when a draft refusal lists all confirmation requirements', async () => {
  await start();
  set('rights_attestation_status', 'self_attested');
  set('entity_jurisdiction', 'ES');
  mocks.save.mockRejectedValueOnce(failure(422, 'PROVENANCE_SCHEMA_INVALID', getEmpty.missing_required_fields));
  click('save');
  const alert = await screen.findByRole('alert');
  expect(field('entity_jurisdiction').getAttribute('aria-invalid')).toBe('true');
  for (const key of [...safetyKeys, 'export_attestation'] as const) {
    expect(group(key).queryByText(copy.checkField[0])).toBeNull();
    expect(alert.textContent).not.toContain(copy[key][0]);
  }
});

it('marks each backend privacy path on the right control after confirmation fails', async () => {
  await start();
  fill();
  await preview();
  const paths = [
    'privacy_and_consent.entity_jurisdiction', 'privacy_and_consent.export_attestation',
    ...safetyKeys.map(key => 'privacy_and_consent.safety_declarations.' + key),
  ];
  mocks.confirm.mockRejectedValueOnce(failure(422, 'PROVENANCE_SCHEMA_INVALID', [...paths, paths[2], 'unknown']));
  fireEvent.click(screen.getByRole('checkbox'));
  click('confirm');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(copy.invalid[0]);
  expect(alert.textContent).not.toContain('unknown');
  expect(field('entity_jurisdiction').getAttribute('aria-invalid')).toBe('true');
  for (const key of [...safetyKeys, 'export_attestation'] as const) {
    expect(group(key).getByRole('radio', { checked: true }).getAttribute('aria-invalid')).toBe('true');
    expect(group(key).getByText(copy.checkField[0])).toBeTruthy();
    expect(alert.textContent).toContain(copy[key][0]);
  }
  expect(field('seller_notes').getAttribute('aria-invalid')).toBe('false');
  expect(screen.queryByText(copy.complete[0])).toBeNull();
});

it.each([
  ['INVALID_COLLECTION_WINDOW', 'collection_window_end', 'dateError'],
  ['INVALID_SYNTHETIC_SHARE', 'synthetic_share_pct', 'shareError'],
] as const)('highlights %s even without field names', async (code, key, hint) => {
  await start();
  fill();
  set('human_synthetic_split', 'hybrid');
  set('synthetic_share_pct', '25');
  mocks.preview.mockRejectedValueOnce(failure(422, code));
  click('preview');
  await screen.findByText(copy.invalid[0]);
  expect(field(key).getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText(copy[hint][0])).toBeTruthy();
  expect((field('synthetic_share_pct') as HTMLInputElement).value).toBe('25');
});

it.each([
  [409, 'PROVENANCE_DRAFT_HASH_MISMATCH'],
  [409, 'PROVENANCE_PREVIEW_INVALID_OR_EXPIRED'], [403, 'CSRF_REQUIRED'],
  [403, 'ELIGIBILITY_RED_ZONE_BLOCKED'], [409, 'ELIGIBILITY_AMBER_REVIEW_REQUIRED'],
  [503, 'ELIGIBILITY_STATE_UNAVAILABLE'],
] as const)('handles %i %s without losing the input or reusing the token', async (status, code) => {
  await start();
  fill();
  set('seller_notes', 'Preserve me');
  await preview();
  mocks.confirm.mockRejectedValueOnce(failure(status, code, ['privacy_and_consent.safety_declarations.biometrics']));
  fireEvent.click(screen.getByRole('checkbox'));
  click('confirm');
  expect((await screen.findByRole('alert')).textContent).toContain(copy[code][0]);
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Preserve me');
  expect(screen.queryByRole('checkbox')).toBeNull();
  if (code === 'PROVENANCE_PREVIEW_INVALID_OR_EXPIRED') {
    click('renew');
    await screen.findByText(copy.publicView[0]);
    expect(mocks.preview).toHaveBeenCalledTimes(2);
  }
});

it('expires locally and renews with a fresh checkbox', async () => {
  await start();
  fill();
  mocks.preview.mockResolvedValueOnce({ ...receipt, expires_at: new Date(Date.now() + 500).toISOString() });
  await preview();
  fireEvent.click(screen.getByRole('checkbox'));
  await screen.findByText(copy.PROVENANCE_PREVIEW_INVALID_OR_EXPIRED[0]);
  click('renew');
  await screen.findByRole('checkbox');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
});

it.each(['waiting', 'approved', 'rejected', 'blocked'] as const)('shows %s with known and neutral reasons and a way to edit', async review_status => {
  await start({ ...empty, review_status, active_confirmed_card_id: 'active', seller_visible_reason_codes: ['policy_deny', 'unmapped_secret'] });
  expect(screen.getByText(copy[review_status][0])).toBeTruthy();
  expect(screen.getByText(copy.policy_deny[0])).toBeTruthy();
  expect(screen.getByText(copy.unknown[0])).toBeTruthy();
  expect(screen.queryByText('unmapped_secret')).toBeNull();
  expect(button('preview')).toBeTruthy();
});

it('uses English and Simplified Chinese together and leaves confirmed safety answers blank on edit', async () => {
  mocks.locale = 'zh-Hans';
  mocks.read.mockResolvedValue({ ...empty, latest_confirmed_card: { ...card, card_sha256: 'a'.repeat(64), attested_at: '2026-01-01T00:00:00Z' } });
  render(<SellerProvenance target={target} />);
  fireEvent.click(await screen.findByRole('button', { name: /Change answers/ }));
  expect(screen.getByText(copy.biometrics[1], { selector: 'legend span' }).getAttribute('lang')).toBe('zh-Hans');
  expect(screen.getByText(copy.privacy[1])).toBeTruthy();
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  expect((screen.getByRole('combobox', { name: /Origin/ }) as HTMLSelectElement).value).toBe('mixed');
});

it('starts with safety, keeps details collapsed and suggests a known country without choosing it', async () => {
  await start(empty, { listingTitle: 'Coastal survey', legalCountry: 'CN' });
  const details = screen.getByText(copy.details[0]).closest('details')!;
  expect(details.open).toBe(false);
  expect(screen.getByText(copy.safety[0]).compareDocumentPosition(details)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByText('From your legal identity: China')).toBeTruthy();
  expect((field('entity_jurisdiction') as HTMLSelectElement).value).toBe('');
  expect(screen.getByRole('option', { name: 'Spain' }).getAttribute('value')).toBe('ES');
  click('preview');
  expect(details.open).toBe(true);
  fill();
  expect(screen.queryByText(/From your legal identity/)).toBeNull();
  await preview();
  expect(screen.getByText('Coastal survey')).toBeTruthy();
  expect(screen.queryByText(target.draft_id)).toBeNull();
});

it('prepares from pasted text, keeps warnings as text and uses the returned draft ID for preview', async () => {
  await start();
  const warning = '<b>Check the source</b>';
  mocks.assist.mockResolvedValueOnce({ ...assisted, warnings: [warning] });
  expect((field('sourceText') as HTMLTextAreaElement).maxLength).toBe(4000);
  expect(screen.getByText(copy.sourceHelp[0])).toBeTruthy();
  set('sourceText', 'README');
  click('prepare');
  expect(mocks.assist).toHaveBeenCalledWith(target, 'en', 'README', expect.any(AbortSignal));
  expect((await screen.findByText(warning)).children.length).toBe(0);
  expect(screen.getByText(copy.details[0]).closest('details')?.open).toBe(true);
  expect(screen.queryByRole('button', { name: copy.prepare[0] })).toBeNull();
  expect(screen.queryAllByRole('radio', { checked: true })).toHaveLength(0);
  for (const key of safetyKeys) expect(group(key).queryByText(/AI suggests/)).toBeNull();
  click('acceptAll');
  fill();
  await preview();
  expect(mocks.preview.mock.calls[0][0].derived_from_attestation_id).toBe(assisted.draft_id);
  expect(screen.getByText(copy.draftListing[0])).toBeTruthy();
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it('asks before replacement, cancels in flight and ignores a late result', async () => {
  await start(ai);
  set('seller_notes', 'My answer');
  click('newDraft');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  click('prepare');
  expect(confirm).toHaveBeenCalledWith(copy.replace[0]);
  expect(mocks.assist).not.toHaveBeenCalled();
  let resolve!: (value: typeof assisted) => void;
  mocks.assist.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  click('prepare');
  expect(screen.getByText(copy.preparing[0])).toBeTruthy();
  expect((button('save') as HTMLButtonElement).matches(':disabled')).toBe(true);
  click('cancel');
  expect(mocks.assist.mock.calls[0][3].aborted).toBe(true);
  await act(async () => resolve(assisted));
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('My answer');
  expect(button('prepare')).toBeTruthy();
  expect(leave()).toBe(false);
});

it.each([[404, 'assistUnavailable'], [429, 'assistLater'], [502, 'assistLater'], [422, 'assistFailure']] as const)(
  'handles assist %i and preserves input', async (status, key) => {
    await start();
    set('sourceText', 'My text');
    answer('biometrics', 'no');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.assist.mockRejectedValueOnce(failure(status, 'failed'));
    click('prepare');
    await screen.findByText(copy[key][0]);
    expect(screen.queryByRole('button', { name: copy.prepare[0] }) === null).toBe(status === 404);
    expect(group('biometrics').getByRole('radio', { checked: true })).toBeTruthy();
    if (status !== 404) expect((field('sourceText') as HTMLTextAreaElement).value).toBe('My text');
  },
);

it('preserves edited values on failure and cancels assistance when the target changes', async () => {
  const view = await start(ai);
  set('seller_notes', 'Seller text');
  click('newDraft');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mocks.assist.mockRejectedValueOnce(new Error('offline'));
  click('prepare');
  await screen.findByText(copy.assistFailure[0]);
  expect((field('seller_notes') as HTMLTextAreaElement).value).toBe('Seller text');
  mocks.assist.mockReturnValueOnce(new Promise(() => {}));
  click('prepare');
  const signal = mocks.assist.mock.calls[1][3];
  await act(async () => view.rerender(<SellerProvenance target={{ kind: 'legacy_listing', listing_id: 'other' }} />));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByDisplayValue('Seller text')).toBeNull();
});

it('prepares in Chinese and shows both languages on the two AI buttons', async () => {
  mocks.locale = 'zh-Hans';
  render(<SellerProvenance target={target} />);
  fireEvent.click(await screen.findByRole('button', { name: copy.prepare.join(' ') }));
  expect(mocks.assist).toHaveBeenCalledWith(target, 'zh-CN', '', expect.any(AbortSignal));
  expect(await screen.findByRole('button', { name: copy.acceptAll.join(' ') })).toBeTruthy();
});
