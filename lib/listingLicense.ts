import type { ListingLicenseDetails } from '@/types';
import { licenseDocumentPath, licenseHashesFor } from '@/api/listingLicenses';

export function isListingLicenseDetails(value: unknown): value is ListingLicenseDetails {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ListingLicenseDetails>;
  return (candidate.code === 'standard' || candidate.code === 'custom') &&
    typeof candidate.version === 'string' && typeof candidate.full_text_url === 'string' &&
    typeof candidate.download_url === 'string' && /^[a-f0-9]{64}$/.test(candidate.sha256 ?? '') &&
    /^[a-f0-9]{64}$/.test(candidate.covenant_sha256 ?? '') &&
    typeof candidate.params?.ai_training === 'boolean' && Array.isArray(candidate.summary);
}

export function readEstateLicenseDetails(value: unknown): ListingLicenseDetails | undefined {
  if (!value || typeof value !== 'object') return;
  const {kind, version, ai_training, public_url} = value as Record<string, unknown>;
  if (kind !== 'standard' || version !== '1.1' || typeof ai_training !== 'boolean') return;

  const path = licenseDocumentPath('standard', ai_training, version);
  const url = `https://ai.market${path}`;
  // The public URL is only emitted when the backend verifies the bound standard licence hash.
  if (public_url !== url) return;
  const hashes = licenseHashesFor(version);
  return {
    code: kind,
    version,
    params: {ai_training},
    summary: [],
    full_text_url: url,
    download_url: `${url}?download=1`,
    sha256: hashes.standard[ai_training ? 'true' : 'false'],
    // Both estate publication routes use the direct seller acceptance covenant.
    covenant_code: 'marketplace-listing',
    covenant_version: '1.1',
    covenant_sha256: hashes.covenant,
    rider_sha256: null,
  };
}
