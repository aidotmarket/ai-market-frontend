import type {SellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import {hashLicenseComponentBytes} from './customLicenseVerification';

export const AI_USE_MODE_EVALUATION_ONLY = 'ai_evaluation_only' as const;
export const LICENSE_DIGEST = /^[a-f0-9]{64}$/;

export function licenseDocumentPath(
  kind: 'standard' | 'covenant' | 'rider',
  value?: boolean,
  version: string = kind === 'rider' ? '1.0' : '1.1',
  aiUseMode?: 'ai_evaluation_only',
): string {
  if (aiUseMode !== undefined && (aiUseMode !== AI_USE_MODE_EVALUATION_ONLY || value !== false ||
      (kind === 'standard' ? version !== '1.1' : kind !== 'rider' || version !== '1.0'))) {
    throw new Error('LICENSE_SELECTION_INVALID');
  }
  if (kind === 'standard') {
    if (aiUseMode === AI_USE_MODE_EVALUATION_ONLY) return `/licenses/standard/${version}/ai-evaluation-only`;
    return `/licenses/standard/${version}/${value === false ? 'no-ai-training' : 'ai-training'}`;
  }
  if (kind === 'covenant') return `/licenses/marketplace-listing/${version}`;
  if (kind === 'rider') {
    if (aiUseMode === AI_USE_MODE_EVALUATION_ONLY) return '/licenses/ai-training-rider/1.0/evaluation-only';
    return `/licenses/ai-training-rider/1.0/${value === false ? 'not-permitted' : 'permitted'}`;
  }
  throw new Error('Unknown licence document');
}

export const LICENSE_HASHES_1_0 = {
  standard: {
    true: '4b05dbcd0c186746d3deab6c68beaebba88610de8e85122efb4d527edb1263c6',
    false: 'e83e03bb731fee832d108ef77689f7ff49e3409f88124b483b2ef34ca7ba3821',
  },
  rider: {
    true: 'f9785144dc4d48af6446512cbabd03431a35015d71b92260f4dcfab164084140',
    false: '8878e2fb3327378e90a1d9206da9aa2b419255872cdfa6a883c0d2688f768416',
  },
  covenant: 'a91234b67bf7467a0c80f6e1caa47b563032e94751146901b796eaaf220431af',
} as const;

// Hashes of the exact 1.1 documents, domain-separated by instrument version.
export const LICENSE_HASHES = {
  standard: {
    true: '881266a455d100e6b263ec121523001e5e53f6e3bf3bd97047e29ae39f8959fb',
    false: '0bec503dac137e80fa405f47e9ecded8a424ca73f794f8eef54d01ff10d25317',
  },
  rider: LICENSE_HASHES_1_0.rider,
  covenant: '58eff1def7acb59db75920fe0da89a3f4f87bb12bd6765ec8eae231bbea118b5',
} as const;

// Approved instruments from BQ-LICENSE-AI-EVALUATION-ONLY-MODE §4.1.
export const LICENSE_HASHES_EVALUATION_ONLY = {
  standard_1_1: 'c1a42cf26d6f46790b0c15328b359f9261604e759a9b79444a09ed17b907d579',
  rider_1_0: 'b05303d3eb8f50ade557e4c96aa1c37773d2515c9b3701f840a07c1e99cb6aaf',
} as const;

export function licenseHashesFor(version: string) {
  if (version === '1.0') return LICENSE_HASHES_1_0;
  if (version === '1.1') return LICENSE_HASHES;
  throw new Error('Unsupported licence version');
}

export function standardLicenseHash(version: string, aiTraining: boolean, aiUseMode?: 'ai_evaluation_only'): string {
  if (aiUseMode !== undefined) {
    if (aiUseMode !== AI_USE_MODE_EVALUATION_ONLY || version !== '1.1' || aiTraining !== false) throw new Error('Evaluation-only mode requires standard licence v1.1');
    return LICENSE_HASHES_EVALUATION_ONLY.standard_1_1;
  }
  return licenseHashesFor(version).standard[String(aiTraining) as 'true' | 'false'];
}

export function riderLicenseHash(aiTraining: boolean, aiUseMode?: 'ai_evaluation_only'): string {
  if (aiUseMode !== undefined) {
    if (aiUseMode !== AI_USE_MODE_EVALUATION_ONLY || aiTraining !== false) throw new Error('Evaluation-only mode requires ai_training=false');
    return LICENSE_HASHES_EVALUATION_ONLY.rider_1_0;
  }
  return LICENSE_HASHES.rider[String(aiTraining) as 'true' | 'false'];
}

export function covenantLicenseHash(version: string): string | undefined {
  switch (version) {
    case '1.0': return LICENSE_HASHES_1_0.covenant;
    case '1.1': return LICENSE_HASHES.covenant;
    case '1.2': return 'd34ea2144bb25e62ae04217fb7d4bdec72ec7b49d00521b7c0a7855c962de133';
  }
}

export function aiUseParams(aiTraining: boolean, mode?: typeof AI_USE_MODE_EVALUATION_ONLY): Record<string, string | boolean> {
  return mode === undefined ? {ai_training: aiTraining} : {ai_training: aiTraining, ai_use_mode: mode};
}

export interface StockLicenseDocument {
  kind: 'license' | 'rider' | 'covenant';
  code: 'standard' | 'ai-training' | 'marketplace-listing';
  version: string;
  params: Record<string, string | boolean>;
  path: string;
  sha256: string;
}

export async function fetchVerifiedStockLicense(document: StockLicenseDocument, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${document.path}?download=1`, {cache: 'no-store', signal});
  if (response.status !== 200 || response.headers.get('x-license-sha256') !== document.sha256 ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/plain') {
    throw new Error('FULL_INSTRUMENT_UNAVAILABLE');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (await hashLicenseComponentBytes(bytes, document) !== document.sha256) throw new Error('FULL_INSTRUMENT_UNAVAILABLE');
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}


export function evaluationOnlyLicenceEnabled(capabilities: SellerWorkspaceCapabilities | null | undefined): boolean {
  return capabilities?.listing_licenses === true && capabilities.license_ai_evaluation_only === true;
}
