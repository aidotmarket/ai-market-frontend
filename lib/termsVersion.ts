const TERMS_VERSIONS = ['1.0', '1.1', '1.2', '1.3'] as const;

export type TermsVersion = (typeof TERMS_VERSIONS)[number];

export function isTermsVersion(version: unknown): version is TermsVersion {
  return TERMS_VERSIONS.some(supported => supported === version);
}

export function usesCardProceedsTerms(version: unknown) {
  return version === '1.2' || version === '1.3';
}
