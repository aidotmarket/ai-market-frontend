// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { AxiosError } from 'axios';
import { api } from '@/api/client';
import { nativeClient, nativeSession } from '@/api/connector-seller-settings';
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
const descriptionStage = `/seller-workspace/listing-publications/${publication.listing_id}/description`;
const draftPath = '/seller-workspace/listing-draft';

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

let ordinary: SavedListingDraft;
let stageDescription: (request: { description: string }) => SavedListingDraft;
let putDraft: (request: { draft_id: string; expected_version: number; content: ListingDraftContent }) => SavedListingDraft;
let nativePut: MockInstance<typeof nativeClient.put>;
let nativePost: MockInstance<typeof nativeClient.post>;

beforeEach(() => {
  sessionStorage.clear();
  useAuthStore.setState({ user: { id: id(99) } as User, token: 'synthetic-session' });
  ordinary = { draft_id: id(6), content: { ...baseContent, title: 'My private draft' }, version: 3, updated_at: publication.published_at };
  stageDescription = request => {
    ordinary = { ...sampleDraft({ description: request.description, listing_language: 'es' }),
      draft_id: id(7), purpose: null };
    return ordinary;
  };
  putDraft = ({ draft_id, expected_version, content }) => {
    const current = ordinary;
    if (draft_id !== current.draft_id) throw refusal('NOT_FOUND', 404);
    if (expected_version !== current.version) throw refusal('Draft changed. Reload the saved draft before saving again.');
    const saved = { ...current, content, version: JSON.stringify(content) === JSON.stringify(current.content) ? current.version : current.version + 1 };
    ordinary = saved;
    return saved;
  };

  vi.spyOn(api, 'get').mockImplementation(async path => {
    switch (path) {
      case '/seller-workspace/listing-publications': return { data: { items: [publication], page: 0, has_more: false } };
      case draftPath: return { data: { draft: ordinary } };
      case '/seller-workspace/listing-source': return { data: { source: source } };
      case `/listings/${publication.listing_id}`: return { data: { id: publication.listing_id, description: baseContent.description } };
      default: throw refusal('NOT_FOUND', 404);
    }
  });
  vi.spyOn(nativeClient, 'get').mockImplementation(async path => {
    if (path === draftPath) return { data: { draft: ordinary } };
    throw refusal('NOT_FOUND', 404);
  });
  nativePut = vi.spyOn(nativeClient, 'put').mockImplementation(async (path, body) => {
    if (path !== draftPath) throw Error(`Unexpected PUT ${path}`);
    return { data: { draft: putDraft(body as Parameters<typeof putDraft>[0]) } };
  });
  nativePost = vi.spyOn(nativeClient, 'post').mockImplementation(async (path, body) => {
    if (path === descriptionStage) return { data: stageDescription(body as Parameters<typeof stageDescription>[0]) };
    throw Error(`Unexpected POST ${path}`);
  });
  vi.mocked(readListingReview).mockImplementation(async (_signal, draftId) => ({
    draft_id: draftId ?? undefined, draft_version: ordinary.version, source_version: source.version,
    fields: ordinary.content, rendered_html: '<p>Saved sample review</p>', presentation_version: 'seller-listing-review-v4',
    review_hash: hash, render_hash: hash, source_hash: hash, confirmation_version: 'seller-listing-confirmation-v6',
    confirmation_statements: {}, approval_available: false, missing_fields: [],
  }));
});

afterEach(() => {
  cleanup();
  resetSellerListingDraftOwnerForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(readListingReview).mockReset();
  useAuthStore.setState({ user: null, token: null });
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const language = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Original listing language' });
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

const editionPath = `/seller-workspace/listing-publications/${publication.listing_id}/new-edition`;
const edition = {edition_name: '1.1', whats_changed: 'Added sales.\nNew totals.'};
const editionDraft: SavedListingDraft = {
  ...sampleDraft(), purpose: 'new_edition', content: {...baseContent, ...edition, price: '25', tags: 'sales',
    license: 'Research', category: 'financial-data'},
};

function EditionEntry() {
  const [view, navigate] = useState<WorkspaceView>('manage');
  return <SellerListingDraftProvider enabled sampleCapability={false}>
    <GuidedListingFlow view={view} navigate={navigate} capabilities={capabilities} connections={[]}>
      <output>{view}</output>
      <button onClick={()=>navigate('listing')}>Edit</button>
      <div hidden={view !== 'listing'}><SavedListingEditor active={view === 'listing'} /></div>
      <div hidden={view !== 'manage'}><SellerPublications active={view === 'manage'} enabled /></div>
    </GuidedListingFlow>
  </SellerListingDraftProvider>;
}

async function startEdition() {
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED', 'true');
  render(<EditionEntry />);
  fireEvent.click(await screen.findByRole('button', {name:'Publish an update'}));
  fireEvent.change(screen.getByLabelText('Edition name'), {target:{value: edition.edition_name}});
  fireEvent.change(screen.getByLabelText('What changed'), {target:{value: edition.whats_changed}});
}

it.each([undefined, 'TRUE', '1', 'false'])('leaves the live listing and its requests alone for %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED', flag);
  render(<EditionEntry />);
  await screen.findByText(publication.title);
  expect(screen.queryByText('Publish an update')).toBeNull();
  expect(nativePost).not.toHaveBeenCalled();
});

it('validates the name and note, then retries the same native request and opens the bound draft', async () => {
  await startEdition();
  const name = screen.getByLabelText<HTMLInputElement>('Edition name');
  const note = screen.getByLabelText<HTMLTextAreaElement>('What changed');
  const submit = button('Choose new files');
  for (const invalid of ['', '.1', 'a/b', 'a'.repeat(33), 'redacted', 'a'.repeat(32)]) {
    fireEvent.change(name, {target:{value:invalid}});
    fireEvent.click(submit);
    expect(document.activeElement).toBe(screen.getByRole('alert'));
  }
  fireEvent.change(name, {target:{value:' 1.1 '}});
  for (const invalid of [' ', 'x'.repeat(2001)]) {
    fireEvent.change(note, {target:{value:invalid}});
    fireEvent.click(submit);
    expect(note.value).toBe(invalid);
  }
  expect(nativePost).not.toHaveBeenCalled();
  fireEvent.change(note, {target:{value:edition.whats_changed}});
  nativePost.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(async () => {
    ordinary = editionDraft;
    return {data:ordinary};
  });
  fireEvent.click(submit);
  await screen.findByText('The update could not be confirmed. Try again.');
  fireEvent.click(submit);
  await screen.findByText('data');
  expect(nativePost).toHaveBeenCalledTimes(2);
  expect(nativePost.mock.calls[0][1]).toEqual(nativePost.mock.calls[1][1]);
  expect(nativePost).toHaveBeenCalledWith(editionPath, {...edition, expected_base_version_id: publication.listing_version_id,
    request_id:expect.any(String),csrf:nativeSession().csrf},expect.anything());
  expect(screen.getByText('Publish an update: '+publication.title)).toBeTruthy();
  fireEvent.click(button('Edit'));
  for (const field of ['Title','Tags','Your price (USD)']) {
    expect(screen.getByLabelText<HTMLInputElement>(field).readOnly).toBe(true);
  }
  expect(screen.getByLabelText<HTMLSelectElement>('Category').disabled).toBe(true);
  expect(screen.getByText('Research')).toBeTruthy();
  expect(screen.queryByLabelText('Your license')).toBeNull();
  fireEvent.change(screen.getByLabelText('Edition name'), {target:{value:'1.2'}});
  fireEvent.change(screen.getByLabelText('What changed'), {target:{value:'Updated totals'}});
  nativePut.mockImplementationOnce(async (path, body) => {
    const patch = (body as {content: ListingDraftContent}).content;
    ordinary = {...ordinary,version:2,content:{...ordinary.content,...patch}};
    return {data:{draft:ordinary}};
  });
  fireEvent.click(button('Save private draft'));
  await screen.findByText('Draft saved.');
  expect(nativePut).toHaveBeenCalledWith(draftPath,expect.objectContaining({draft_id:editionDraft.draft_id,
    content:expect.objectContaining({edition_name:'1.2',whats_changed:'Updated totals'})}),expect.anything());
  expect((nativePut.mock.calls[0][1] as {content: ListingDraftContent}).content).not.toHaveProperty('price');
});

it.each([
  ['Edition name', '1.2'], ['What changed', 'Revised totals'],
])('keeps the request ID after a 503 but renews it after editing %s and reloading', async (field, value) => {
  await startEdition();
  nativePost.mockRejectedValue(refusal('Unavailable', 503));
  const submit = async () => {
    fireEvent.click(button('Choose new files'));
    await screen.findByText('The update could not be confirmed. Try again.');
    return (nativePost.mock.lastCall![1] as {request_id: string}).request_id;
  };
  const first = await submit();
  expect(first).toEqual(expect.any(String));
  expect(await submit()).toBe(first);
  fireEvent.change(screen.getByLabelText(field), {target:{value}});
  cleanup();
  render(<EditionEntry />);
  expect((await screen.findByLabelText<HTMLInputElement | HTMLTextAreaElement>(field)).value).toBe(value);
  expect(await submit()).not.toBe(first);
});

it.each([
  ['EDITION_NAME_TAKEN','already in use'], ['EDITION_FILES_UNCHANGED','match the previous edition'],
  ['STALE_BASE_VERSION','listing changed'], ['DRAFT_IN_PROGRESS','draft in progress'],
  ['EDITION_DISABLED','unavailable right now'], ['STATE_STALE','no longer live'],
  ['AUTHORITY_REVIEW_REQUIRED','authority review'], ['contact','Remove contact details'],
])('keeps the form and focus but renews the request ID after %s and a reload', async (code, message) => {
  await startEdition();
  const failure = code === 'contact' ? new AxiosError('invalid',undefined,undefined,undefined,
    {status:422,data:{detail:[{msg:'Value error, Contact details are not allowed in the change note.'}]}} as never)
    : refusal({code});
  nativePost.mockRejectedValue(failure);
  fireEvent.click(button('Choose new files'));
  const alert = await screen.findByText(new RegExp(message));
  expect(document.activeElement).toBe(alert);
  cleanup();
  render(<EditionEntry />);
  expect((await screen.findByLabelText<HTMLInputElement>('Edition name')).value).toBe(edition.edition_name);
  expect(screen.getByLabelText<HTMLTextAreaElement>('What changed').value).toBe(edition.whats_changed);
  fireEvent.click(button('Choose new files'));
  await screen.findByText(new RegExp(message));
  expect(nativePost.mock.calls[1][1]).toMatchObject({request_id: expect.any(String)});
  expect(nativePost.mock.calls[1][1]).not.toMatchObject({
    request_id: (nativePost.mock.calls[0][1] as {request_id: string}).request_id,
  });
});

it('locks an approved edition on reload and returns to a new update form', async () => {
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','true');
  ordinary = {...editionDraft,history:{ever_approved:true,ever_published:false}};
  render(<EditionEntry />);
  await screen.findByText('Publish an update');
  fireEvent.click(button('Edit'));
  await screen.findByText('This update is approved. You can no longer edit it.');
  expect(screen.getByLabelText('Edition name').matches(':disabled')).toBe(true);
  fireEvent.click(button('Start the update again'));
  expect((await screen.findByLabelText<HTMLInputElement>('Edition name')).value).toBe('1.1');
});

it('shows the update form and validation in Simplified Chinese', async () => {
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','true');
  vi.spyOn(window.navigator,'language','get').mockReturnValue('zh-CN');
  render(<EditionEntry />);
  fireEvent.click(await screen.findByRole('button',{name:'发布更新'}));
  expect(screen.getByLabelText('版本名称')).toBeTruthy();
  expect(screen.getByLabelText('更新内容')).toBeTruthy();
  fireEvent.click(button('选择新文件'));
  expect(screen.getByRole('alert').textContent).toContain('请输入有效的版本名称');
  expect(nativePost).not.toHaveBeenCalled();
});
