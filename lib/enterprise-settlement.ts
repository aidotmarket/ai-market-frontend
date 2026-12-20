// Server-safe Enterprise Wire / Escrow.com display gate and shared constants
// (S2195 I3 AC7). Pure: no React, browser, store or client-module imports, so
// the async listing page can call it without entering the client graph.
import { generatedSampleState } from './generatedSample';
import { getListingAvailability } from './listingAvailability';

export const ENTERPRISE_LISTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ENTERPRISE_IDEMPOTENCY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ENTERPRISE_REVIEW_REVISION = /^v1\.[0-9a-f]{64}$/;
export const ENTERPRISE_STORAGE_PREFIX = 'aim.enterprise-settlement.v1:';
const ENTERPRISE_MIN_CENTS = 1_000_000;
const ENTERPRISE_MAX_CENTS = 999_999_999_999;
// The deployed admission accepts only these fulfilment types.
const ENTERPRISE_FULFILLMENT = ['ai_queryable', 'file_download'];

/** Build-time switch; Next.js inlines the literal. Off renders nothing and sends nothing. */
export function enterpriseSettlementRequestsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED === 'true';
}

export function isEnterpriseSettlementCents(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= ENTERPRISE_MIN_CENTS && (value as number) <= ENTERPRISE_MAX_CENTS;
}

export interface EnterpriseSettlementCandidate {
  id: string;
  pricing?: { price: number; pricing_type: string; currency?: string } | null;
  purchasable?: boolean;
  purchase_hold_reason?: string | null;
  license_status?: 'bound' | 'pending_seller_terms' | null;
  approved_presentation?: unknown;
  public_reference?: unknown;
  fulfillment_type?: string;
  is_accessible_for_free?: boolean;
  buyer_approval_required?: boolean;
  free?: boolean;
}

/**
 * Advisory display gate only: the USDC placement safeguards plus explicit
 * price, one-time, approval, covered-projection, licence and synthetic checks
 * against the production public listing shape. Missing or malformed evidence
 * hides the control. The server review and write decide every submission.
 */
export function enterpriseSettlementCandidate(
  listing: EnterpriseSettlementCandidate,
  context: { disabledReason?: string; syntheticTraffic?: boolean },
): boolean {
  if (!enterpriseSettlementRequestsEnabled() || context.syntheticTraffic || context.disabledReason) return false;
  if (!listing || typeof listing !== 'object') return false;
  const record = listing as unknown as Record<string, unknown>;
  if (typeof listing.id !== 'string' || !ENTERPRISE_LISTING_ID.test(listing.id.toLowerCase())) return false;
  if (generatedSampleState(listing) !== 'ordinary') return false;
  if (listing.purchase_hold_reason !== null || listing.purchasable !== true) return false;
  if (getListingAvailability(listing as Parameters<typeof getListingAvailability>[0]).kind !== 'purchasable') return false;
  // Authority-covered rows lack the purchase-panel projection; buyer approval is never self-serve.
  if (record.public_fields !== undefined || listing.buyer_approval_required !== false || record.approval_required !== undefined) return false;
  // Test classification is not projected publicly; refuse any marker that is present.
  if ([record.is_test, record.seller_is_test].some(marker => marker !== undefined && marker !== false)) return false;
  // Licence status is omitted while listing licences are off and otherwise must be bound.
  if (listing.license_status !== undefined && listing.license_status !== 'bound') return false;
  if (listing.is_accessible_for_free !== false || listing.free !== false) return false;
  if (typeof listing.fulfillment_type !== 'string' || !ENTERPRISE_FULFILLMENT.includes(listing.fulfillment_type)) return false;
  const pricing = listing.pricing;
  if (!pricing || typeof pricing !== 'object' || pricing.pricing_type !== 'one_time'
      || (pricing.currency !== undefined && pricing.currency !== 'USD') || typeof pricing.price !== 'number') return false;
  return enterpriseSettlementPriceCents(pricing.price) !== null;
}

/**
 * Whole USD cents for a decimal dollar price, or null. The cent round-trip is
 * exact for every whole-cent price in range (a fixed tolerance is not: binary
 * multiplication error grows with the amount, e.g. 134217728.02), and refuses a
 * genuine sub-cent amount, a nonfinite value and anything outside the bounds.
 */
export function enterpriseSettlementPriceCents(price: unknown): number | null {
  if (typeof price !== 'number' || !Number.isFinite(price)) return null;
  const cents = Math.round(price * 100);
  return cents / 100 === price && isEnterpriseSettlementCents(cents) ? cents : null;
}
