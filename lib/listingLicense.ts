import type {ListingLicenseDetails} from '@/types';
import {
  AI_USE_MODE_EVALUATION_ONLY, LICENSE_DIGEST, LICENSE_HASHES_EVALUATION_ONLY, covenantLicenseHash, licenseDocumentPath,
  riderLicenseHash, standardLicenseHash,
} from '@/lib/licenseStock';

export function hasEvaluationOnlyBinding(value: ListingLicenseDetails | undefined): boolean {
  if (!value) return false;
  return (!!value.params && typeof value.params === 'object' && Object.hasOwn(value.params, 'ai_use_mode')) ||
    value.variant === 'ai-evaluation-only' || value.sha256 === LICENSE_HASHES_EVALUATION_ONLY.standard_1_1 ||
    value.rider_sha256 === LICENSE_HASHES_EVALUATION_ONLY.rider_1_0 ||
    /\/ai-evaluation-only(?:\?|$)/.test(value.full_text_url) ||
    /\/ai-evaluation-only(?:\?|$)/.test(value.download_url);
}

export function isListingLicenseDetails(value: unknown): value is ListingLicenseDetails {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as ListingLicenseDetails;
  const {code, version, params} = candidate;
  if (!params || typeof params !== 'object' || Array.isArray(params) || typeof params.ai_training !== 'boolean' ||
      typeof candidate.full_text_url !== 'string' || typeof candidate.download_url !== 'string' ||
      !isDigest(candidate.sha256) || !isDigest(candidate.covenant_sha256) ||
      !Array.isArray(candidate.summary) || !candidate.summary.every(line => typeof line === 'string')) return false;
  if (hasEvaluationOnlyBinding(candidate)) return validEvaluationOnlyBinding(candidate);
  const keys = Object.keys(params);
  if (code === 'standard') return (version === '1.0' || version === '1.1') &&
    keys.length === 1 && candidate.rider_sha256 == null;
  return code === 'custom' && (version === '1' || version === '1.0') &&
    keys.every(key => key === 'ai_training' || key === 'source_sha256') &&
    (!Object.hasOwn(params, 'source_sha256') || isDigest(params.source_sha256));
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && LICENSE_DIGEST.test(value);
}

function matchesPath(url: string, path: string): boolean {
  return url === path || url === `https://ai.market${path}`;
}

export function validEvaluationOnlyBinding(license: ListingLicenseDetails, listingId?: string): boolean {
  const {code, version, params, variant, covenant_code, covenant_version, covenant_sha256} = license;
  if (params.ai_use_mode !== AI_USE_MODE_EVALUATION_ONLY || params.ai_training !== false ||
      covenant_code !== 'marketplace-listing' || typeof covenant_version !== 'string' ||
      !isDigest(covenant_sha256) || covenantLicenseHash(covenant_version) !== covenant_sha256) return false;
  const mode = params.ai_use_mode;
  let path: string;
  if (code === 'standard') {
    if (version !== '1.1' || Object.keys(params).length !== 2 || (variant !== undefined && variant !== 'ai-evaluation-only') ||
        license.rider_sha256 !== null || license.sha256 !== standardLicenseHash(version, false, mode)) return false;
    path = licenseDocumentPath('standard', false, version, mode);
  } else if (code === 'custom') {
    const id = license.full_text_url.match(/^(?:https:\/\/ai\.market)?\/api\/v1\/listings\/([a-f0-9-]+)\/license-document$/)?.[1];
    if (version !== '1' || Object.keys(params).length !== 3 || !isDigest(params.source_sha256) ||
        (variant !== undefined && variant !== null) || license.rider_sha256 !== riderLicenseHash(false, mode) ||
        !id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || (listingId !== undefined && id !== listingId)) return false;
    path = `/api/v1/listings/${id}/license-document`;
  } else {
    return false;
  }
  return matchesPath(license.full_text_url, path) && matchesPath(license.download_url, `${path}?download=1`);
}
