import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enterpriseSettlementDisplayable, enterpriseSettlementPriceCents, enterpriseSettlementRequestsEnabled,
  isEnterpriseSettlementCents,
} from './enterprise-settlement';

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';

function listing(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    purchasable: true,
    purchase_hold_reason: null,
    buyer_approval_required: false,
    is_accessible_for_free: false,
    free: false,
    fulfillment_type: 'file_download',
    pricing: { price: 10_000, pricing_type: 'one_time' },
    ...overrides,
  };
}

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchSpy.mockReset();
});

describe('enterprise settlement build switch', () => {
  it('is off by default and for anything but the literal true', () => {
    vi.stubEnv(FLAG, undefined);
    expect(enterpriseSettlementRequestsEnabled()).toBe(false);
    expect(enterpriseSettlementDisplayable(listing())).toBe(false);
    for (const value of ['', 'false', 'TRUE', '1', ' true']) {
      vi.stubEnv(FLAG, value);
      expect(enterpriseSettlementRequestsEnabled()).toBe(false);
      expect(enterpriseSettlementDisplayable(listing())).toBe(false);
    }
    vi.stubEnv(FLAG, 'true');
    expect(enterpriseSettlementRequestsEnabled()).toBe(true);
  });

  it('is pure: evaluating the predicate performs no network', () => {
    vi.stubEnv(FLAG, 'true');
    enterpriseSettlementDisplayable(listing());
    vi.stubEnv(FLAG, 'false');
    enterpriseSettlementDisplayable(listing());
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('enterprise settlement price cents', () => {
  it('accepts $10,000 inclusive and precise whole-cent prices up to the catalog maximum', () => {
    expect(enterpriseSettlementPriceCents(10_000)).toBe(1_000_000);
    expect(enterpriseSettlementPriceCents(10_000.1)).toBe(1_000_010);
    expect(enterpriseSettlementPriceCents(134217728.02)).toBe(13_421_772_802);
    expect(enterpriseSettlementPriceCents(9_999_999_999.99)).toBe(999_999_999_999);
  });

  it('refuses below threshold, sub-cent, nonfinite, non-number and out-of-range prices', () => {
    for (const price of [9_999.99, 0, -10_000, 10_000.001, 10_000_000_000, NaN, Infinity, -Infinity, '10000', null, undefined]) {
      expect(enterpriseSettlementPriceCents(price)).toBeNull();
    }
    expect(isEnterpriseSettlementCents(999_999)).toBe(false);
    expect(isEnterpriseSettlementCents(1_000_000.5)).toBe(false);
    expect(isEnterpriseSettlementCents(1_000_000_000_000)).toBe(false);
  });
});

describe('enterprise settlement display predicate', () => {
  beforeEach(() => vi.stubEnv(FLAG, 'true'));

  it('shows for a purchasable one-time paid ordinary listing at or above $10,000', () => {
    expect(enterpriseSettlementDisplayable(listing())).toBe(true);
    expect(enterpriseSettlementDisplayable(listing({ fulfillment_type: 'ai_queryable', license_status: 'bound', license: 'Standard' }))).toBe(true);
    expect(enterpriseSettlementDisplayable(listing({ pricing: { price: 134217728.02, pricing_type: 'one_time', currency: 'USD' } }))).toBe(true);
    expect(enterpriseSettlementDisplayable(listing(), { syntheticTraffic: false })).toBe(true);
  });

  it('respects holds, availability and pending seller terms', () => {
    for (const overrides of [
      { purchase_hold_reason: 'listing_publication_unavailable' },
      { purchase_hold_reason: 'workspace_sales_paused', purchasable: false },
      { purchase_hold_reason: undefined },
      { purchasable: false },
      { purchasable: undefined },
      { approved_presentation: { title: 'x' }, purchasable: false },
      { license_status: 'pending_seller_terms' },
      { license_status: null },
      { public_reference: { label: 'x' } },
      { purchase_hold_reason: 'public_source_reference' },
      { generated_sample: { label: 'SAMPLE', display_only: true } },
    ]) {
      expect(enterpriseSettlementDisplayable(listing(overrides))).toBe(false);
    }
  });

  it('applies threshold, one-time, currency and whole-cent price checks', () => {
    for (const pricing of [
      { price: 9_999.99, pricing_type: 'one_time' },
      { price: 10_000.005, pricing_type: 'one_time' },
      { price: 10_000, pricing_type: 'subscription' },
      { price: 10_000, pricing_type: 'one_time', currency: 'EUR' },
      { price: '10000', pricing_type: 'one_time' },
      null,
    ]) {
      expect(enterpriseSettlementDisplayable(listing({ pricing }))).toBe(false);
    }
  });

  it('excludes approval, covered, licence, synthetic, test and free inventory', () => {
    for (const overrides of [
      { buyer_approval_required: true },
      { buyer_approval_required: undefined },
      { approval_required: false },
      { public_fields: { price: 10_000 } },
      { is_test: true },
      { seller_is_test: true },
      { license: { code: 'custom' } },
      { free: true },
      { free: undefined },
      { is_accessible_for_free: true },
      { is_accessible_for_free: undefined },
      { fulfillment_type: 'reference' },
      { fulfillment_type: undefined },
      { id: 'not-a-uuid' },
      { id: '11111111-1111-4111-8111-11111111111A' },
    ]) {
      expect(enterpriseSettlementDisplayable(listing(overrides))).toBe(false);
    }
    expect(enterpriseSettlementDisplayable(listing(), { syntheticTraffic: true })).toBe(false);
    expect(enterpriseSettlementDisplayable(listing(), { disabledReason: 'The current licence could not be verified.' })).toBe(false);
    expect(enterpriseSettlementDisplayable(null)).toBe(false);
    expect(enterpriseSettlementDisplayable([listing()])).toBe(false);
  });
});
