import {api} from './client';
import {MAX_CUSTOM_LICENSE_CODEPOINTS, canonicalizeCustomText, verifyCustomText} from '@/lib/customLicenseVerification';
import type {AiUseMode} from '@/types';
import {AI_USE_MODE_EVALUATION_ONLY, LICENSE_DIGEST, LICENSE_HASHES, LICENSE_HASHES_EVALUATION_ONLY, covenantLicenseHash, licenseDocumentPath, riderLicenseHash, standardLicenseHash, aiUseParams, type StockLicenseDocument} from '@/lib/licenseStock';
import {EVALUATION_ONLY_LABEL} from '@/lib/evaluationOnlyLicenceCopy';

export type {AiUseMode};
export {AI_USE_MODE_EVALUATION_ONLY, LICENSE_HASHES, LICENSE_HASHES_1_0, LICENSE_HASHES_EVALUATION_ONLY, licenseDocumentPath, licenseHashesFor, riderLicenseHash, standardLicenseHash} from '@/lib/licenseStock';

export const LICENSE_SELECTION_INVALID = 'LICENSE_SELECTION_INVALID: AI evaluation and benchmarking only is unavailable for this licence choice.';

export function licenseSelectionInvalid(error: unknown): boolean {
  if (error instanceof Error && error.message === 'LICENSE_SELECTION_INVALID') return true;
  const detail = (error as {response?: {data?: {detail?: unknown}}} | null)?.response?.data?.detail;
  return detail === 'LICENSE_SELECTION_INVALID' ||
    (!!detail && typeof detail === 'object' && 'code' in detail && detail.code === 'LICENSE_SELECTION_INVALID');
}

export interface SellerAcceptance {
  signer_name: string;
  signer_title: string;
  authority_confirmed: boolean;
}

export interface LicenseSelection {
  identity_version?: number | null;
  kind: 'standard' | 'custom';
  version: '1' | '1.0' | '1.1';
  ai_training: boolean;
  ai_use_mode?: 'ai_evaluation_only';
  license_document_id: string | null;
  license_sha256: string;
  rider_sha256: string | null;
  covenant_code: 'marketplace-listing';
  covenant_version: '1.0' | '1.1' | '1.2';
  covenant_sha256: string;
  seller_acceptance: SellerAcceptance;
}

export interface CustomLicenseSubmission {
  id: string;
  title: string;
  text: string;
  content_type: 'text/plain';
  size_bytes: number;
  source_sha256: string;
  license_sha256: string;
  status: 'active';
}

export const CURRENT_STANDARD_VERSION = '1.1';
export const CURRENT_COVENANT_VERSION = '1.1';
export const COVENANT_CONFIRMATION = 'I have read the selected licence and Marketplace Listing Covenant. I confirm the covenant facts and that I am authorised to accept them for the seller.';

export function aiUseModeFromSelection(value: {ai_training: boolean; ai_use_mode?: string}): AiUseMode {
  if (value.ai_use_mode === AI_USE_MODE_EVALUATION_ONLY) return AI_USE_MODE_EVALUATION_ONLY;
  return value.ai_training ? 'ai_training_allowed' : 'no_ai_training';
}

export function aiUseModeDisplaySummary(value: {ai_training: boolean; ai_use_mode?: string}): string {
  const mode = aiUseModeFromSelection(value);
  if (mode === AI_USE_MODE_EVALUATION_ONLY) return EVALUATION_ONLY_LABEL;
  return mode === 'ai_training_allowed' ? 'AI/ML training allowed' : 'AI/ML training not allowed';
}

export function createStandardSelection(aiTraining = true, aiUseMode?: 'ai_evaluation_only'): LicenseSelection {
  return {
    kind: 'standard', version: CURRENT_STANDARD_VERSION, ai_training: aiTraining,
    ...(aiUseMode === undefined ? {} : {ai_use_mode: aiUseMode}),
    license_document_id: null, license_sha256: standardLicenseHash(CURRENT_STANDARD_VERSION, aiTraining, aiUseMode),
    rider_sha256: null, covenant_code: 'marketplace-listing', covenant_version: CURRENT_COVENANT_VERSION,
    covenant_sha256: LICENSE_HASHES.covenant,
    seller_acceptance: {signer_name: '', signer_title: '', authority_confirmed: false},
  };
}

export async function submitCustomLicenseText(
  title: string,
  text: string,
  aiTraining: boolean,
  aiUseMode?: 'ai_evaluation_only',
): Promise<CustomLicenseSubmission> {
  if (typeof aiTraining !== 'boolean' || (aiUseMode !== undefined &&
      (aiUseMode !== AI_USE_MODE_EVALUATION_ONLY || aiTraining !== false))) throw new Error('LICENSE_SELECTION_INVALID');
  if (Array.from(canonicalizeCustomText(text)).length > MAX_CUSTOM_LICENSE_CODEPOINTS || !text.trim()) throw new Error('LICENSE_SIZE_INVALID');
  const payload = {title, ...aiUseParams(aiTraining, aiUseMode), text};
  const response = await api.post('/licenses/custom', payload, {headers: {'Content-Type': 'application/json'}});
  if (response.status !== 201) throw new Error('Custom licence response could not be verified');
  const raw: unknown = response.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Custom licence response could not be verified');
  const result = raw as Record<string, unknown>;
  const keys = 'content_type,id,license_sha256,size_bytes,source_sha256,status,text,title';
  if (Object.keys(result).sort().join(',') !== keys ||
      typeof result.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.id) ||
      typeof result.title !== 'string' || result.title !== title.trim() ||
      typeof result.text !== 'string' || result.text !== canonicalizeCustomText(text) || result.content_type !== 'text/plain' ||
      !Number.isSafeInteger(result.size_bytes) || (result.size_bytes as number) < 1 ||
      result.size_bytes !== new TextEncoder().encode(result.text).length ||
      result.status !== 'active' ||
      typeof result.source_sha256 !== 'string' || typeof result.license_sha256 !== 'string' ||
      await verifyCustomText(
        new TextEncoder().encode(result.text),
        result.source_sha256,
        result.license_sha256,
        aiTraining,
        aiUseMode,
      ) === null) {
    throw new Error('Custom licence response could not be verified');
  }
  return result as unknown as CustomLicenseSubmission;
}

export function isCurrentLicenseSelection(value: LicenseSelection): boolean {
  return value.covenant_code === 'marketplace-listing' && value.covenant_version === CURRENT_COVENANT_VERSION &&
    (value.kind !== 'standard' || value.version === CURRENT_STANDARD_VERSION);
}

export function hasEvaluationOnlySelection(value: LicenseSelection | null | undefined): boolean {
  return value != null && (Object.hasOwn(value, 'ai_use_mode') ||
    value.license_sha256 === LICENSE_HASHES_EVALUATION_ONLY.standard_1_1 ||
    value.rider_sha256 === LICENSE_HASHES_EVALUATION_ONLY.rider_1_0);
}

export function evaluationOnlyStockDocuments(value: LicenseSelection): StockLicenseDocument[] | null {
  if (value.ai_use_mode !== AI_USE_MODE_EVALUATION_ONLY || value.ai_training !== false ||
      value.covenant_code !== 'marketplace-listing' || !isDigest(value.license_sha256) ||
      !isDigest(value.covenant_sha256) || covenantLicenseHash(value.covenant_version) !== value.covenant_sha256) return null;
  const mode = value.ai_use_mode;
  const params = aiUseParams(false, mode);
  const covenant: StockLicenseDocument = {
    kind: 'covenant', code: 'marketplace-listing', version: value.covenant_version, params: {},
    path: licenseDocumentPath('covenant', undefined, value.covenant_version), sha256: value.covenant_sha256,
  };
  if (value.kind === 'standard' && value.version === '1.1' && value.license_document_id === null &&
      value.rider_sha256 === null && value.license_sha256 === standardLicenseHash(value.version, false, mode)) {
    return [{
      kind: 'license', code: 'standard', version: value.version, params,
      path: licenseDocumentPath('standard', false, value.version, mode), sha256: value.license_sha256,
    }, covenant];
  }
  if (value.kind === 'custom' && value.version === '1' && typeof value.license_document_id === 'string' &&
      value.license_document_id && value.rider_sha256 === riderLicenseHash(false, mode)) {
    return [{
      kind: 'rider', code: 'ai-training', version: '1.0', params,
      path: licenseDocumentPath('rider', false, '1.0', mode), sha256: value.rider_sha256,
    }, covenant];
  }
  return null;
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && LICENSE_DIGEST.test(value);
}

export function isCompleteLicenseSelection(value: LicenseSelection): boolean {
  const acceptance = value.seller_acceptance;
  if (acceptance?.authority_confirmed !== true || typeof acceptance.signer_name !== 'string' ||
      !acceptance.signer_name.trim() || typeof acceptance.signer_title !== 'string' || !acceptance.signer_title.trim() ||
      typeof value.ai_training !== 'boolean' || !isDigest(value.license_sha256) || !isDigest(value.covenant_sha256)) return false;
  if (hasEvaluationOnlySelection(value)) return evaluationOnlyStockDocuments(value) !== null;
  if (value.kind === 'standard') return (value.version === '1.0' || value.version === '1.1') &&
    value.license_document_id === null && value.rider_sha256 === null;
  return value.kind === 'custom' && (value.version === '1' || value.version === '1.0') &&
    Boolean(value.license_document_id) && isDigest(value.rider_sha256);
}

// New acceptances require current terms; historical read validation stays version-aware.
export function isSignableLicenseSelection(value: LicenseSelection): boolean {
  return isCurrentLicenseSelection(value) && isCompleteLicenseSelection(value);
}
