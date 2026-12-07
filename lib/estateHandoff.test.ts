// @vitest-environment jsdom
import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {DecompressionStream as NodeDecompressionStream} from 'node:stream/web';
import {deflateRawSync} from 'node:zlib';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ESTATE_INVENTORY, ESTATE_PRESENTATION, estateSellerConfirmation, readEstatePresentation} from '@/api/listingAuthority';
import {createStandardSelection} from '@/api/listingLicenses';
import {nativeClient} from '@/api/connector-seller-settings';
import {estateAvailable, importAuthorityDraft, type AuthorityImportRequest} from '@/api/sellerWorkspace';
import {useAuthStore} from '@/store/auth';
import handoffs from '@/tests/fixtures/estate/estate_handoff_v2.json';
import mandate from '@/tests/fixtures/estate/estate_mandate_utc_v1.json';
import inventory from '@/tests/fixtures/estate/public-surface-inventory-estate-v1.json';
import {
  captureHandoff, clearHandoff, consumeHandoff, decodeHandoff, estateIdentityIssue, HANDOFF_TTL, HandoffError,
  isBucket, isEstate, matchGateway, MAX_ENCODED, MAX_EXPANDED, readEstateSampleLocator, saveEstateSampleLocator,
  strictJSON, takeHandoffFailure, validateEstateCard, validateHandoff,
} from './vectoraizHandoff';
import type {GatewayFile} from '@/types/sellerGateway';

const [bucket, gateway] = handoffs.valid;
const encode = (raw: string) => deflateRawSync(raw).toString('base64url');
const target = '/dashboard/gateways';
const receipt = {
  draft_id: '00112233-4455-6677-8899-aabbccddeeff', import_id: '00112233-4455-6677-8899-aabbccddee00',
  authority_version_id: '00112233-4455-6677-8899-aabbccddee01', listing_id: null,
};
const capability = {
  import_enabled: true, estate_import_enabled: true, contract_version: 'listing-authority-v1', handoff_versions: [1, 2],
  estate_presentation_version: ESTATE_PRESENTATION, estate_inventory_version: ESTATE_INVENTORY,
};

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('DecompressionStream', NodeDecompressionStream);
  vi.stubGlobal('crypto', webcrypto);
  window.history.replaceState(null, '', target);
  delete window.__vectoraizEntry;
  sessionStorage.clear();
  clearHandoff();
  useAuthStore.setState({user: null});
});
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();});

describe('estate wire and consent', () => {
  it.each(handoffs.valid)('decodes the pinned $name handoff without projecting optional fields', async ({encoded, handoff}) => {
    const value = await decodeHandoff(encoded);
    expect(value).toStrictEqual(handoff);
    expect(isEstate(value)).toBe(true);
    expect(isBucket(value)).toBe(handoff.route === 'bucket');
  });

  it.each(handoffs.invalid_wire)('rejects $name', async ({encoded}) => {
    await expect(decodeHandoff(encoded)).rejects.toBeInstanceOf(HandoffError);
  });

  it('refuses duplicates, floats, bad Unicode sizes, non-calendar dates, and wrong route commitments', () => {
    const raw = JSON.stringify(gateway.handoff);
    expect(() => strictJSON(raw.replace('"version":2', '"version":2,"version":2'))).toThrow(HandoffError);
    expect(() => strictJSON(raw.replace('"version":2', '"version":2.0'))).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, draft: {...gateway.handoff.draft, title: 'é'.repeat(128)}})).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, draft: {...gateway.handoff.draft, title: '\uD800'}})).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, draft: {...gateway.handoff.draft, description: '\u0001'.repeat(6144)}})).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, card: {...gateway.handoff.card, formats: ['pst']}})).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, card: {...gateway.handoff.card, date_from: '2025-02-29'}})).toThrow(HandoffError);
    expect(() => validateHandoff({...gateway.handoff, zip: {...gateway.handoff.zip, size: 2}})).toThrow(HandoffError);
    expect(() => validateHandoff({...bucket.handoff, source: {...bucket.handoff.source, file_count: 2}})).toThrow(HandoffError);
  });

  it('enforces compressed and independently expanded limits, and rejects trailing and truncated streams', async () => {
    const raw = JSON.stringify(gateway.handoff);
    for (const size of [MAX_EXPANDED - 1, MAX_EXPANDED]) {
      await expect(decodeHandoff(encode(raw.padEnd(size)))).resolves.toStrictEqual(gateway.handoff);
    }
    for (const fragment of ['A'.repeat(MAX_ENCODED + 1), encode(raw.padEnd(MAX_EXPANDED + 1)),
      gateway.encoded + 'AAAA', gateway.encoded.slice(0, -4)]) {
      await expect(decodeHandoff(fragment)).rejects.toBeInstanceOf(HandoffError);
    }
  });

  it('accepts native-sized uncompressed blocks at the exact encoded ceiling', async () => {
    const raw = JSON.stringify(gateway.handoff);
    const encoded = (size: number) => deflateRawSync(raw.padEnd(size), {level: 0}).toString('base64url');
    const exact = MAX_ENCODED * 3 / 4 - 5; // a single raw DEFLATE stored-block header
    expect(encoded(exact - 1)).toHaveLength(MAX_ENCODED - 1);
    expect(encoded(exact)).toHaveLength(MAX_ENCODED);
    for (const size of [exact - 1, exact]) await expect(decodeHandoff(encoded(size))).resolves.toEqual(gateway.handoff);
    await expect(decodeHandoff(encoded(exact + 1))).rejects.toBeInstanceOf(HandoffError);
  });

  it('clears a clipped link before asynchronous decoding and keeps only a plain retry signal', async () => {
    window.history.replaceState(null, '', target + '?keep=yes#vz=' + gateway.encoded.slice(0, -4));
    const work = captureHandoff();
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?keep=yes');
    await work;
    expect(await consumeHandoff('seller', target)).toBeNull();
    expect(takeHandoffFailure('seller', target)).toBe(true);
    expect(sessionStorage.length).toBe(0);
  });

  it('binds the session stash to the first-party route and signed-in account for 30 minutes', async () => {
    window.history.replaceState(null, '', target + '#vz=' + gateway.encoded);
    await captureHandoff();
    expect(await consumeHandoff('seller', '/dashboard/seller-workspace')).toBeNull();
    window.history.replaceState(null, '', target + '#vz=' + gateway.encoded);
    useAuthStore.setState({user: {id: 'seller'} as never});
    await captureHandoff();
    expect(await consumeHandoff('another seller', target)).toBeNull();
    expect(await consumeHandoff('seller', target)).toBeNull();

    vi.useFakeTimers({toFake: ['Date']});
    window.history.replaceState(null, '', target + '#vz=' + gateway.encoded);
    await captureHandoff();
    vi.setSystemTime(Date.now() + HANDOFF_TTL);
    expect(await consumeHandoff('seller', target)).toBeNull();
  });

  it.each(handoffs.gateway_browser_cases)('checks both private Gateway identifiers independently (%#)', ({terms, door_host, delivery_name, accepted}) => {
    expect(estateIdentityIssue(terms, door_host, [delivery_name]) === null).toBe(accepted);
  });

  it('selects one described object by exact hash and size even under the default discovery display name', async () => {
    const decoded = await decodeHandoff(gateway.encoded);
    if (isBucket(decoded)) throw new Error('Expected Gateway fixture');
    const zip = gateway.handoff.zip;
    const described = {present: true, size_bytes: zip.size, changed_at: '2026-01-01', display_name: 'file-0123abcd.bin',
      description: {state: 'described', described_at: '2026-01-02', sha256: zip.sha256}} as GatewayFile;
    expect(matchGateway(decoded, [described])).toEqual([described]);
    expect(() => matchGateway(decoded, [described, {...described, file_id: 'another'}])).toThrow(HandoffError);
    expect(() => matchGateway(decoded, [{...described, changed_at: '2026-01-03'}])).toThrow(HandoffError);
  });

  it('requires server estate and legacy capabilities', () => {
    expect(estateAvailable(capability)).toBe(true);
    expect(estateAvailable({...capability, estate_import_enabled: undefined})).toBe(false);
    expect(estateAvailable({...capability, import_enabled: false})).toBe(false);
    expect(estateAvailable({...capability, handoff_versions: [1]})).toBe(false);
  });

  it.each(['bucket', 'gateway'])('builds exact strict on/off seller confirmations for %s', () => {
    const shared = {draftId: receipt.draft_id, requestId: receipt.import_id, reviewHash: 'a'.repeat(64),
      renderHash: 'b'.repeat(64), bindingHash: 'c'.repeat(64), authorityConfirmed: true};
    const solo = {estate_mandate_authorised: 'I am authorised under the reviewed mandate to sell the data covered by this listing.'};
    const company = {organisation_authorised: 'I am authorised to sell this for my organisation'};
    expect(() => estateSellerConfirmation({...shared, variants: solo, authorityConfirmed: false})).toThrow();
    for (const [variant, variants] of [['estate_mandate_authorised', solo], ['organisation_authorised', company]] as const) {
      const legacy = estateSellerConfirmation({...shared, variants});
      const licensed = estateSellerConfirmation({...shared, variants, license: createStandardSelection(false)});
      expect(legacy).toMatchObject({authority_statement_variant: variant, confirmation_version: 'seller-listing-confirmation-v1-authority-v1',
        price_license_confirmed: true, sample_decision: 'none'});
      expect(licensed).toMatchObject({authority_statement_variant: variant, confirmation_version: 'seller-listing-confirmation-v3-authority-v1',
        price_confirmed: true, license_confirmed: true, covenant_authority_confirmed: true, sample_decision: 'none'});
      for (const body of [legacy, licensed]) {
        expect(body).toMatchObject({ownership_confirmed: true, privacy_confirmed: true, public_disclosure_confirmed: true,
          organisation_authority_confirmed: true});
        expect(body).not.toHaveProperty('sample_files_confirmed');
      }
    }
    for (const variants of [{}, {own_data: 'This is my own data; no organisation owns it'}, {...solo, ...company},
      {estate_mandate_authorised: 'Wrong statement'}]) {
      expect(() => estateSellerConfirmation({...shared, variants})).toThrow();
    }
  });
});

describe('estate custody and publication projection', () => {
  it('keeps only the seller-scoped sample commitment for the remaining lifetime, bound to the committed draft', async () => {
    vi.useFakeTimers({toFake: ['Date']});
    const handoff = await decodeHandoff(bucket.encoded);
    const expires = Date.now() + HANDOFF_TTL;
    saveEstateSampleLocator({handoff, expires, encoded: bucket.encoded, account: 'seller', route: '/dashboard/seller-workspace', key: receipt.import_id}, receipt);
    expect(readEstateSampleLocator('seller', '/dashboard/seller-workspace', receipt.draft_id)).toEqual({commitment: bucket.handoff.sample, importId: receipt.import_id});
    expect(readEstateSampleLocator('other', '/dashboard/seller-workspace', receipt.draft_id)).toBeNull();
    expect(readEstateSampleLocator('seller', '/dashboard/gateways', receipt.draft_id)).toBeNull();
    expect(readEstateSampleLocator('seller', '/dashboard/seller-workspace', receipt.listing_id)).toBeNull();
    const stash = Object.values(sessionStorage).join(' ');
    for (const field of ['pack_id', 'identity_terms', 'scope_review_sha256', bucket.encoded, bucket.handoff.zip.sha256]) {
      expect(stash).not.toContain(field);
    }
    vi.setSystemTime(expires);
    expect(readEstateSampleLocator('seller', '/dashboard/seller-workspace', receipt.draft_id)).toBeNull();
  });

  it('measures the JSON import body independently of the raw sample upload ceiling', async () => {
    const body: AuthorityImportRequest = {contract_version: 'listing-authority-v1', handoff: gateway.encoded,
      idempotency_key: receipt.import_id, account_id: receipt.draft_id, account_confirmed: true, target_confirmed: true,
      target: {type: 'gateway', gateway_id: receipt.draft_id, file_ids: [''], expected_metadata_revision: 23, delivery_name: 'estate.zip'}};
    const base = new TextEncoder().encode(JSON.stringify({...body, csrf: '0'.repeat(64)})).length;
    const post = vi.spyOn(nativeClient, 'post').mockResolvedValue({data: receipt});
    useAuthStore.setState({user: {id: receipt.draft_id} as never, token: 'test-token'});
    if (body.target.type !== 'gateway') throw new Error('Expected Gateway target');
    body.target.file_ids = ['x'.repeat(MAX_EXPANDED - base)];
    await expect(importAuthorityDraft(body)).resolves.toEqual(receipt);
    body.target.file_ids = ['x'.repeat(MAX_EXPANDED - base + 1)];
    await expect(importAuthorityDraft(body)).rejects.toThrow('AUTHORITY_REQUEST_TOO_LARGE');
    expect(post).toHaveBeenCalledOnce();
  });

  it('accepts exclusive midnight UTC, rejects an inclusive or invalid mandate boundary', () => {
    const dated = {...bucket.handoff, mandate: {...bucket.handoff.mandate, valid_from: mandate.dated.valid_from, valid_until: mandate.dated.valid_until}};
    expect(validateHandoff(dated)).toEqual(dated);
    expect(() => validateHandoff({...dated, mandate: {...dated.mandate, valid_until: '2024-02-29T23:59:59Z'}})).toThrow(HandoffError);
  });

  it('preserves the reviewed estate card exactly, including omitted versus explicit null date fields', () => {
    const {date_from: omitted, ...omittedStart} = inventory.public_fields.estate_card;
    expect(omitted).toBeTruthy();
    for (const card of [inventory.public_fields.estate_card, omittedStart, {...omittedStart, date_from: null}]) {
      const fields = {...inventory.public_fields, title: 'Estate', description: 'Reviewed', price: '10.00', estate_card: card};
      const response = readEstatePresentation({...inventory, id: receipt.draft_id, slug: 'estate', public_fields: fields});
      expect(response?.public_fields.estate_card).toStrictEqual(card);
      expect(validateEstateCard(response?.public_fields.estate_card)).toStrictEqual(card);
      for (const key of inventory.private_keys) expect(response?.public_fields).not.toHaveProperty(key);
    }
  });
});
