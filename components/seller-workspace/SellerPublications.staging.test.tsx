// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { AxiosError } from 'axios';
import { api } from '@/api/client';
import { nativeClient } from '@/api/connector-seller-settings';
import { EMPTY_LISTING_DRAFT, type ListingDraftContent, type SavedListingDraft } from '@/api/sellerListingDraft';
import type { SellerWorkspaceCapabilities } from '@/api/sellerWorkspace';
import type { PublicationReceipt } from '@/api/sellerListingPublication';
import { readListingReview } from '@/api/sellerListingReview';
import { useAuthStore } from '@/store/auth';
import { guidedCapabilities, guidedConnection, guidedObjects } from '@/tests/guidedListingFixture';
import { hash, id } from '@/tests/fixtures/seller-authority';
import type { User } from '@/types';
import { GuidedListingFlow } from './GuidedListingFlow';
import SavedListingEditor from './SavedListingEditor';
import { resetSellerListingDraftOwnerForTests, SellerListingDraftProvider } from './SellerListingDraftStore';
import SellerPublications from './SellerPublications';
import { WorkspaceOverview, type WorkspaceView } from './WorkspaceOverview';

vi.mock('@/api/sellerListingReview', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/sellerListingReview')>(),
  readListingReview: vi.fn(),
}));

const publication: PublicationReceipt = {
  id: id(1), approval_id: id(2), listing_id: id(3), listing_version_id: id(4),
  title: 'Published synthetic sales', slug: 'synthetic-sales', status: 'published', is_listed: true,
  review_hash: hash, render_hash: hash, published_at: '2026-10-01T00:00:00Z',
};
const baseContent = { ...EMPTY_LISTING_DRAFT, title: publication.title, description: 'Approved synthetic copy.' };
const source = {
  version: 5, connection_current: true,
  content: { connection_id: guidedConnection.id, connection_version: guidedConnection.version, objects: [...guidedObjects, { ...guidedObjects[0], key: 'weekly/totals.csv' }] },
};
const sampleStage = `/seller-workspace/listing-publications/${publication.listing_id}/sample-amendment`;
const descriptionStage = `/seller-workspace/listing-publications/${publication.listing_id}/description`;
const draftPath = '/seller-workspace/listing-draft';
const uploadPath = `/seller-workspace/listing-source/${guidedConnection.id}/5/samples/0`;
const connection = { ...guidedConnection };

function refusal(detail: string | { code: string }, status = 409) {
  return new AxiosError(detail.toString(), undefined, undefined, undefined, { status, data: { detail } } as never);
}

function sampleDraft(content: Partial<ListingDraftContent> = {}, version = 1): SavedListingDraft {
  return {
    draft_id: id(5), listing_id: publication.listing_id, base_listing_version_id: publication.listing_version_id,
    updated_at: publication.published_at, purpose: 'sample_amendment', version,
    content: { ...baseContent, sample_decision: 'none', sample_object_indices: [], ...content },
  };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

let draft: SavedListingDraft;
let ordinary: SavedListingDraft;
let sourceCurrent: boolean;
let sourceVersion: number;
let stageSample: (request: { request_id: string }) => SavedListingDraft;
let stageDescription: (request: { description: string }) => SavedListingDraft;
let putDraft: (request: { draft_id: string; expected_version: number; content: ListingDraftContent }) => SavedListingDraft;
let upload: () => void | Promise<void>;
let nativePut: MockInstance<typeof nativeClient.put>;
let nativeGet: MockInstance<typeof nativeClient.get>;
let nativePost: MockInstance<typeof nativeClient.post>;

beforeEach(() => {
  sessionStorage.clear();
  useAuthStore.setState({ user: { id: id(99) } as User, token: 'synthetic-session' });
  draft = sampleDraft();
  ordinary = { draft_id: id(6), content: { ...baseContent, title: 'My private draft' }, version: 3, updated_at: publication.published_at };
  sourceCurrent = true;
  sourceVersion = source.version;
  stageSample = () => draft;
  stageDescription = request => {
    ordinary = { ...sampleDraft({ description: request.description, listing_language: 'es' }),
      draft_id: id(7), purpose: null };
    return ordinary;
  };
  putDraft = ({ draft_id, expected_version, content }) => {
    const current = draft_id === ordinary.draft_id ? ordinary : draft;
    if (expected_version !== current.version) throw refusal('Draft changed. Reload the saved draft before saving again.');
    const saved = { ...current, content, version: JSON.stringify(content) === JSON.stringify(current.content) ? current.version : current.version + 1 };
    if (current === ordinary) ordinary = saved;
    else draft = saved;
    return saved;
  };
  upload = () => { draft = { ...draft, version: draft.version + 1 }; };

  vi.spyOn(api, 'get').mockImplementation(async path => {
    switch (path) {
      case '/seller-workspace/listing-publications': return { data: { items: [publication], page: 0, has_more: false } };
      case draftPath: return { data: { draft: ordinary } };
      case '/seller-workspace/listing-source': return { data: { source: { ...source, version: sourceVersion, connection_current: sourceCurrent } } };
      case `/listings/${publication.listing_id}`: return { data: { id: publication.listing_id, description: baseContent.description } };
      default: throw refusal('NOT_FOUND', 404);
    }
  });
  vi.spyOn(api, 'post').mockImplementation(async path => {
    if (path !== uploadPath.replace('/5/', `/${sourceVersion}/`) && path !== uploadPath) throw Error(`Unexpected POST ${path}`);
    await upload();
    return { data: { index: 0, size: guidedObjects[0].size, sha256: hash, binding: 'size_only' } };
  });
  nativeGet = vi.spyOn(nativeClient, 'get').mockImplementation(async path => {
    if (path === draftPath) return { data: { draft } };
    throw refusal('NOT_FOUND', 404);
  });
  nativePut = vi.spyOn(nativeClient, 'put').mockImplementation(async (path, body) => {
    if (path !== draftPath) throw Error(`Unexpected PUT ${path}`);
    return { data: { draft: putDraft(body as Parameters<typeof putDraft>[0]) } };
  });
  nativePost = vi.spyOn(nativeClient, 'post').mockImplementation(async (path, body) => {
    if (path === sampleStage) return { data: stageSample(body as Parameters<typeof stageSample>[0]) };
    if (path === descriptionStage) return { data: stageDescription(body as Parameters<typeof stageDescription>[0]) };
    throw Error(`Unexpected POST ${path}`);
  });
  vi.mocked(readListingReview).mockImplementation(async (_signal, draftId) => ({
    draft_id: draftId ?? undefined, draft_version: draft.version, source_version: source.version,
    fields: draft.content, rendered_html: '<p>Saved sample review</p>', presentation_version: 'seller-listing-review-v4',
    review_hash: hash, render_hash: hash, source_hash: hash, confirmation_version: 'seller-listing-confirmation-v6',
    confirmation_statements: {}, approval_available: false, missing_fields: [],
  }));
});

afterEach(() => {
  cleanup();
  resetSellerListingDraftOwnerForTests();
  vi.restoreAllMocks();
  vi.mocked(readListingReview).mockReset();
  useAuthStore.setState({ user: null, token: null });
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const language = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Original listing language' });
const checkbox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Offer sales.csv (file 1) as free sample' });

function uploadCopy() {
  const file = new File([new Uint8Array(guidedObjects[0].size)], 'sales.csv');
  fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), { target: { files: [file] } });
}

async function openSample() {
  render(<SellerPublications active enabled sampleConnections={[connection]} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Change free sample files' }));
}

async function reviewSample() {
  await waitFor(() => expect(button('Review sample changes').disabled).toBe(false));
  fireEvent.click(button('Review sample changes'));
  await screen.findByRole('heading', { name: 'Review your saved listing' });
  expect(readListingReview).toHaveBeenLastCalledWith(expect.any(AbortSignal), draft.draft_id, true);
}

it.each([false, true])('uploads to review from Manage listings (replacement %s)', async replace => {
  if (replace) draft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0] });
  await openSample();
  await screen.findByRole('checkbox', { name: 'Offer sales.csv (file 1) as free sample' });
  if (!replace) fireEvent.click(checkbox());
  uploadCopy();
  await reviewSample();
  expect(api.post).toHaveBeenCalledWith(uploadPath, expect.any(File), expect.objectContaining({
    params: expect.objectContaining({ draft_id: draft.draft_id }),
  }));
  expect(nativeGet).toHaveBeenCalledWith(draftPath, expect.objectContaining({ params: { draft_id: draft.draft_id } }));
  expect(nativePut).toHaveBeenCalledWith(draftPath, expect.objectContaining({
    draft_id: draft.draft_id, expected_version: 2,
    content: expect.objectContaining({ sample_decision: 'member_files', sample_object_indices: [0] }),
  }), expect.anything());
  expect(draft.version).toBe(replace ? 2 : 3);
});

it('blocks review during upload and save and keeps both concurrent saved and unsaved language edits', async () => {
  const inFlight = deferred();
  const save = deferred();
  upload = async () => {
    await inFlight.promise;
    draft = sampleDraft({ listing_language: 'en' }, 3);
  };
  await openSample();
  await screen.findByLabelText('Original listing language');
  const normalSave = putDraft;
  nativePut.mockImplementationOnce(async (_path, body) => {
    await save.promise;
    return { data: { draft: normalSave(body as Parameters<typeof putDraft>[0]) } };
  });
  await screen.findByRole('checkbox', { name: 'Offer sales.csv (file 1) as free sample' });
  fireEvent.click(checkbox());
  uploadCopy();
  expect(button('Review sample changes').disabled).toBe(true);
  fireEvent.change(language(), { target: { value: 'es' } });
  await act(async () => inFlight.release());
  await waitFor(() => expect(nativePut).toHaveBeenCalledOnce());
  expect(button('Review sample changes').disabled).toBe(true);
  expect(nativePut.mock.calls[0][1]).toMatchObject({ expected_version: 3, content: { listing_language: 'en' } });
  await act(async () => save.release());
  expect(language().value).toBe('es');
  expect(button('Review sample changes').disabled).toBe(true);
  fireEvent.click(button('Save original listing language'));
  await reviewSample();
  expect(draft.content.listing_language).toBe('es');
});

it('preserves a concurrent sample removal and requires reload when its old selection is no longer current', async () => {
  draft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0] });
  upload = () => { draft = sampleDraft({}, 3); };
  await openSample();
  await screen.findByLabelText('Upload sample sales.csv (file 1)');
  uploadCopy();
  await screen.findByText(/The sample draft changed. Reload it/);
  expect(nativePut).not.toHaveBeenCalled();
  expect(button('Review sample changes').disabled).toBe(true);
  fireEvent.click(button('Reload sample draft'));
  await waitFor(() => expect(checkbox().checked).toBe(false));
  expect(draft.content.sample_object_indices).toEqual([]);
});

it('refuses a same-version response that did not save the requested choice', async () => {
  putDraft = () => draft;
  await openSample();
  await screen.findByRole('checkbox', { name: 'Offer sales.csv (file 1) as free sample' });
  fireEvent.click(checkbox());
  uploadCopy();
  await screen.findByText(/The sample draft changed. Reload it/);
  expect(button('Review sample changes').disabled).toBe(true);
  expect(readListingReview).not.toHaveBeenCalled();
});

it('lets a legacy seller correct es to en after the first versioned language save', async () => {
  draft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0] });
  await openSample();
  await screen.findByLabelText('Original listing language');
  fireEvent.change(language(), { target: { value: 'es' } });
  fireEvent.click(button('Save original listing language'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save original listing language' })).toBeNull());
  expect(language().disabled).toBe(false);
  fireEvent.change(language(), { target: { value: 'en' } });
  fireEvent.click(button('Save original listing language'));
  await reviewSample();
  expect(nativePut.mock.calls.map(([, body]) => body)).toMatchObject([
    { expected_version: 1, content: { listing_language: 'es' } },
    { expected_version: 2, content: { listing_language: 'en' } },
  ]);
  expect(await within(screen.getByRole('region', { name: "What you're confirming" })).findByText('English')).toBeTruthy();
});

it('protects the approved known language on a freshly staged draft', async () => {
  draft = sampleDraft({ listing_language: 'es' });
  await openSample();
  await screen.findByLabelText('Original listing language');
  expect(language().value).toBe('es');
  expect(language().disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save original listing language' })).toBeNull();
  expect(nativePut).not.toHaveBeenCalled();
});

it('surfaces the approved-language refusal on a reopened draft with a private choice', async () => {
  draft = sampleDraft({ listing_language: 'en' }, 3);
  vi.mocked(readListingReview).mockRejectedValueOnce(refusal('listing_language_conflicts_with_unchanged_copy'));
  await openSample();
  await reviewSample();
  await screen.findByText(/If you are unsure which language was approved/);
  fireEvent.click(button('Edit sample choices'));
  expect(language().disabled).toBe(false);
});

it('replays uncertain staging and opens a new writable draft after a save confirms supersession', async () => {
  let firstKey: string | undefined;
  stageSample = ({ request_id }) => {
    if (!firstKey) { firstKey = request_id; throw Error('lost response'); }
    if (request_id !== firstKey) draft = { ...sampleDraft(), draft_id: id(8) };
    return draft;
  };
  await openSample();
  await screen.findByText(/The sample draft could not be saved or loaded/);
  cleanup();
  await openSample();
  await screen.findByLabelText('Original listing language');
  expect(nativePost.mock.calls[1][1]).toMatchObject({ request_id: firstKey, expected_base_version_id: publication.listing_version_id });
  nativePut.mockRejectedValueOnce(refusal({ code: 'DRAFT_SUPERSEDED' }));
  fireEvent.change(language(), { target: { value: 'es' } });
  fireEvent.click(button('Save original listing language'));
  await screen.findByText(/This sample draft can no longer be used/);
  fireEvent.click(button('Start fresh sample draft'));
  await screen.findByLabelText('Original listing language');
  await waitFor(() => expect(language().value).toBe(''));
  expect(nativePost.mock.calls[2][1]).toMatchObject({ expected_base_version_id: publication.listing_version_id });
  expect(nativePost.mock.calls[2][1]).not.toMatchObject({ request_id: firstKey });
  fireEvent.change(language(), { target: { value: 'en' } });
  fireEvent.click(button('Save original listing language'));
  await reviewSample();
  expect(nativePut.mock.calls[1][1]).toMatchObject({ draft_id: id(8), expected_version: 1 });
});

it('recovers from an expired upload in place and replays an uncertain fresh stage', async () => {
  const originalDraft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0] }, 3);
  const freshDraft = { ...sampleDraft(), draft_id: id(8) };
  draft = originalDraft;
  let originalKey: string | undefined;
  let freshKey: string | undefined;
  stageSample = ({ request_id }) => {
    originalKey ??= request_id;
    if (request_id === originalKey) return originalDraft;
    if (!freshKey) {
      freshKey = request_id;
      draft = freshDraft;
      throw new Error('Fresh stage response lost');
    }
    expect(request_id).toBe(freshKey);
    return draft;
  };
  const uploadSuccessfully = upload;
  upload = () => { throw refusal('Sample source not found', 404); };
  await openSample();
  await screen.findByLabelText('Upload sample sales.csv (file 1)');
  uploadCopy();
  await screen.findByText(/The saved sample source is unavailable/);
  expect(nativePost).toHaveBeenCalledOnce();
  expect(nativePut).not.toHaveBeenCalled();

  fireEvent.click(button('Start fresh sample draft'));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry opening fresh sample draft' }));
  await waitFor(() => expect(checkbox().checked).toBe(false));
  expect(freshKey).not.toBe(originalKey);
  expect(nativePost.mock.calls.map(([, body]) => body)).toMatchObject([
    { request_id: originalKey }, { request_id: freshKey }, { request_id: freshKey },
  ]);
  upload = uploadSuccessfully;
  fireEvent.click(checkbox());
  uploadCopy();
  await reviewSample();
  expect(api.post).toHaveBeenLastCalledWith(uploadPath, expect.any(File), expect.objectContaining({
    params: expect.objectContaining({ draft_id: freshDraft.draft_id }),
  }));
  expect(nativePut).toHaveBeenLastCalledWith(draftPath, expect.objectContaining({ draft_id: freshDraft.draft_id }), expect.anything());
});

it('recovers from the scoped review draft_required response and reviews the new draft', async () => {
  const { readListingReview: readReview } = await vi.importActual<typeof import('@/api/sellerListingReview')>('@/api/sellerListingReview');
  const read = vi.mocked(readListingReview);
  const get = vi.mocked(api.get);
  const handleGet = get.getMockImplementation()!;
  const oldDraftId = draft.draft_id;
  get.mockImplementation((path, config) => {
    if (path === '/seller-workspace/listing-review') {
      expect(config?.params).toEqual({ draft_id: oldDraftId });
      return Promise.reject(refusal('draft_required'));
    }
    return handleGet(path, config);
  });
  const firstKey = () => (nativePost.mock.calls[0][1] as {request_id: string}).request_id;
  stageSample = ({ request_id }) => request_id === firstKey() ? draft : (draft = { ...sampleDraft(), draft_id: id(8) });
  read.mockImplementationOnce(readReview);
  await openSample();
  await reviewSample();
  await screen.findByText(/This sample draft can no longer be used/);
  expect(nativePost).toHaveBeenCalledOnce();
  fireEvent.click(button('Start fresh sample draft'));
  await screen.findByLabelText('Original listing language');
  await reviewSample();
  expect(draft.draft_id).toBe(id(8));
  expect(read).toHaveBeenLastCalledWith(expect.any(AbortSignal), id(8), true);
});

it('reloads a stale source on the same draft and retains concurrent sample and language choices', async () => {
  draft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0] }, 2);
  const uploadSuccessfully = upload;
  upload = () => {
    sourceVersion = 6;
    draft = sampleDraft({ sample_decision: 'member_files', sample_object_indices: [0, 1], listing_language: 'es' }, 3);
    throw refusal('Sample source not found', 404);
  };
  await openSample();
  await screen.findByLabelText('Upload sample sales.csv (file 1)');
  uploadCopy();
  await screen.findByText(/The saved sample source is unavailable/);
  expect(nativePost).toHaveBeenCalledOnce();
  expect(nativePut).not.toHaveBeenCalled();

  fireEvent.click(button('Reload sample draft'));
  await waitFor(() => expect(language().value).toBe('es'));
  expect(nativePost.mock.calls[1][1]).toEqual(nativePost.mock.calls[0][1]);
  expect(draft.content.sample_object_indices).toEqual([0, 1]);
  const concurrentSelection = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Offer totals.csv (file 2) as free sample' });
  expect(concurrentSelection.checked).toBe(true);
  await screen.findByLabelText('Upload sample sales.csv (file 1)');
  upload = uploadSuccessfully;
  uploadCopy();
  await reviewSample();
  expect(api.post).toHaveBeenLastCalledWith(uploadPath.replace('/5/', '/6/'), expect.any(File), expect.objectContaining({
    params: expect.objectContaining({ draft_id: id(5) }),
  }));
  expect(draft.content).toMatchObject({ sample_object_indices: [0, 1], listing_language: 'es' });
});

it('offers a fresh stage when a persisted request replays an unusable draft with a readable source', async () => {
  const originalDraft = sampleDraft({ listing_language: 'en' }, 3);
  draft = originalDraft;
  let originalKey: string | undefined;
  stageSample = ({ request_id }) => {
    originalKey ??= request_id;
    if (request_id === originalKey) return originalDraft;
    draft = { ...sampleDraft({ listing_language: 'es' }), draft_id: id(8) };
    return draft;
  };
  await openSample();
  await screen.findByLabelText('Original listing language');
  cleanup();
  await openSample();
  fireEvent.click(await screen.findByText('Trouble using this saved sample draft?'));
  expect(nativePost.mock.calls[1][1]).toEqual(nativePost.mock.calls[0][1]);
  fireEvent.click(button('Start fresh sample draft'));
  await waitFor(() => expect(language().value).toBe('es'));
  expect(language().disabled).toBe(true);
  await reviewSample();
  expect(draft.draft_id).toBe(id(8));
  expect(nativePost.mock.calls[2][1]).not.toMatchObject({ request_id: originalKey });
});

it.each(['STALE_BASE_VERSION', 'SOURCE_CONNECTION_CHANGED'])('keeps sample review closed after %s', async code => {
  if (code === 'STALE_BASE_VERSION') stageSample = () => { throw refusal(code); };
  else sourceCurrent = false;
  await openSample();
  await screen.findByText(code === 'STALE_BASE_VERSION' ? /The listing changed/ : /The saved sample source is unavailable/);
  expect(screen.queryByRole('button', { name: 'Review sample changes' })).toBeNull();
  expect(nativePut).not.toHaveBeenCalled();
});

const capabilities: SellerWorkspaceCapabilities = {
  ...guidedCapabilities,
  sources: { enabled: false, status: 'unavailable', reason: 'disabled' },
};
function DescriptionEntry() {
  const [view, navigate] = useState<WorkspaceView>('listing');
  return <SellerListingDraftProvider enabled sampleCapability={false}>
    <GuidedListingFlow view={view} navigate={navigate} capabilities={capabilities} connections={[]}>
      <WorkspaceOverview connections={[]} view={view} onViewChange={navigate} />
      <div hidden={view !== 'listing'}><SavedListingEditor active={view === 'listing'} /></div>
      <div hidden={view !== 'manage'}><SellerPublications active={view === 'manage'} enabled descriptionEdits /></div>
    </GuidedListingFlow>
  </SellerListingDraftProvider>;
}

async function openDescription() {
  fireEvent.click(screen.getByRole('button', { name: /Manage listings/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit published description' }));
}

it('stages and edits a private description through Manage listings with the published base version', async () => {
  render(<DescriptionEntry />);
  await screen.findByRole('textbox', { name: 'Title' });
  await openDescription();
  fireEvent.click(await screen.findByRole('button', { name: 'Open private description draft' }));
  const description = '#seller-listing-description-publication';
  await waitFor(() => expect(document.querySelector<HTMLTextAreaElement>(description)?.value).toBe(baseContent.description));
  expect(nativePost).toHaveBeenCalledWith(descriptionStage, expect.objectContaining({
    description: baseContent.description, expected_base_version_id: publication.listing_version_id, request_id: expect.any(String),
  }), expect.anything());
  expect(document.querySelector<HTMLTextAreaElement>('#seller-listing-title-publication')?.readOnly).toBe(true);
  fireEvent.change(document.querySelector(description)!, { target: { value: 'A new description' } });
  fireEvent.change(language(), { target: { value: 'en' } });
  fireEvent.click(button('Save private draft'));
  await waitFor(() => expect(nativePut).toHaveBeenCalledWith(draftPath, expect.objectContaining({
    draft_id: id(7), expected_version: 1, content: expect.objectContaining({ description: 'A new description', listing_language: 'en' }),
  }), expect.anything()));
});

it('shows the stale base refusal without replacing the private editor', async () => {
  stageDescription = () => { throw refusal('STALE_BASE_VERSION'); };
  render(<DescriptionEntry />);
  await screen.findByRole('textbox', { name: 'Title' });
  await openDescription();
  fireEvent.click(await screen.findByRole('button', { name: 'Open private description draft' }));
  await screen.findByText(/This listing changed. Refresh your published listings/);
  expect(ordinary.draft_id).toBe(id(6));
  expect(nativePut).not.toHaveBeenCalled();
});

it('keeps dirty private edits when the seller tries to stage the published description', async () => {
  render(<DescriptionEntry />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), { target: { value: 'Unsaved private title' } });
  await openDescription();
  await screen.findByText(/Save your changes in Describe and price before opening a publication review/);
  expect(screen.queryByRole('button', { name: 'Open private description draft' })).toBeNull();
  expect(nativePost).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLTextAreaElement>('#seller-listing-title')?.value).toBe('Unsaved private title');
});
