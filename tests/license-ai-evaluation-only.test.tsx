// @vitest-environment jsdom
import {webcrypto} from 'node:crypto';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {useState} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {api} from '@/api/client';
import {
  createStandardSelection, isCompleteLicenseSelection, LICENSE_HASHES_1_0, submitCustomLicenseText,
  type LicenseSelection,
} from '@/api/listingLicenses';
import {sameLicenseSelection} from '@/api/sellerListingReview';
import type {SellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import ListingLicenseDisclosure from '@/components/ListingLicenseDisclosure';
import SellerLicenseSelection from '@/components/seller-workspace/SellerLicenseSelection';
import {hashLicenseComponentBytes, sha256} from '@/lib/customLicenseVerification';
import {EVALUATION_ONLY_BUYER_SUMMARY, EVALUATION_ONLY_CUSTOM_ADDENDUM, EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {
  AI_USE_MODE_EVALUATION_ONLY as mode, covenantLicenseHash, evaluationOnlyLicenceEnabled, LICENSE_HASHES_EVALUATION_ONLY,
} from '@/lib/licenseStock';
import {isListingLicenseDetails} from '@/lib/listingLicense';
import type {ListingLicenseDetails} from '@/types';
import {covenantText, riderEvaluationText, standardEvaluationText} from './fixtures/i1-licence-vectors';

const listingId = '33333333-3333-4333-8333-333333333333';
const params = {ai_training: false, ai_use_mode: mode};
const standard: ListingLicenseDetails = {
  code: 'standard', version: '1.1', params,
  summary: ['You may commercialise AI models.'],
  full_text_url: 'https://ai.market/licenses/standard/1.1/ai-evaluation-only',
  download_url: 'https://ai.market/licenses/standard/1.1/ai-evaluation-only?download=1',
  sha256: LICENSE_HASHES_EVALUATION_ONLY.standard_1_1,
  rider_sha256: null, covenant_code: 'marketplace-listing', covenant_version: '1.0',
  covenant_sha256: LICENSE_HASHES_1_0.covenant,
};
const customText = 'Fixed-configuration evaluation is permitted. Sharing with affiliates or contractors is prohibited.\n';
const customBytes = new TextEncoder().encode(customText);

function textResponse(text: string, digest?: string, status = 200) {
  return new Response(text, {
    status,
    headers: {'Content-Type': 'text/plain', ...(digest ? {'X-License-Sha256': digest} : {})},
  });
}

function stockResponse(url: string) {
  if (url === '/licenses/standard/1.1/ai-evaluation-only?download=1')
    return textResponse(standardEvaluationText, standard.sha256);
  if (url === '/licenses/ai-training-rider/1.0/evaluation-only?download=1')
    return textResponse(riderEvaluationText, LICENSE_HASHES_EVALUATION_ONLY.rider_1_0);
  const covenantVersion = /^\/licenses\/marketplace-listing\/(1\.[012])\?download=1$/.exec(url)?.[1] as keyof typeof covenantText | undefined;
  if (covenantVersion) return textResponse(covenantText[covenantVersion], covenantLicenseHash(covenantVersion));
  return new Response(null, {status: 404});
}

async function customBinding(): Promise<ListingLicenseDetails> {
  const source_sha256 = await sha256(customBytes);
  const customParams = {...params, source_sha256};
  const digest = await hashLicenseComponentBytes(customBytes, {
    kind: 'license', code: 'custom', version: '1', params: customParams,
  });
  const path = `/api/v1/listings/${listingId}/license-document`;
  return {...standard, code: 'custom', version: '1', params: customParams, full_text_url: path,
    download_url: `${path}?download=1`, sha256: digest, rider_sha256: LICENSE_HASHES_EVALUATION_ONLY.rider_1_0};
}

function customResponse(binding: ListingLicenseDetails) {
  return {
    status: 200, data: customBytes.buffer,
    headers: {
      'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="listing-${listingId}-licence.txt"`,
      'x-license-source-sha256': binding.params.source_sha256, 'x-license-sha256': binding.sha256,
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => stockResponse(url)));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:verified-licence');
    static revokeObjectURL = vi.fn();
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('preserves the old backend selector and legacy licence verification without the capability', async () => {
  const oldCapabilities = {listing_licenses: true} as SellerWorkspaceCapabilities;
  expect(evaluationOnlyLicenceEnabled(oldCapabilities)).toBe(false);
  expect(evaluationOnlyLicenceEnabled(null)).toBe(false);
  expect(evaluationOnlyLicenceEnabled({...oldCapabilities, license_ai_evaluation_only: 'true'} as never)).toBe(false);
  expect(evaluationOnlyLicenceEnabled({...oldCapabilities, license_ai_evaluation_only: true})).toBe(true);
  render(<SellerLicenseSelection value={createStandardSelection()} onChange={vi.fn()}
    evaluationOnlyEnabled={evaluationOnlyLicenceEnabled(oldCapabilities)} />);
  expect(screen.queryByRole('radio', {name: 'AI evaluation and benchmarking only'})).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name: 'Allow AI/ML training'}).checked).toBe(true);

  const legacy = {...standard, code: 'standard' as const, version: '1.0', params: {ai_training: true},
    full_text_url: '/licenses/standard/1.0/ai-training', download_url: '/licenses/standard/1.0/ai-training?download=1',
    sha256: LICENSE_HASHES_1_0.standard.true};
  const record = (await import('./fixtures/s1735_license_record.json')).default;
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    url === legacy.download_url ? textResponse(record.license.text, legacy.sha256) : stockResponse(url)));
  render(<ListingLicenseDisclosure license={legacy} />);
  expect(await screen.findByText('Verified licence')).toBeTruthy();
});

it('upgrades a Standard v1.0 draft only after explicit selection, and switches Custom to exact version 1', async () => {
  function Form() {
    const [value, setValue] = useState<LicenseSelection>({
      ...createStandardSelection(), version: '1.0', covenant_version: '1.0',
      license_sha256: LICENSE_HASHES_1_0.standard.true, covenant_sha256: LICENSE_HASHES_1_0.covenant,
      seller_acceptance: {signer_name: 'Sam Seller', signer_title: 'Owner', authority_confirmed: true},
    });
    return <><SellerLicenseSelection value={value} onChange={setValue} evaluationOnlyEnabled />
      <output data-testid="wire">{JSON.stringify(value)}</output></>;
  }
  render(<Form />);
  const wire = () => JSON.parse(screen.getByTestId('wire').textContent!);
  expect(screen.getByRole<HTMLInputElement>('radio', {name: 'Full AI use'}).checked).toBe(true);
  expect(wire().version).toBe('1.0');
  fireEvent.click(screen.getByRole('radio', {name: 'AI evaluation and benchmarking only'}));
  expect(wire()).toMatchObject({
    ...params, version: '1.1', covenant_version: '1.1',
    license_sha256: standard.sha256, seller_acceptance: {authority_confirmed: false},
  });
  expect(screen.getByText(EVALUATION_ONLY_SELLER_SUMMARY)).toBeTruthy();
  expect(screen.queryByText(/commercialise models/)).toBeNull();
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>('checkbox', {name: 'Confirm covenant and authority'}).disabled).toBe(false));
  fireEvent.click(screen.getByRole('radio', {name: /My own licence/}));
  expect(wire()).toMatchObject({kind: 'custom', version: '1', ...params, rider_sha256: LICENSE_HASHES_EVALUATION_ONLY.rider_1_0});
  vi.spyOn(api, 'get').mockResolvedValue({data: {full_text: riderEvaluationText}});
  fireEvent.click(screen.getByRole('button', {name: 'Read AI-Training Rider'}));
  expect(screen.getByRole('link', {name: 'Open in new tab'}).getAttribute('href')).toBe('/licenses/ai-training-rider/1.0/evaluation-only');
  await screen.findByText(/The Licensor permits the Licensee/);
  fireEvent.click(screen.getByRole('button', {name: 'Close'}));
  fireEvent.click(screen.getByRole('radio', {name: 'No AI use'}));
  expect(wire()).toMatchObject({kind: 'custom', version: '1.0', ai_training: false, rider_sha256: LICENSE_HASHES_1_0.rider.false});
  expect(wire()).not.toHaveProperty('ai_use_mode');
});

it('binds Custom text submission to the mode and preserves both legacy Custom versions', async () => {
  const binding = await customBinding();
  const result = {id: listingId, title: 'Terms', text: customText, content_type: 'text/plain',
    size_bytes: customBytes.length, status: 'active', source_sha256: binding.params.source_sha256, license_sha256: binding.sha256};
  const post = vi.spyOn(api, 'post').mockResolvedValue({status: 201, data: result});
  expect(await submitCustomLicenseText('Terms', customText, false, mode)).toEqual(result);
  expect(post).toHaveBeenCalledWith('/licenses/custom', {title: 'Terms', text: customText, ...params}, expect.anything());
  await expect(submitCustomLicenseText('Terms', customText, true, mode)).rejects.toThrow('LICENSE_SELECTION_INVALID');
  expect(post).toHaveBeenCalledOnce();

  const selection: LicenseSelection = {
    ...createStandardSelection(false, mode), kind: 'custom', version: '1', license_document_id: listingId,
    license_sha256: binding.sha256, rider_sha256: binding.rider_sha256,
    seller_acceptance: {signer_name: 'Sam Seller', signer_title: 'Owner', authority_confirmed: true},
  };
  expect(isCompleteLicenseSelection(selection)).toBe(true);
  expect(isCompleteLicenseSelection({...selection, version: '1.0'})).toBe(false);
  expect(isCompleteLicenseSelection({...selection, rider_sha256: null})).toBe(false);
  const {ai_use_mode: omitted, ...legacy} = selection;
  for (const ai_training of [false, true]) {
    const left = {...legacy, ai_training, rider_sha256: LICENSE_HASHES_1_0.rider[ai_training ? 'true' : 'false']};
    expect(isCompleteLicenseSelection(left)).toBe(true);
    expect(isCompleteLicenseSelection({...left, version: '1.0'})).toBe(true);
  }
  expect(omitted).toBe(mode);
  expect(sameLicenseSelection(selection, legacy)).toBe(false);
});

it.each(['1.0', '1.1', '1.2'] as const)('verifies Standard against the bound Covenant %s and shows only approved summary copy', async version => {
  const verified = vi.fn();
  const license = {...standard, covenant_version: version, covenant_sha256: covenantLicenseHash(version)!};
  expect(isListingLicenseDetails(license)).toBe(true);
  render(<ListingLicenseDisclosure license={license} listingId={listingId} onVerificationChange={verified} />);
  expect(await screen.findByText('Verified licence')).toBeTruthy();
  expect(verified).toHaveBeenLastCalledWith(true);
  expect(screen.getByText(EVALUATION_ONLY_BUYER_SUMMARY)).toBeTruthy();
  expect(screen.queryByText(/commercialise AI models/)).toBeNull();
});

it('verifies the authenticated Custom text, exact Rider and Covenant before marking verified', async () => {
  const license = await customBinding();
  const get = vi.spyOn(api, 'get').mockResolvedValue(customResponse(license));
  render(<ListingLicenseDisclosure license={license} listingId={listingId} />);
  expect(await screen.findByText('Verified licence')).toBeTruthy();
  expect(screen.getByText(EVALUATION_ONLY_CUSTOM_ADDENDUM)).toBeTruthy();
  expect(screen.getByText(/seller's own licence must also expressly authorise access by any affiliates and contractors/)).toBeTruthy();
  expect(screen.queryByText(EVALUATION_ONLY_BUYER_SUMMARY)).toBeNull();
  expect(get).toHaveBeenCalledWith(`/listings/${listingId}/license-document?download=1`, expect.anything());
  expect(fetch).toHaveBeenCalledWith('/licenses/ai-training-rider/1.0/evaluation-only?download=1', expect.anything());
});

it.each([
  {version: '1.0'}, {variant: 'no-ai-training'}, {rider_sha256: LICENSE_HASHES_EVALUATION_ONLY.rider_1_0},
  {params: {ai_training: false, ai_use_mode: null}}, {params: {...params, ai_training: true}},
  {params: {...params, ai_use_mode: 'no_ai_training'}}, {params: {...params, source_sha256: 'a'.repeat(64)}},
  {params: {ai_training: false}}, {params: {...params, extra: true}}, {covenant_version: undefined}, {covenant_code: 'other'},
  {covenant_sha256: 'a'.repeat(64)}, {download_url: '/licenses/standard/1.1/no-ai-training?download=1'},
])('refuses invalid Standard metadata before any document fetch: %j', patch => {
  const license = {...standard, ...patch} as ListingLicenseDetails;
  expect(isListingLicenseDetails(license)).toBe(false);
  render(<ListingLicenseDisclosure license={license} listingId={listingId} />);
  expect(screen.getByText(/couldn’t confirm/)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['missing-rider', 'wrong-rider', 'missing-source', 'wrong-source', 'wrong-version', 'different-listing'])(
  'refuses invalid Custom metadata before fetching: %s', async fault => {
    const license = await customBinding();
    const get = vi.spyOn(api, 'get');
    if (fault === 'missing-rider') license.rider_sha256 = null;
    if (fault === 'wrong-rider') license.rider_sha256 = LICENSE_HASHES_1_0.rider.false;
    if (fault === 'missing-source') delete license.params.source_sha256;
    if (fault === 'wrong-source') license.params.source_sha256 = 'A'.repeat(64);
    if (fault === 'wrong-version') license.version = '1.0';
    render(<ListingLicenseDisclosure license={license}
      listingId={fault === 'different-listing' ? 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' : listingId} />);
    expect(screen.getByText(/couldn’t confirm/)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  },
);

it.each([
  ['missing digest header', standardEvaluationText, undefined, 200],
  ['wrong digest header on valid bytes', standardEvaluationText, LICENSE_HASHES_1_0.standard.false, 200],
  ['substituted bytes with the correct header', 'Legacy body', standard.sha256, 200],
  ['old backend 404', null, undefined, 404],
  ['wrong successful status', standardEvaluationText, standard.sha256, 206],
] as const)('leaves the instrument unverified for %s', async (_label, text, digest, status) => {
  const verified = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/standard/')
    ? textResponse(text ?? '', digest, status) : stockResponse(url)));
  render(<ListingLicenseDisclosure license={standard} listingId={listingId} onVerificationChange={verified} />);
  await waitFor(() => expect(screen.queryByText('Checking the licence…')).toBeNull());
  expect(verified).toHaveBeenLastCalledWith(false);
  expect(screen.queryByText('Verified licence')).toBeNull();
  expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes('no-ai-training'))).toBe(true);
});

it('rejects a corrupt Covenant even when its header matches the binding', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('marketplace-listing')
    ? textResponse('Corrupt Covenant content', standard.covenant_sha256) : stockResponse(url)));
  render(<ListingLicenseDisclosure license={standard} />);
  expect(await screen.findByText(/couldn’t confirm/)).toBeTruthy();
  expect(screen.queryByText('Verified licence')).toBeNull();
});

it.each(['X-License-Source-Sha256', 'X-License-Sha256', 'application/pdf', 'source-bytes', 'rider-404'])(
  'leaves Custom unverified when a required component fails: %s', async fault => {
    const license = await customBinding();
    const response = customResponse(license);
    if (fault === 'X-License-Source-Sha256') response.headers['x-license-source-sha256'] = 'a'.repeat(64);
    if (fault === 'X-License-Sha256') delete (response.headers as Record<string, unknown>)['x-license-sha256'];
    if (fault === 'application/pdf') response.headers['content-type'] = 'application/pdf';
    if (fault === 'source-bytes') response.data = new TextEncoder().encode('Changed terms.\n').buffer;
    if (fault === 'rider-404') vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('evaluation-only')
      ? new Response(null, {status: 404}) : stockResponse(url)));
    vi.spyOn(api, 'get').mockResolvedValue(response);
    render(<ListingLicenseDisclosure license={license} listingId={listingId} />);
    await waitFor(() => expect(screen.queryByText('Checking the licence…')).toBeNull());
    expect(screen.queryByText('Verified licence')).toBeNull();
    if (fault !== 'rider-404') expect(screen.queryByRole('link', {name: 'Download copy'})).toBeNull();
  },
);
