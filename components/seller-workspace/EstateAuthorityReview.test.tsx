// @vitest-environment jsdom
import {File as NodeFile} from 'node:buffer';
import {createHash, webcrypto} from 'node:crypto';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import PublicListingPage from '@/app/listings/[slug]/page';
import {ListingUnavailable} from '@/lib/listing-http-status';
import {EstateSampleLink} from '@/app/listings/[slug]/SampleFiles';
import {nativeClient} from '@/api/connector-seller-settings';
import {ESTATE_INVENTORY, ESTATE_PRESENTATION, type EstateSample} from '@/api/listingAuthority';
import {SAMPLE_MAX_FILE_BYTES, type AuthorityReview} from '@/api/sellerWorkspace';
import {useAuthStore} from '@/store/auth';
import {sessionCsrf} from '@/lib/session-csrf';
import handoffs from '@/tests/fixtures/estate/estate_handoff_v2.json';
import samples from '@/tests/fixtures/estate/estate_sample_csv_v1.json';
import mandate from '@/tests/fixtures/estate/estate_mandate_utc_v1.json';
import inventory from '@/tests/fixtures/estate/public-surface-inventory-estate-v1.json';
import {validateHandoff} from '@/lib/vectoraizHandoff';
import EstateAuthorityReview, {checkEstateSample, EstateCardView, EstateMandateReview} from './EstateAuthorityReview';
import VectoraizImport from './VectoraizImport';
import {EstateSellerApproval} from './SellerApproval';
import PurchaseEvidence from '@/components/orders/PurchaseEvidence';
import type {BuyerOrderDetail} from '@/types';

const wire = vi.hoisted(() => ({
  publicListing: vi.fn(), capabilities: vi.fn(), consume: vi.fn(), gateways: vi.fn(), gateway: vi.fn(), files: vi.fn(), draft: vi.fn(), import: vi.fn(),
}));
vi.mock('next/headers', () => ({headers: async () => new Headers()}));
vi.mock('@/lib/api', async original => ({
  ...await original<typeof import('@/lib/api')>(), fetchPublicListing: wire.publicListing,
}));
vi.mock('@/components/BuyButton', () => ({
  default: ({disabledReason}: {disabledReason?: string}) => <p>{disabledReason ?? 'Purchase available'}</p>,
}));
vi.mock('@/api/sellerWorkspace', async original => ({
  ...await original<typeof import('@/api/sellerWorkspace')>(),
  getAuthorityCapabilities: wire.capabilities, importAuthorityDraft: wire.import,
}));
vi.mock('@/api/sellerGateways', async original => ({
  ...await original<typeof import('@/api/sellerGateways')>(),
  listSellerGateways: wire.gateways, getSellerGateway: wire.gateway, readAuthorityGatewayFiles: wire.files,
}));
vi.mock('@/lib/vectoraizHandoff', async original => ({
  ...await original<typeof import('@/lib/vectoraizHandoff')>(), consumeHandoff: wire.consume,
}));
vi.mock('@/api/sellerListingDraft', async original => ({
  ...await original<typeof import('@/api/sellerListingDraft')>(), readListingDraft: wire.draft,
}));
vi.mock('@/components/gateways/PurchaserReview', () => ({default: () => <p>Saved review loaded</p>}));
vi.mock('@/api/sellerListingPublication', async original => ({
  ...await original<typeof import('@/api/sellerListingPublication')>(),
  readPublication: vi.fn().mockResolvedValue({publication_available: true, publication: null}),
}));
vi.mock('./SellerPublication', () => ({default: () => <p>Approved for publication</p>}));

const account = '00000000-0000-4000-8000-000000000001';
const draftId = '00000000-0000-4000-8000-000000000002';
const listingId = '00000000-0000-4000-8000-000000000003';
const importId = '00000000-0000-4000-8000-000000000004';
const authority = '00000000-0000-4000-8000-000000000005';
const listingVersion = '00000000-0000-4000-8000-000000000006';
const successorId = '00000000-0000-4000-8000-000000000007';
const gateway = handoffs.valid.find(v => v.name === 'gateway')!;
const fileFor = (text: string | Buffer, name = 'sample.csv') => new NodeFile([text], name) as unknown as File;
const hex = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
type Sample = Extract<EstateSample, {mode: 'standalone'}>;
const sample = gateway.handoff.sample as Sample;
const fields = inventory.public_fields;
const published = {
  authority_version_id: authority,
  published: {listing_version_id: listingVersion, stop_sequence: 0, state: 'current', estate: {
    authority_document_sha256: fields.authority_document_sha256, estate_zip_sha256: fields.estate_zip_sha256,
    effective_deadline: mandate.open_ended.effective_deadline, open_ended: true, expired: true,
  }},
} as AuthorityReview;

const draft = {draft_id: draftId, listing_id: listingId, authority_version_id: authority, version: 1,
  updated_at: '2026-01-01', content: {...gateway.handoff.draft, price: '10.00', license: 'Standard licence'}};

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  for (const mock of Object.values(wire)) mock.mockReset();
  sessionStorage.clear();
  useAuthStore.setState({user: {id: account, email: 'seller@example.test'} as never, token: 'test-access-token'});
});
afterEach(() => {cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();});

describe('estate Gateway consent', () => {
  function prepareGateway(host = 'neutral.invalid', enabled = true) {
    const current = {gateway_id: 'gateway', name: 'Gateway one', door_url: 'https://' + host, gateway_metadata_revision: 23};
    wire.capabilities.mockResolvedValue({import_enabled: true, contract_version: 'listing-authority-v1', handoff_versions: [1, 2],
      estate_import_enabled: enabled, estate_presentation_version: ESTATE_PRESENTATION, estate_inventory_version: ESTATE_INVENTORY});
    wire.consume.mockResolvedValue({handoff: validateHandoff(gateway.handoff), encoded: gateway.encoded,
      expires: Date.now() + 120000, account, route: '/dashboard/gateways', key: importId});
    wire.gateways.mockResolvedValue([current]);
    wire.gateway.mockResolvedValue(current);
    wire.files.mockResolvedValue({revision: 23, files: [{
      file_id: 'opaque-file', display_name: 'file-0123abcd.bin', present: true, size_bytes: gateway.handoff.zip.size,
      changed_at: '2026-01-01', description: {state: 'described', described_at: '2026-01-02', sha256: gateway.handoff.zip.sha256},
    }]});
    wire.draft.mockResolvedValue(draft);
    wire.import.mockResolvedValue({draft_id: draftId, listing_id: listingId, authority_version_id: authority, import_id: importId});
  }

  it('keeps the estate screen hidden when the capability defaults off', async () => {
    prepareGateway(undefined, false);
    render(<VectoraizImport mode="gateway"/>);
    await waitFor(() => expect(wire.consume).toHaveBeenCalledOnce());
    expect(screen.queryByRole('region', {name: 'From vectorAIz'})).toBeNull();
    expect(wire.gateways).not.toHaveBeenCalled();
    expect(wire.import).not.toHaveBeenCalled();
  });

  it('requires local terms, blocks each identifier, and imports the reviewed alias without private terms', async () => {
    prepareGateway();
    render(<VectoraizImport mode="gateway"/>);
    await screen.findByRole('option', {name: 'Gateway one'});
    fireEvent.click(screen.getByRole('button', {name: 'Check uploaded files'}));
    const accountTick = await screen.findByLabelText(/Import for my signed-in account/);
    const targetTick = screen.getByLabelText(/I reviewed this draft/);
    const terms = screen.getByLabelText(/Names to keep private/);
    const submit = screen.getByRole<HTMLButtonElement>('button', {name: 'Import private draft'});
    fireEvent.click(accountTick);
    for (const value of ['   ', 'neutral', 'ｅｓｔａｔｅ.zip']) {
      fireEvent.change(terms, {target: {value}});
      fireEvent.click(targetTick);
      expect(submit.disabled).toBe(true);
    }
    const canary = 'private synthetic name';
    fireEvent.change(terms, {target: {value: canary}});
    fireEvent.click(targetTick);
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await screen.findByText('Saved review loaded');
    expect(wire.import).toHaveBeenCalledExactlyOnceWith({
      contract_version: 'listing-authority-v1', handoff: gateway.encoded, idempotency_key: importId,
      account_id: account, account_confirmed: true, target_confirmed: true,
      target: {type: 'gateway', gateway_id: 'gateway', file_ids: ['opaque-file'], expected_metadata_revision: 23, delivery_name: 'estate.zip'},
    });
    expect(JSON.stringify(wire.import.mock.calls)).not.toContain(canary);
    expect(Object.values(sessionStorage).join(' ')).not.toContain(canary);
    expect(Object.values(sessionStorage).join(' ')).not.toContain('identity_terms');
  });

  it('checks a changed gateway address again before any import request', async () => {
    prepareGateway();
    render(<VectoraizImport mode="gateway"/>);
    await screen.findByRole('option', {name: 'Gateway one'});
    fireEvent.click(screen.getByRole('button', {name: 'Check uploaded files'}));
    fireEvent.click(await screen.findByLabelText(/Import for my signed-in account/));
    fireEvent.change(screen.getByLabelText(/Names to keep private/), {target: {value: 'confidential'}});
    fireEvent.click(screen.getByLabelText(/I reviewed this draft/));
    wire.gateway.mockResolvedValue({gateway_metadata_revision: 24, door_url: 'https://confidential.invalid'});
    fireEvent.click(screen.getByRole('button', {name: 'Import private draft'}));
    expect((await screen.findByRole('alert')).textContent).toContain('A private name appears in the gateway address');
    expect(wire.import).not.toHaveBeenCalled();
  });
});

describe('estate sample custody', () => {
  it.each(samples.cases)('checks the pinned CSV format example %#', async ({csv, accepted}) => {
    const body = fileFor(csv);
    const result = checkEstateSample(body, {...sample, size: body.size, sha256: hex(csv)});
    if (accepted) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow('AUTHORITY_SAMPLE_FORMAT');
  });

  it('keeps mode none free of uploads', () => {
    const put = vi.spyOn(nativeClient, 'put');
    render(<EstateAuthorityReview importId={importId} sample={{mode: 'none'}}/>);
    expect(screen.queryByLabelText('Choose reviewed sample')).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it('requires explicit selection and upload, then uses a raw file and first-party session proof', async () => {
    const put = vi.spyOn(nativeClient, 'put').mockResolvedValue({data: {receipt: 'verified', size: sample.size, sha256: sample.sha256}});
    render(<EstateAuthorityReview importId={importId} sample={sample}/>);
    const input = screen.getByLabelText('Choose reviewed sample');
    const chosen = fileFor(samples.sample_csv);
    fireEvent.change(input, {target: {files: [chosen]}});
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Upload reviewed sample'}));
    await screen.findByText('Reviewed sample uploaded.');
    expect(put).toHaveBeenCalledExactlyOnceWith(`/listing-authority/imports/${importId}/estate-sample`, chosen, expect.objectContaining({
      headers: {'Content-Type': 'text/csv', 'X-CSRF-Token': sessionCsrf('test-access-token'), Authorization: 'Bearer test-access-token',
        'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/)},
    }));
  });

  it('refuses same-size replacement and never starts custody without sign-in', async () => {
    const put = vi.spyOn(nativeClient, 'put');
    render(<EstateAuthorityReview importId={importId} sample={sample}/>);
    const input = screen.getByLabelText('Choose reviewed sample');
    fireEvent.change(input, {target: {files: [fileFor(samples.sample_csv.replace('17', '18'))]}});
    fireEvent.click(screen.getByRole('button', {name: 'Upload reviewed sample'}));
    expect((await screen.findByRole('alert')).textContent).toBe(inventory.refusals.AUTHORITY_SAMPLE_MISMATCH.message);
    fireEvent.change(input, {target: {files: [fileFor(samples.sample_csv)]}});
    useAuthStore.setState({token: null});
    fireEvent.click(screen.getByRole('button', {name: 'Upload reviewed sample'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Sign in again');
    expect(put).not.toHaveBeenCalled();
  });

  it('allows raw files above the JSON ceiling and at the default cap, and refuses one byte over', async () => {
    const overJson = Buffer.alloc(65537, 'x');
    const capped = Buffer.alloc(SAMPLE_MAX_FILE_BYTES, 'x');
    for (const data of [overJson, capped]) {
      const file = fileFor(data, 'sample.txt');
      await expect(checkEstateSample(file, {...sample, name: 'sample.txt', sha256: hex(data), size: data.length})).resolves.toBeUndefined();
    }
    const overCap = {name: 'sample.txt', size: SAMPLE_MAX_FILE_BYTES + 1} as File;
    await expect(checkEstateSample(overCap, {...sample, name: 'sample.txt', size: overCap.size})).rejects.toThrow('AUTHORITY_SAMPLE_TOO_LARGE');
  });

  it('calls only the guarded index-zero public download and speaks plainly if it becomes unavailable', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('raw server code', {status: 404}));
    vi.stubGlobal('fetch', fetch);
    render(<EstateSampleLink listingId={listingId} name="sample.csv"/>);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Download sample.csv'}));
    expect((await screen.findByRole('alert')).textContent).toContain('The listing may have changed.');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/sample\/0$/), {cache: 'no-store'});
    expect(screen.queryByText('raw server code')).toBeNull();
  });

  it('reuses the upload key after a retryable refusal and hides raw response text', async () => {
    const put = vi.spyOn(nativeClient, 'put').mockRejectedValueOnce({response: {status: 503, data: {detail: {code: 'AUTHORITY_ENFORCEMENT_UNAVAILABLE', message: 'raw internal reply'}}}})
      .mockResolvedValueOnce({data: {receipt: 'verified', size: sample.size, sha256: sample.sha256}});
    render(<EstateAuthorityReview importId={importId} sample={sample}/>);
    fireEvent.change(screen.getByLabelText('Choose reviewed sample'), {target: {files: [fileFor(samples.sample_csv)]}});
    fireEvent.click(screen.getByRole('button', {name: 'Upload reviewed sample'}));
    expect((await screen.findByRole('alert')).textContent).toContain(inventory.refusals.AUTHORITY_ENFORCEMENT_UNAVAILABLE.message);
    expect(screen.queryByText(/raw internal reply/)).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
    await screen.findByText('Reviewed sample uploaded.');
    expect(put.mock.calls[0][2]?.headers).toEqual(put.mock.calls[1][2]?.headers);
  });
});

describe('estate publication and expiry', () => {
  it('renders the exact public card fields as safe content and copies each digest from Show details', async () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: copy}});
    const marker = '<script>danger()</script> Administrator';
    const {container} = render(<EstateCardView fields={{...fields, estate_card: {...fields.estate_card,
      authority_statement: marker, date_until: null}, door_host: 'private.invalid'}}/>);
    expect(screen.getByText('No findings in scanned content')).toBeTruthy();
    expect(screen.getByText('2024-01-01')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.queryByText(/private.invalid/)).toBeNull();
    const details = screen.getByText('Show details').closest('details')!;
    expect(details.open).toBe(false);
    expect(container.querySelector('details code')?.textContent).toBe(fields.authority_document_sha256);
    details.open = true;
    fireEvent.click(within(details).getByRole('button', {name: 'Copy Authority document SHA-256'}));
    fireEvent.click(within(details).getByRole('button', {name: 'Copy Estate ZIP SHA-256'}));
    expect(copy.mock.calls).toEqual([[fields.authority_document_sha256], [fields.estate_zip_sha256]]);
    await screen.findByRole('status', {name: ''});
  });

  it('uses the exact covered presentation on the public listing and follows a withdrawn read to 404', async () => {
    const {date_from: start, ...card} = fields.estate_card;
    wire.publicListing.mockResolvedValueOnce({...inventory, id: listingId, slug: 'reviewed-estate',
      public_fields: {...fields, estate_card: card, title: 'Reviewed estate', description: 'The reviewed public description.',
        price: '10.00', license: 'Standard licence'}});
    render(await PublicListingPage({params: Promise.resolve({slug: 'reviewed-estate'})}));
    expect(screen.getByRole('heading', {name: 'Reviewed estate'})).toBeTruthy();
    expect(screen.getByText('The reviewed public description.')).toBeTruthy();
    expect(screen.getByText(card.date_until)).toBeTruthy();
    expect(screen.queryByText(start)).toBeNull();
    expect(screen.getByRole('button', {name: 'Download sample.csv'})).toBeTruthy();
    expect(screen.getByText('Show details').closest('details')?.open).toBe(false);

    wire.publicListing.mockRejectedValueOnce(new ListingUnavailable(404));
    await expect(PublicListingPage({params: Promise.resolve({slug: 'reviewed-estate'})})).rejects.toThrow('404');
  });

  it('does not send reconfirmation until the seller explicitly confirms and uses the committed listing version', async () => {
    const result = {draft_id: successorId, authority_version_id: successorId, listing_id: listingId};
    const post = vi.spyOn(nativeClient, 'post').mockResolvedValue({data: result});
    const onReconfirmed = vi.fn();
    render(<EstateMandateReview review={published} onReconfirmed={onReconfirmed}/>);
    expect(screen.getByRole('status').textContent).toContain('expired');
    fireEvent.click(screen.getByRole('button', {name: 'Confirm mandate again'}));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Confirm mandate again'}));
    await waitFor(() => expect(onReconfirmed).toHaveBeenCalledExactlyOnceWith(result));
    expect(post.mock.calls[0]?.[0]).toBe(`/listing-authority/versions/${authority}/estate-reconfirm`);
    expect(post.mock.calls[0]?.[1]).toEqual({expected_current_version: listingVersion, idempotency_key: expect.any(String),
      confirmed: true, csrf: sessionCsrf('test-access-token')});
    expect(published.authority_version_id).toBe(authority);
  });

  it('withdraws with the closed reason, then offers only local renewal for that mandate', async () => {
    const post = vi.spyOn(nativeClient, 'post').mockResolvedValue({data: {receipt: 'stop', cutoff_at: mandate.open_ended.invalid_at, authority_version_id: authority}});
    render(<EstateMandateReview review={published} onReconfirmed={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button', {name: 'Withdraw mandate'}));
    fireEvent.click(screen.getByRole('button', {name: 'Withdraw mandate'}));
    await screen.findByRole('link', {name: 'Renew in vectorAIz'});
    expect(screen.queryByRole('button', {name: 'Confirm mandate again'})).toBeNull();
    expect(post.mock.calls[0]?.[0]).toBe(`/listing-authority/versions/${authority}/estate-withdraw`);
    expect(post.mock.calls[0]?.[1]).toMatchObject({reason: 'mandate_withdrawn', expected_current_version: listingVersion});
  });

  it.each(['dated', 'stopped', 'historical'])('does not offer website reconfirmation on a %s version', state => {
    const publishedState = published.published!;
    const review = {...published, published: {...publishedState, ...(state === 'stopped' ? {state: 'stopped' as const, stop_sequence: 1} :
      state === 'historical' ? {state: 'historical' as const} : {estate: {...publishedState.estate!, open_ended: false}})}};
    render(<EstateMandateReview review={review} onReconfirmed={vi.fn()}/>);
    expect(screen.queryByRole('button', {name: 'Confirm mandate again'})).toBeNull();
  });

  it.each(['bucket', 'gateway'])('requires the seller tick and uses the correct %s freeze endpoint', async route => {
    const hash = 'a'.repeat(64);
    const review = {authority_version_id: authority, purchaser_view: route === 'gateway' ? {} : null, seller_review: {
      review_hash: hash, render_hash: hash, authority_binding_hash: hash,
      statement_variants: {estate_mandate_authorised: 'I am authorised under the reviewed mandate to sell the data covered by this listing.'},
    }} as AuthorityReview;
    const post = vi.spyOn(nativeClient, 'post').mockResolvedValue({data: route === 'gateway' ? {authority_version_id: authority, binding_hash: hash} :
      {id: 'approval', review_hash: hash, render_hash: hash, sample_decision: 'none'}});
    render(<EstateSellerApproval review={review} draft={draft} listingId={listingId} onRefresh={vi.fn()}/>);
    const button = screen.getByRole<HTMLButtonElement>('button', {name: 'Confirm seller review'});
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/I am authorised under the reviewed mandate/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('I confirm all of the above.'));
    await act(async () => {fireEvent.click(button);});
    expect(post.mock.calls[0]?.[0]).toBe(route === 'gateway' ? `/listing-authority/versions/${authority}/confirm-seller` : '/seller-workspace/listing-approval');
    expect(post.mock.calls[0]?.[1]).toMatchObject({organisation_authority_confirmed: true, authority_statement_variant: 'estate_mandate_authorised', sample_decision: 'none'});
  });

  it('publishes the frozen Bucket approval with first-party proof when licences are off', async () => {
    const hash = 'a'.repeat(64);
    const review = {authority_version_id: authority, purchaser_view: null, seller_review: {
      review_hash: hash, render_hash: hash, authority_binding_hash: hash,
      statement_variants: {estate_mandate_authorised: 'I am authorised under the reviewed mandate to sell the data covered by this listing.'},
    }} as AuthorityReview;
    const post = vi.spyOn(nativeClient, 'post')
      .mockResolvedValueOnce({data: {id: 'approval', review_hash: hash, render_hash: hash, sample_decision: 'none'}})
      .mockResolvedValueOnce({data: {listing_id: listingId}});
    const refresh = vi.fn();
    render(<EstateSellerApproval review={review} draft={draft} listingId={listingId} onRefresh={refresh}/>);
    fireEvent.click(screen.getByLabelText('I confirm all of the above.'));
    fireEvent.click(screen.getByRole('button', {name: 'Confirm seller review'}));
    fireEvent.click(await screen.findByRole('button', {name: 'Publish listing'}));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(post.mock.calls[1]?.[0]).toBe('/seller-workspace/listing-publication');
    expect(post.mock.calls[1]?.[1]).toMatchObject({approval_id: 'approval', review_hash: hash, render_hash: hash,
      csrf: sessionCsrf('test-access-token')});
  });

  it('shows only the order-version ZIP digest to the buyer after withdrawal', () => {
    const order = {listing_notice: 'Removed by the seller.', estate_zip_sha256: fields.estate_zip_sha256,
      delivery_access_state: 'within_order_terms'} as unknown as BuyerOrderDetail;
    const {rerender, container} = render(<PurchaseEvidence order={order} isBuyerOfRecord={false}/>);
    expect(screen.queryByText('Show details')).toBeNull();
    rerender(<PurchaseEvidence order={order} isBuyerOfRecord/>);
    expect(container.querySelector('details code')?.textContent).toBe(fields.estate_zip_sha256);
    expect(container.querySelector('details')?.open).toBe(false);
    expect(screen.queryByText(fields.authority_document_sha256)).toBeNull();
  });
});
