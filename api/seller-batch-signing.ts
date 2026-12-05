import {refusePlatformCorrection} from '@/lib/publicPresentation';
import { nativeRead, nativeWrite, sessionLifecycle, uuid, digest } from '@/api/connector-seller-settings';
import { isCompleteLicenseSelection, type LicenseSelection } from '@/api/listingLicenses';
export interface LicenceCarry {
  source_version_id: string;
  source_acceptance_id: string;
}
export interface PreparationBinding {
  licence_carry?: LicenceCarry;
  preparation_id: string; seller_id: string; organization_id: string | null; draft_id: string; draft_version: number;
  approval_id: string; listing_id: string; version_id: string; base_version_id: string | null;
  source_hash: string; render_hash: string; enrichment_hash: string; sample_set_hash: string;
  legal_selection_hash: string; legal_document_hash: string; legal_identity_hash: string; legal_identity_version: number | null;
}
export interface PreparationView {
  id: string; status: 'prepared' | 'signed' | 'published' | 'superseded'; binding: PreparationBinding;
  signed_coverage_hash: string | null; coverage_hash: string; acceptance_id: string | null; signing_required: boolean;
}
export interface SigningInstrument extends PreparationView { license_selection: LicenseSelection }
export interface SigningRequest { request_id: string; csrf: string; reauth_token?: string; instruments: { preparation_id: string; coverage_hash: string; selection: LicenseSelection }[] }
const base = '/seller-workspace';
export function validView(v: PreparationView) {
  const b = v?.binding;
  // Preparation POST/signing receipts omit selection; GET adds JSON null for
  // an unlicensed approval. Signing readers still require a complete selection.
  try { refusePlatformCorrection(v); refusePlatformCorrection(b); if ('license_selection' in v && v.license_selection !== null) refusePlatformCorrection(v.license_selection); } catch { return false; }
  return v && uuid(v.id) && b && b.preparation_id === v.id && digest(v.coverage_hash)
    && (['signed','published'].includes(v.status) ? digest(v.signed_coverage_hash) : v.signed_coverage_hash === null)
    && ['prepared', 'signed', 'published', 'superseded'].includes(v.status) && typeof v.signing_required === 'boolean'
    && (v.acceptance_id === null || uuid(v.acceptance_id))
    && [b.seller_id, b.draft_id, b.approval_id, b.listing_id, b.version_id].every(uuid)
    && (b.licence_carry === undefined || (b.licence_carry !== null &&
      (v.status === 'signed' || v.status === 'published') && !v.signing_required &&
      uuid(b.licence_carry.source_version_id) && b.licence_carry.source_version_id === b.base_version_id &&
      uuid(b.licence_carry.source_acceptance_id) && b.licence_carry.source_acceptance_id === v.acceptance_id))
    && (b.organization_id === null || uuid(b.organization_id)) && (b.base_version_id === null || uuid(b.base_version_id))
    && Number.isSafeInteger(b.draft_version) && b.draft_version >= 1
    && (b.legal_identity_version === null || Number.isSafeInteger(b.legal_identity_version))
    && [b.source_hash, b.render_hash, b.enrichment_hash, b.sample_set_hash, b.legal_selection_hash, b.legal_document_hash, b.legal_identity_hash].every(digest);
}
// Each read rejects data fetched under a superseded token, so a batch that straddles a
// sibling's refresh fails closed with SESSION_CHANGED and the user reloads the batch.
export async function readSigningInstruments(ids: string[]): Promise<SigningInstrument[]> {
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length || !ids.every(uuid)) throw new Error('INVALID_BATCH');
  const sameSession = sessionLifecycle();
  const results = await Promise.all(ids.map(async id => {
    const data = await nativeRead<SigningInstrument>(`${base}/listing-preparation/${id}`);
    refusePlatformCorrection(data);
    refusePlatformCorrection(data.license_selection);
    if (!validView(data) || data.id !== id || !data.license_selection || !isCompleteLicenseSelection(data.license_selection)) throw new Error('INVALID_INSTRUMENT');
    return data;
  }));
  if (!sameSession()) throw new Error('SESSION_CHANGED');
  return results;
}
export async function signInstruments(body: SigningRequest, signal?: AbortSignal): Promise<PreparationView[]> {
  refusePlatformCorrection(body);
  for (const instrument of body.instruments ?? []) { refusePlatformCorrection(instrument); refusePlatformCorrection(instrument.selection); }
  if (!uuid(body.request_id) || !body.instruments.length || body.instruments.length > 50
    || new Set(body.instruments.map(i => i.preparation_id)).size !== body.instruments.length) throw new Error('INVALID_BATCH');
  const data = await nativeWrite<{ instruments: PreparationView[] }>(`${base}/listing-licences/sign`, body, signal);
  if (!Array.isArray(data?.instruments) || data.instruments.length !== body.instruments.length
    || new Set(data.instruments.map(i => i.id)).size !== body.instruments.length
    || !data.instruments.every(v => validView(v) && v.status === 'signed' && !v.signing_required && uuid(v.acceptance_id)
      && body.instruments.some(i => i.preparation_id === v.id && i.coverage_hash === v.coverage_hash))) throw new Error('INVALID_RECEIPT');
  return data.instruments;
}
