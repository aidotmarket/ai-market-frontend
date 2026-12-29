// Server-safe Enterprise Wire / Escrow.com display predicate and shared constants
// (S2199 I3 AC7 prerequisite). Pure: no React, browser, store, storage or client
// imports and no network, so a server component can call it. Dormant: nothing
// mounts a control or calls this module yet.
import { generatedSampleState } from './generatedSample';
import { getListingAvailability } from './listingAvailability';
import { isListingLicenseDetails } from './listingLicense';

export const ENTERPRISE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ENTERPRISE_IDEMPOTENCY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ENTERPRISE_REVIEW_REVISION = /^v1\.[0-9a-f]{64}$/;
export const ENTERPRISE_RAILS = ['corporate_wire', 'escrow_com'] as const;
export type EnterpriseSettlementRail = typeof ENTERPRISE_RAILS[number];

// Backend admission: $10,000 inclusive up to NUMERIC(12,2).
const ENTERPRISE_MIN_CENTS = 1_000_000;
const ENTERPRISE_MAX_CENTS = 999_999_999_999;
// The backend admits only these fulfilment types.
const ENTERPRISE_FULFILLMENT = ['ai_queryable', 'file_download'];

/** Build-time switch, inlined by Next.js. Only the literal `true` enables. */
export function enterpriseSettlementRequestsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED === 'true';
}

export function isEnterpriseSettlementCents(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= ENTERPRISE_MIN_CENTS
    && (value as number) <= ENTERPRISE_MAX_CENTS;
}

/**
 * Whole USD cents for a decimal dollar price, or null. The cent round-trip is
 * exact for every whole-cent price in range (a fixed tolerance is not: binary
 * multiplication error grows with the amount, e.g. 134217728.02), and refuses a
 * sub-cent amount, a nonfinite value and anything outside the bounds.
 */
export function enterpriseSettlementPriceCents(price: unknown): number | null {
  if (typeof price !== 'number' || !Number.isFinite(price)) return null;
  const cents = Math.round(price * 100);
  return cents / 100 === price && isEnterpriseSettlementCents(cents) ? cents : null;
}

/** Explicit page facts the public listing projection does not carry. */
export interface EnterpriseSettlementDisplayContext {
  /** The purchase panel's disabled reason (publication hold or unverified licence). */
  disabledReason?: string;
  /** The page request was classified as synthetic traffic. */
  syntheticTraffic?: boolean;
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Advisory display predicate only, default off. The USDC placement safeguards
 * plus explicit price, one-time, approval, covered-projection, licence, free and
 * synthetic checks against the public listing shape. Missing or malformed
 * evidence hides the control. It never authorizes a submission: buyer ownership
 * and orders are separate on-demand reads, and the server review and write
 * decide every request.
 */
export function enterpriseSettlementDisplayable(
  listing: unknown, context: EnterpriseSettlementDisplayContext = {},
): boolean {
  if (!enterpriseSettlementRequestsEnabled()) return false;
  if (!plainRecord(context) || (context.syntheticTraffic ?? false) !== false
      || (context.disabledReason ?? '') !== '') return false;
  if (!plainRecord(listing)) return false;
  if (typeof listing.id !== 'string' || !ENTERPRISE_UUID.test(listing.id)) return false;
  if (generatedSampleState(listing) !== 'ordinary') return false;
  // Holds and availability: the same structural safeguards as the USDC placement.
  if (listing.purchase_hold_reason !== null || listing.purchasable !== true) return false;
  if (getListingAvailability(listing as unknown as Parameters<typeof getListingAvailability>[0]).kind !== 'purchasable') return false;
  // Covered rows lack the purchase-panel projection; buyer approval is never self-serve.
  if (listing.public_fields !== undefined || listing.buyer_approval_required !== false
      || listing.approval_required !== undefined) return false;
  // Test classification is not projected publicly; refuse any marker present.
  if ([listing.is_test, listing.seller_is_test].some(marker => marker !== undefined && marker !== false)) return false;
  // Licence status is omitted while listing licences are off and otherwise must be bound.
  if (listing.license_status !== undefined && listing.license_status !== 'bound') return false;
  // An object licence must verify, as on the listing page.
  if (listing.license != null && typeof listing.license !== 'string' && !isListingLicenseDetails(listing.license)) return false;
  if (listing.is_accessible_for_free !== false || listing.free !== false) return false;
  if (typeof listing.fulfillment_type !== 'string' || !ENTERPRISE_FULFILLMENT.includes(listing.fulfillment_type)) return false;
  const pricing = listing.pricing;
  if (!plainRecord(pricing) || pricing.pricing_type !== 'one_time'
      || (pricing.currency !== undefined && pricing.currency !== 'USD')) return false;
  return enterpriseSettlementPriceCents(pricing.price) !== null;
}
