// @vitest-environment jsdom
import {File as NodeFile} from 'node:buffer';
import {webcrypto, createHash} from 'node:crypto';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import ListingDocumentsEditor from './ListingDocumentsEditor';
import * as api from '@/api/listingDocuments';
import type {DocumentKind, SellerDocuments} from '@/types/listingDocuments';
import {documentsFixture, documentFixture} from '@/tests/listingDocumentsFixture';
import {advanceAuthSessionOwner} from '@/lib/auth-session-owner';

vi.mock('@/api/listingDocuments', () => ({readListingDocuments: vi.fn(), saveDocumentDraft: vi.fn(), publishDocument: vi.fn(), withdrawDocument: vi.fn(), discardDocumentDraft: vi.fn()}));
let server: SellerDocuments;
beforeEach(() => {
  vi.resetAllMocks(); server = documentsFixture();
  vi.stubGlobal('crypto', webcrypto);
  vi.mocked(api.readListingDocuments).mockImplementation(async () => structuredClone(server));
  vi.mocked(api.saveDocumentDraft).mockImplementation(async (_id, kind, content) => {
    const state = server.documents[kind];
    const draft = documentFixture(kind, {...content, revision: state.max_revision + 1});
    state.max_revision = draft.revision; state.draft = draft; return draft;
  });
  vi.mocked(api.publishDocument).mockImplementation(async (_id, kind) => {
    const state = server.documents[kind];
    state.published = {...state.draft!, state: 'published', published_at: '2026-11-01T12:00:00Z'};
    state.draft = null; return state.published;
  });
  vi.mocked(api.withdrawDocument).mockImplementation(async (_id, kind) => {
    const state = server.documents[kind];
    state.withdrawn = {...state.published!, state: 'withdrawn'}; state.published = null; return state.withdrawn;
  });
  vi.mocked(api.discardDocumentDraft).mockImplementation(async (_id, kind) => {
    const draft = server.documents[kind].draft!; server.documents[kind].draft = null; return draft;
  });
});
afterEach(() => {cleanup(); vi.unstubAllGlobals();});
const region = (kind: DocumentKind = 'technical_markdown') => within(screen.getByRole('region', {name: kind === 'technical_markdown' ? 'Technical documentation' : 'Data sheet'}));
async function mount() {
  render(<ListingDocumentsEditor listingId="synthetic-listing"/>);
  await screen.findByRole('region', {name: 'Technical documentation'});
}
function fillTechnical() {
  fireEvent.change(region().getByRole('textbox', {name: 'Technical documentation title'}), {target: {value: 'New guide'}});
  fireEvent.change(region().getByRole('textbox', {name: 'Technical document'}), {target: {value: '**Local source**'}});
}

it('shows an optional section without calling document routes until a Workspace listing exists', () => {
  render(<ListingDocumentsEditor/>);
  expect(screen.getByText(/Publish your listing first/)).toBeTruthy();
  expect(screen.getByText(/never block listing publication/)).toBeTruthy();
  expect(api.readListingDocuments).not.toHaveBeenCalled();
});

it('adds, saves, previews the server render, publishes, replaces, discards and withdraws technical documentation', async () => {
  await mount();
  expect(region().getByText('Not added')).toBeTruthy();
  expect(region().queryByRole('button', {name: 'Publish technical document'})).toBeNull();
  fillTechnical();
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await waitFor(() => expect(region().getByText('Draft')).toBeTruthy());
  expect(region().queryByRole('button', {name: 'Publish technical document'})).toBeNull();
  fireEvent.click(region().getByRole('button', {name: 'Preview exactly what buyers see'}));
  const publish = await screen.findByRole('button', {name: 'Publish technical document'});
  const preview = region().getByLabelText('Technical documentation publication preview');
  expect(preview.querySelector('strong')?.textContent).toBe('RENDER');
  expect(preview.textContent).not.toContain('Local source');
  fireEvent.click(publish);
  await waitFor(() => expect(region().getByText(/Published · revision 2/)).toBeTruthy());
  expect(api.publishDocument).toHaveBeenCalledWith('synthetic-listing', 'technical_markdown', 2, 'a'.repeat(64), expect.any(AbortSignal));
  fireEvent.click(region().getByRole('button', {name: 'Replace'}));
  fireEvent.change(region().getByRole('textbox', {name: 'Technical document'}), {target: {value: 'replacement'}});
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await screen.findByText(/Draft · revision 3/);
  fireEvent.click(region().getByRole('button', {name: 'Discard draft'}));
  await waitFor(() => expect(region().queryByRole('button', {name: 'Discard draft'})).toBeNull());
  expect(api.discardDocumentDraft).toHaveBeenCalledWith('synthetic-listing', 'technical_markdown', 3, expect.any(AbortSignal));
  fireEvent.click(region().getByRole('button', {name: 'Withdraw'}));
  await waitFor(() => expect(region().getByText('Withdrawn')).toBeTruthy());
  expect(api.withdrawDocument).toHaveBeenCalledWith('synthetic-listing', 'technical_markdown', 2, expect.any(AbortSignal));
  expect(screen.getByText(/Copies already downloaded/)).toBeTruthy();
});

it.each(['title', 'body'])('invalidates the publication preview when the %s changes', async field => {
  await mount(); fillTechnical();
  fireEvent.click(region().getByRole('button', {name: 'Preview exactly what buyers see'}));
  await screen.findByRole('button', {name: 'Publish technical document'});
  fireEvent.change(region().getByRole('textbox', {name: field === 'title' ? 'Technical documentation title' : 'Technical document'}), {target: {value: 'changed'}});
  expect(region().queryByRole('button', {name: 'Publish technical document'})).toBeNull();
});

it('preserves and counts astral values up to and beyond 50,000 without truncating on load or paste', async () => {
  server.documents.technical_markdown = {max_revision: 2, draft: documentFixture('technical_markdown', {revision: 2, body_markdown: '🫨'.repeat(50001)}), published: null, withdrawn: null};
  await mount();
  const body = region().getByRole('textbox', {name: 'Technical document'}) as HTMLTextAreaElement;
  expect([...body.value]).toHaveLength(50001); expect(body.hasAttribute('maxlength')).toBe(false);
  expect(region().getByText('50,001 / 50,000')).toBeTruthy();
  expect((region().getByRole('button', {name: 'Save document draft'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(body, {target: {value: '🫨'.repeat(50000)}});
  expect([...body.value]).toHaveLength(50000);
  expect(region().getByText('50,000 / 50,000')).toBeTruthy();
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await waitFor(() => expect(api.saveDocumentDraft).toHaveBeenCalled());
  expect(vi.mocked(api.saveDocumentDraft).mock.calls[0][2]).toMatchObject({body_markdown: '🫨'.repeat(50000)});
});

it.each(['draft', 'publish', 'withdraw', 'discard-draft'] as const)('reloads a 409 on %s and does not replay it', async action => {
  server.documents.technical_markdown = {max_revision: 2, draft: documentFixture('technical_markdown', {revision: 2}), published: documentFixture('technical_markdown', {state: 'published', revision: 1, published_at: '2026-11-01T00:00:00Z'}), withdrawn: null};
  await mount();
  if (action === 'publish') {
    fireEvent.click(region().getByRole('button', {name: 'Preview exactly what buyers see'}));
    await screen.findByRole('button', {name: 'Publish technical document'});
  }
  const mutation = action === 'draft' ? api.saveDocumentDraft : action === 'publish' ? api.publishDocument : action === 'withdraw' ? api.withdrawDocument : api.discardDocumentDraft;
  vi.mocked(mutation).mockImplementationOnce(async () => {
    server.documents.technical_markdown = {max_revision: 9, draft: documentFixture('technical_markdown', {title: 'Newer window guide', revision: 9}), published: null, withdrawn: null};
    throw {isAxiosError: true, response: {status: 409, data: {detail: action === 'publish' ? 'DOCUMENT_CHANGED' : 'DOCUMENT_REVISION_CONFLICT'}}};
  });
  const callsBefore = vi.mocked(mutation).mock.calls.length;
  fireEvent.click(region().getByRole('button', {name: action === 'draft' ? 'Save document draft' : action === 'publish' ? 'Publish technical document' : action === 'withdraw' ? 'Withdraw' : 'Discard draft'}));
  await screen.findByText(/changed in another window/);
  expect((region().getByRole('textbox', {name: 'Technical documentation title'}) as HTMLInputElement).value).toBe('Newer window guide');
  expect(vi.mocked(mutation).mock.calls.length).toBe(callsBefore + 1);
  expect(region().queryByRole('button', {name: 'Publish technical document'})).toBeNull();
});

it.each([
  [422, {field:'/title',message:'Remove contact details and off-platform payment instructions.'}, 'Remove contact details and payment instructions from your document'],
  [422, [{msg:'private validation text'}], 'Documents could not be updated'],
  [422, 'DATA_SHEET_INVALID_URL', 'Use a stable, public, non-expiring https address'],
  [422, 'DATA_SHEET_INVALID_FILENAME', 'Choose a PDF with a simple filename'],
  [422, 'DOCUMENT_KIND_CONTENT_MISMATCH', 'Use text for technical documentation'],
  ...['BAD_ORIGIN', 'CSRF_REQUIRED', 'UNKNOWN_CODE_123'].map(code => [422, code, 'Documents could not be updated'] as const),
  [403, 'FIRST_PARTY_SESSION_REQUIRED', 'Sign in on the ai.market website'],
  [422, 'Rendering budget exceeded. Simplify this document.', 'Documents could not be updated'],
  [422, 'Remove contact details from this document.', 'Documents could not be updated'],
] as const)('shows actionable server errors for %i %j', async (status, detail, text) => {
  await mount(); fillTechnical();
  vi.mocked(api.saveDocumentDraft).mockRejectedValueOnce({isAxiosError: true, response: {status, data: {detail}}});
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await screen.findByText(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  expect(api.publishDocument).not.toHaveBeenCalled();
});

it('shows an unavailable PDF message and a hidden published state while still allowing withdrawal', async () => {
  server.data_sheet_available = false;
  server.documents.data_sheet_pdf = {max_revision: 2, published: documentFixture('data_sheet_pdf', {state: 'published', revision: 2, published_at: '2026-11-01T00:00:00Z'}), draft: null, withdrawn: null};
  await mount();
  const pdf = region('data_sheet_pdf');
  expect(pdf.getByText(/Published but hidden until public business names are on/)).toBeTruthy();
  expect(pdf.getByText(/Data sheets become available/)).toBeTruthy();
  expect(pdf.queryByLabelText('Choose PDF (local check only)')).toBeNull();
  fireEvent.click(pdf.getByRole('button', {name: 'Withdraw'}));
  await waitFor(() => expect(region('data_sheet_pdf').getByText('Withdrawn')).toBeTruthy());
});

it('hashes a selected PDF locally and saves only metadata and its public address before publishing', async () => {
  const network = vi.fn(() => {throw new Error('File uploads forbidden');});
  vi.stubGlobal('fetch', network); vi.stubGlobal('XMLHttpRequest', network);
  await mount(); const pdf = region('data_sheet_pdf');
  const bytes = '%PDF-1.7\nSynthetic data sheet';
  const file = new NodeFile([bytes], 'local.pdf', {type: 'application/pdf'});
  fireEvent.change(pdf.getByLabelText('Choose PDF (local check only)'), {target: {files: [file]}});
  expect((await pdf.findByText(createHash('sha256').update(bytes).digest('hex'))).closest('details')?.open).toBe(false);
  fireEvent.change(pdf.getByRole('textbox', {name: 'Data sheet title'}), {target: {value: 'Specs'}});
  fireEvent.change(pdf.getByRole('textbox', {name: 'Public PDF address'}), {target: {value: 'https://cdn.example.com/local.pdf'}});
  fireEvent.click(pdf.getByRole('button', {name: 'Preview exactly what buyers see'}));
  fireEvent.click(await screen.findByRole('button', {name: 'Publish data sheet'}));
  await waitFor(() => expect(region('data_sheet_pdf').getByText(/Published · revision 1/)).toBeTruthy());
  expect(api.saveDocumentDraft).toHaveBeenCalledWith('synthetic-listing', 'data_sheet_pdf', {
    expected_revision: 0, title: 'Specs', pdf_url: 'https://cdn.example.com/local.pdf', pdf_filename: 'local.pdf', pdf_size_bytes: Buffer.byteLength(bytes), pdf_sha256: createHash('sha256').update(bytes).digest('hex'),
  }, expect.any(AbortSignal));
  expect(network).not.toHaveBeenCalled();
});

it('refuses an invalid local file without saving a draft', async () => {
  await mount();
  fireEvent.change(region('data_sheet_pdf').getByLabelText('Choose PDF (local check only)'), {target: {files: [new NodeFile(['not PDF'], 'fake.pdf')]}});
  await screen.findByText(/The PDF could not be read. Choose it again./);
  expect(api.saveDocumentDraft).not.toHaveBeenCalled();
});

it('preserves unsaved PDF fields when saving the technical document', async () => {
  await mount();
  fireEvent.change(region('data_sheet_pdf').getByRole('textbox', {name: 'Data sheet title'}), {target: {value: 'Unsaved PDF title'}});
  fireEvent.change(region('data_sheet_pdf').getByRole('textbox', {name: 'Public PDF address'}), {target: {value: 'https://cdn.example.com/unsaved.pdf'}});
  fillTechnical(); fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await screen.findByText('Draft', {exact: true});
  expect((region('data_sheet_pdf').getByRole('textbox', {name: 'Data sheet title'}) as HTMLInputElement).value).toBe('Unsaved PDF title');
  expect((region('data_sheet_pdf').getByRole('textbox', {name: 'Public PDF address'}) as HTMLInputElement).value).toBe('https://cdn.example.com/unsaved.pdf');
});

it('withdraws the published revision while a newer draft remains', async () => {
  server.documents.technical_markdown = {max_revision: 7, draft: documentFixture('technical_markdown', {revision: 7}), published: documentFixture('technical_markdown', {state: 'published', revision: 4, published_at: '2026-11-01T00:00:00Z'}), withdrawn: null};
  await mount();
  fireEvent.click(region().getByRole('button', {name: 'Withdraw'}));
  await waitFor(() => expect(region().queryByRole('button', {name: 'Withdraw'})).toBeNull());
  expect(region().getByRole('button', {name: 'Discard draft'})).toBeTruthy();
  expect(api.withdrawDocument).toHaveBeenCalledWith('synthetic-listing', 'technical_markdown', 4, expect.any(AbortSignal));
  expect(server.documents.technical_markdown.draft?.revision).toBe(7);
});

it('fails closed when the conflict reload fails and permits an explicit retry', async () => {
  await mount(); fillTechnical();
  vi.mocked(api.saveDocumentDraft).mockRejectedValueOnce({isAxiosError: true, response: {status: 409}});
  vi.mocked(api.readListingDocuments).mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  await screen.findByText(/Reload the current documents before continuing/);
  expect(screen.queryByRole('region', {name: 'Technical documentation'})).toBeNull();
  expect(region('data_sheet_pdf').getByRole('button', {name: 'Save document draft'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Reload documents'}));
  await screen.findByRole('region', {name: 'Technical documentation'});
});

it('maps a render-budget refusal to customer guidance', async () => {
  await mount(); fillTechnical();
  vi.mocked(api.saveDocumentDraft).mockRejectedValueOnce({isAxiosError: true, response: {status: 422, data: {detail: {code: 'DOCUMENT_RENDER_BUDGET', message: 'Simplify this document to preview it.'}}}});
  fireEvent.click(region().getByRole('button', {name: 'Preview exactly what buyers see'}));
  await screen.findByText(/This document is too complex to preview/);
  expect(api.publishDocument).not.toHaveBeenCalled();
});

it('clears private editor state when the signed-in session lifecycle changes', async () => {
  server.documents.technical_markdown = {max_revision: 1, draft: documentFixture('technical_markdown', {title: 'Private old session guide'}), published: null, withdrawn: null};
  await mount();
  expect((region().getByRole('textbox', {name: 'Technical documentation title'}) as HTMLInputElement).value).toBe('Private old session guide');
  server = documentsFixture();
  act(() => {advanceAuthSessionOwner(false);});
  await waitFor(() => expect((region().getByRole('textbox', {name: 'Technical documentation title'}) as HTMLInputElement).value).toBe(''));
  expect(screen.queryByDisplayValue('Private old session guide')).toBeNull();
});


it.each(['', '   \n\t'])('prevents saving or previewing an empty technical body %j', async body => {
  await mount(); fillTechnical();
  fireEvent.change(region().getByRole('textbox', {name: 'Technical document'}), {target: {value: body}});
  for (const name of ['Save document draft', 'Preview exactly what buyers see']) {
    const button = region().getByRole('button', {name}) as HTMLButtonElement;
    expect(button.disabled).toBe(true); fireEvent.click(button);
  }
  expect(api.saveDocumentDraft).not.toHaveBeenCalled();
  expect(api.publishDocument).not.toHaveBeenCalled();
});

it('prevents publishing a server-returned empty technical draft', async () => {
  await mount(); fillTechnical();
  vi.mocked(api.saveDocumentDraft).mockImplementationOnce(async () => {
    const draft = documentFixture('technical_markdown', {body_markdown: '   ', revision: 1});
    server.documents.technical_markdown = {max_revision: 1, draft, published: null, withdrawn: null};
    return draft;
  });
  fireEvent.click(region().getByRole('button', {name: 'Preview exactly what buyers see'}));
  const publish = await screen.findByRole('button', {name: 'Publish technical document'}) as HTMLButtonElement;
  expect(publish.disabled).toBe(true); fireEvent.click(publish);
  expect(api.publishDocument).not.toHaveBeenCalled();
});

it.each(['technical_markdown', 'data_sheet_pdf'] as const)('preserves the other mounted editor through a %s conflict and explicit reload', async kind => {
  server.documents.data_sheet_pdf = {max_revision: 1, draft: documentFixture('data_sheet_pdf'), published: null, withdrawn: null};
  await mount(); fillTechnical();
  fireEvent.change(region('data_sheet_pdf').getByRole('textbox', {name: 'Data sheet title'}), {target: {value: 'Unsaved PDF title'}});
  const other = kind === 'technical_markdown' ? 'data_sheet_pdf' : 'technical_markdown';
  const field = region(other).getByRole('textbox', {name: other === 'technical_markdown' ? 'Technical document' : 'Data sheet title'}) as HTMLInputElement;
  const value = field.value;
  let finishRead!: (value: SellerDocuments) => void;
  const delayRead = () => vi.mocked(api.readListingDocuments).mockImplementationOnce(() => new Promise(resolve => {finishRead = resolve;}));
  delayRead();
  vi.mocked(api.saveDocumentDraft).mockImplementationOnce(async () => {
    server.documents[kind] = {max_revision: 9, draft: documentFixture(kind, {title: 'Other window', revision: 9}), published: null, withdrawn: null};
    throw {isAxiosError: true, response: {status: 409}};
  });
  fireEvent.click(region(kind).getByRole('button', {name: 'Save document draft'}));
  await waitFor(() => expect(api.readListingDocuments).toHaveBeenCalledTimes(2));
  expect(field.isConnected).toBe(true); expect(field.value).toBe(value);
  await act(async () => {finishRead(structuredClone(server));});
  await screen.findByText(/changed in another window/);
  expect(field.isConnected).toBe(true); expect(field.value).toBe(value);
  delayRead();
  fireEvent.click(screen.getByRole('button', {name: 'Reload documents'}));
  await waitFor(() => expect(api.readListingDocuments).toHaveBeenCalledTimes(3));
  expect(field.isConnected).toBe(true); expect(field.value).toBe(value);
  await act(async () => {finishRead(structuredClone(server));});
  await waitFor(() => expect((region(other).getByRole('button', {name: 'Save document draft'}) as HTMLButtonElement).disabled).toBe(false));
  expect(field.isConnected).toBe(true); expect(field.value).toBe(value);
});


it.each(['technical_markdown', 'data_sheet_pdf'] as const)('restores both editors after a %s conflict, failed reload and successful other-kind action', async kind => {
  for (const documentKind of ['technical_markdown', 'data_sheet_pdf'] as const) {
    server.documents[documentKind] = {max_revision: 1, draft: documentFixture(documentKind), published: null, withdrawn: null};
  }
  await mount();
  const other = kind === 'technical_markdown' ? 'data_sheet_pdf' : 'technical_markdown';
  const otherEditor = screen.getByRole('region', {name: other === 'technical_markdown' ? 'Technical documentation' : 'Data sheet'});
  const documents = screen.getByRole('region', {name: 'Documents'});
  vi.mocked(api.saveDocumentDraft).mockRejectedValueOnce({isAxiosError: true, response: {status: 409}});
  vi.mocked(api.readListingDocuments).mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(region(kind).getByRole('button', {name: 'Save document draft'}));
  await screen.findByText(/Reload the current documents before continuing/);
  expect(screen.queryByRole('region', {name: kind === 'technical_markdown' ? 'Technical documentation' : 'Data sheet'})).toBeNull();
  expect(otherEditor.isConnected).toBe(true);
  fireEvent.click(region(other).getByRole('button', {name: 'Discard draft'}));
  await waitFor(() => {
    for (const documentKind of ['technical_markdown', 'data_sheet_pdf'] as const) {
      const title = region(documentKind).getByRole('textbox', {name: documentKind === 'technical_markdown' ? 'Technical documentation title' : 'Data sheet title'});
      expect(title.closest('fieldset')!.disabled).toBe(false);
    }
  });
  expect(screen.getByRole('region', {name: 'Documents'})).toBe(documents);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.readListingDocuments).toHaveBeenCalledTimes(3);
  expect(api.discardDocumentDraft).toHaveBeenCalledWith('synthetic-listing', other, 1, expect.any(AbortSignal));
});

// GET /seller/listings/{id}/documents runs assert_user_capability(user, db, "seller"), which answers
// 403 with this detail while seller setup is unfinished (backend app/api/deps.py, resolve_user_capability).
const capabilityRefusal = (missing_steps: string[], reason = 'readiness_gap', effective_status = 'provisioning') => ({
  isAxiosError: true,
  response: {status: 403, data: {detail: {error: 'capability_required', capability: 'seller', persisted_status: 'active', effective_status, missing_steps, reason}}},
});

it('explains unfinished Stripe payouts calmly when the documents cannot open, without a reload or editor', async () => {
  vi.mocked(api.readListingDocuments).mockRejectedValue(capabilityRefusal(['stripe_payouts_live']));
  render(<ListingDocumentsEditor listingId="synthetic-listing"/>);
  const notice = await screen.findByText(/Documents unlock after seller setup is complete/);
  expect(notice.textContent).toBe('Documents unlock after seller setup is complete. Then you can add documents to this listing.');
  expect(notice.closest('[role="status"]')?.className).not.toMatch(/red/);
  const link = screen.getByRole('link', {name: 'Finish Stripe payouts setup'});
  expect(link.getAttribute('href')).toBe('/dashboard');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', {name: 'Reload documents'})).toBeNull();
  expect(screen.queryByText(/could not be updated/)).toBeNull();
  expect(screen.queryByText(/Loading documents/)).toBeNull();
  expect(screen.queryByRole('region', {name: 'Technical documentation'})).toBeNull();
  expect(screen.queryByRole('region', {name: 'Data sheet'})).toBeNull();
  expect(api.readListingDocuments).toHaveBeenCalledTimes(1);
});

it('links every missing seller setup step in setup order, including a missing second factor', async () => {
  vi.mocked(api.readListingDocuments).mockRejectedValue(capabilityRefusal(['stripe_payouts_live', 'totp_enabled']));
  render(<ListingDocumentsEditor listingId="synthetic-listing"/>);
  await screen.findByText(/Documents unlock after seller setup is complete/);
  expect(screen.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Turn on two-step sign-in', '/dashboard/settings#security'],
    ['Finish Stripe payouts setup', '/dashboard'],
  ]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', {name: 'Reload documents'})).toBeNull();
});

it.each([
  ['suspended seller', capabilityRefusal([], 'suspended', 'suspended'), /We couldn't load your documents just now/],
  ['seller not requested', capabilityRefusal([], 'not_requested', 'not_requested'), /We couldn't load your documents just now/],
  ['unknown setup step', capabilityRefusal(['future_step']), /We couldn't load your documents just now/],
  ['Stripe payout status unknown', capabilityRefusal(['stripe_payouts_live'], 'durable_signal_unavailable'), /We couldn't load your documents just now/],
  ['payout status unknown with another missing step', capabilityRefusal(['stripe_payouts_live', 'totp_enabled'], 'durable_signal_unavailable'), /We couldn't load your documents just now/],
  ['server error', {isAxiosError: true, response: {status: 500}}, /We couldn't load your documents just now/],
  ['network error', new Error('Offline'), /We couldn't load your documents just now/],
  ['connector session', {isAxiosError: true, response: {status: 403, data: {detail: 'FIRST_PARTY_SESSION_REQUIRED'}}}, /Sign in on the ai.market website/],
] as const)('keeps other opening errors as a reloadable alert that never says "could not be updated": %s', async (_name, failure, text) => {
  vi.mocked(api.readListingDocuments).mockRejectedValueOnce(failure);
  render(<ListingDocumentsEditor listingId="synthetic-listing"/>);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(text);
  expect(alert.textContent).not.toMatch(/could not be updated/);
  expect(screen.queryByText(/Documents unlock after seller setup/)).toBeNull();
  expect(screen.queryByRole('link', {name: 'Finish Stripe payouts setup'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Reload documents'}));
  await screen.findByRole('region', {name: 'Technical documentation'});
});

it('keeps the update error for a seller setup refusal while saving', async () => {
  await mount(); fillTechnical();
  vi.mocked(api.saveDocumentDraft).mockRejectedValueOnce(capabilityRefusal(['stripe_payouts_live']));
  fireEvent.click(region().getByRole('button', {name: 'Save document draft'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Documents could not be updated. Reload their current state and try again.');
  expect(screen.queryByText(/Documents unlock after seller setup/)).toBeNull();
});
