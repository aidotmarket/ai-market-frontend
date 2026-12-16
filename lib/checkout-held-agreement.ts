import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { checkoutErrorCode } from './checkout-domain';

export interface HeldAgreementAcceptance {
  held_agreement_version: string;
  held_agreement_sha256: string;
  held_agreement_accepted: true;
}

export interface HeldAgreement {
  version: string;
  sha256: string;
  text: string;
  checkbox: string;
}

export const isCheckoutHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}(?![\s\S])/.test(value);

const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const checkoutTextHash = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));

export function readHeldAgreement(value: unknown): HeldAgreement | null {
  if (!value || typeof value !== 'object') return null;
  const { version, sha256, text, checkbox } = value as Partial<HeldAgreement>;
  if (!nonblank(version) || !isCheckoutHash(sha256) || !nonblank(text) || !nonblank(checkbox)
    || /[\uD800-\uDFFF]/u.test(text) || /[\uD800-\uDFFF]/u.test(checkbox)
    || checkoutTextHash(text) !== sha256) return null;
  return { version, sha256, text, checkbox };
}

export function heldAgreementRefusal(error: unknown): { agreement: HeldAgreement | null } | null {
  const code = checkoutErrorCode(error);
  if (code !== 'HELD_AGREEMENT_REQUIRED' && code !== 'HELD_AGREEMENT_STALE') return null;
  const response = (error as { response?: { status?: number; data?: { detail?: { agreement?: unknown } } } }).response;
  const expectedStatus = code === 'HELD_AGREEMENT_REQUIRED' ? 422 : 409;
  return { agreement: response?.status === expectedStatus ? readHeldAgreement(response.data?.detail?.agreement) : null };
}

export function readHeldAcceptance(value: Partial<HeldAgreementAcceptance>): HeldAgreementAcceptance | null {
  const { held_agreement_version, held_agreement_sha256, held_agreement_accepted } = value;
  if (!nonblank(held_agreement_version) || !isCheckoutHash(held_agreement_sha256) || held_agreement_accepted !== true) return null;
  return { held_agreement_version, held_agreement_sha256, held_agreement_accepted };
}
