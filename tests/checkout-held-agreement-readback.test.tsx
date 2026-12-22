// @vitest-environment jsdom

import { createHash, webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CheckoutHandoff } from '@/api/checkout';
import CheckoutHandoffReview from '@/app/checkout/h/[token]/CheckoutHandoffReview';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import { ToastProvider } from '@/components/Toast';
import { TermsVersionProvider } from '@/components/legal/VersionedTermsCopy';
import { hashLicenseComponentBytes } from '@/lib/customLicenseVerification';
import { useAuthStore } from '@/store/auth';
import type { ListingLicenseDetails, ListingVersion } from '@/types';

const { handoffToken } = vi.hoisted(() => ({ handoffToken: 'a'.repeat(42) + 'A' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ token: handoffToken }) }));
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));
vi.mock('axios', async importOriginal => {
  const axios = await importOriginal<typeof import('axios')>();
  // Keep the real API clients, serialization and response checks. Route Axios
  // through the same mocked fetch as the licence document requests in jsdom.
  const create = axios.default.create.bind(axios.default);
  const client = Object.assign(axios.default.create(), {
    create: (config?: Parameters<typeof create>[0]) => create({ ...config, adapter: 'fetch' }),
  });
  client.defaults.adapter = 'fetch';
  return { ...axios, default: client };
});

// Canonical held buyer instrument from the J2-01 OPEN readback.
const agreement = {
  version: '1.0',
  text: `# Held seller buyer agreement — version 1.0

I have reviewed the listing description and the sample presented for this purchase.
I agree to raise any problems through ai.market within 30 days of delivery.
After that period, I acknowledge the purchase as delivered and as advertised.

This agreement supplements the listing license and ai.market terms. It does not
replace them. Confirming receipt and conformity is optional and is recorded
separately from delivery confirmation.
`,
  sha256: '8716a2e8a9425bda91108ae4eb53377b9f722538d0b13dbe228e2d5198467107',
  checkbox: 'I have reviewed the description and sample and accept the held seller buyer agreement.',
};

const listingId = '00000000-0000-4000-8000-000000000001';
const ordinaryListingId = '00000000-0000-4000-8000-000000000002';
const activeVersion = {
  version_id: '00000000-0000-4000-8000-000000000003',
  version_label: 'j201-v1',
  published_at: '2026-12-16T00:00:00Z',
  object_count: 1,
  total_size_bytes: 42,
  status: 'active',
} satisfies ListingVersion;
const listing = {
  id: listingId,
  title: 'J2-01 fixture',
  slug: 'j201-fixture',
  status: 'published',
  fulfillment_type: 'reference',
  purchasable: true,
  purchase_hold_reason: null,
  pricing: { price: 25, pricing_type: 'one_time', subscription_price_monthly: null },
};

const licencePath = '/licenses/standard/1.0/no-ai-training';
const covenantPath = '/licenses/marketplace-listing/1.0';
// Supporting licence documents are synthetic and still go through verification.
const documents = new Map([
  [licencePath, 'Synthetic standard licence for component verification.\n'],
  [covenantPath, 'Synthetic listing covenant for component verification.\n'],
]);
const checkoutPath = '/api/v1/checkout/create';
const handoffPath = `/api/v1/checkout-handoffs/${handoffToken}`;
let license: ListingLicenseDetails;
let handoff: CheckoutHandoff;
const fetchMock = vi.fn<typeof fetch>();
const writes: { path: string; body: Record<string, unknown> }[] = [];
const unexpectedRequests: string[] = [];

beforeEach(async () => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_TERMS_GATE_ENFORCE', 'true');
  vi.stubGlobal('crypto', webcrypto);
  sessionStorage.clear();
  useAuthStore.setState({
    hydrated: true, isLoading: false, isAuthenticated: true, token: 'fixture-session',
    user: {
      id: '00000000-0000-4000-8000-000000000004', email: 'buyer@example.invalid',
      first_name: 'Ada', last_name: 'Buyer', company_name: null, role: 'buyer', status: 'active',
      created_at: activeVersion.published_at, email_verified_at: activeVersion.published_at,
      totp_enabled: false, auth_methods: ['password'], primary_auth: 'password',
    },
  });
  const params = { ai_training: false };
  license = {
    code: 'standard', version: '1.0', params, summary: [],
    full_text_url: licencePath, download_url: `${licencePath}?download=1`,
    covenant_code: 'marketplace-listing', covenant_version: '1.0', rider_sha256: null,
    sha256: await hashLicenseComponentBytes(new TextEncoder().encode(documents.get(licencePath)), {
      kind: 'license', code: 'standard', version: '1.0', params,
    }),
    covenant_sha256: await hashLicenseComponentBytes(new TextEncoder().encode(documents.get(covenantPath)), {
      kind: 'covenant', code: 'marketplace-listing', version: '1.0', params: {},
    }),
  };
  handoff = {
    handoff_id: '00000000-0000-4000-8000-000000000005',
    listing_id: listingId,
    version_id: activeVersion.version_id,
    status: 'open',
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString().replace('Z', '+00:00'),
    price_cents: 2500,
    currency: 'USD',
    license_sha256: license.sha256,
    covenant_sha256: license.covenant_sha256,
    rider_sha256: null,
    held_agreement: agreement,
  };
  writes.length = 0;
  unexpectedRequests.length = 0;
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    const request = new Request(typeof input === 'string' ? new URL(input, 'http://fixture.invalid') : input, init);
    const path = new URL(request.url).pathname;
    if (request.method === 'GET') {
      if (path === handoffPath && request.headers.get('Authorization') === 'Bearer fixture-session') {
        return Response.json(handoff, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (path === `/api/v1/listings/${listingId}`) return Response.json({ ...listing, license });
      if ([listingId, ordinaryListingId].some(id => path === `/api/v1/listings/${id}/ownership`)) {
        return Response.json({ is_owner: false });
      }
      if (path === '/api/v1/orders/mine') return Response.json([]);
      if (path === '/api/v1/legal/terms/acceptance-status') return Response.json({ accepted: true });
      const document = documents.get(path);
      if (document) return new Response(document, { headers: { 'Content-Type': 'text/plain' } });
    }
    if (request.method === 'POST' && path === checkoutPath) {
      const body = await request.json() as Record<string, unknown>;
      writes.push({ path, body });
      if (body.listing_id === listingId && !body.handoff_token && body.held_agreement_accepted !== true) {
        return Response.json({ detail: { code: 'HELD_AGREEMENT_REQUIRED', agreement } }, { status: 422 });
      }
      // End at the mocked request so there is no payment redirect.
      return Response.json({ detail: 'Fixture ends before payment' }, { status: 422 });
    }
    if (request.method !== 'GET') writes.push({ path, body: {} });
    unexpectedRequests.push(`${request.method} ${path}`);
    throw new Error(`Unexpected fixture request: ${request.method} ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(unexpectedRequests).toEqual([]);
});

function renderCheckout(component: React.ReactNode) {
  return render(<ToastProvider><TermsVersionProvider initialVersion="1.2">
    {component}
  </TermsVersionProvider></ToastProvider>);
}

function renderListingCheckout(id: string) {
  return renderCheckout(<ListingPurchasePanel listingId={id} slug={listing.slug}
    price={listing.pricing.price} pricingType={listing.pricing.pricing_type}
    versions={[activeVersion]} accessWindowDays={null} licenseDetails={license}
    fulfillmentType={listing.fulfillment_type} />);
}

async function confirmLicenceAuthority() {
  const authority = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' });
  await waitFor(() => expect(authority.disabled).toBe(false));
  for (const [label, value] of [
    ['Typed full name', 'Ada Buyer'], ['Signer title', 'Director'],
    ['Business legal name', 'Buyer Ltd'], ['Country', 'GB'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(authority);
}

const payButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' });

async function reviewAndConfirmHeldAgreement() {
  const consent = await screen.findByRole<HTMLInputElement>('checkbox', { name: agreement.checkbox });
  const text = screen.getByText(agreement.text, { normalizer: value => value });
  expect(text.textContent).toContain('# Held seller buyer agreement — version 1.0');
  expect(createHash('sha256').update(text.textContent ?? '').digest('hex')).toBe(agreement.sha256);
  expect(consent).not.toBe(screen.getByRole('checkbox', { name: 'Confirm licence authority' }));
  expect(consent.checked).toBe(false);
  expect(payButton().disabled).toBe(true);
  fireEvent.click(consent);
  expect(payButton().disabled).toBe(false);
}

const heldAcceptance = {
  listing_id: listingId,
  version_id: activeVersion.version_id,
  held_agreement_version: agreement.version,
  held_agreement_sha256: agreement.sha256,
  held_agreement_accepted: true,
};

it('reads the signed-in buyer’s OPEN handoff and binds consent to the displayed agreement', async () => {
  renderCheckout(<CheckoutHandoffReview />);
  await screen.findByRole('heading', { name: 'Review checkout for J2-01 fixture' });
  expect(screen.getByText('USD 25.00')).toBeTruthy();
  await confirmLicenceAuthority();
  expect(writes).toEqual([]);
  expect(fetchMock.mock.calls.filter(([input]) => input instanceof Request
    && new URL(input.url).pathname === handoffPath)).toHaveLength(1);

  await reviewAndConfirmHeldAgreement();
  expect(writes).toEqual([]);
  await act(async () => { fireEvent.click(payButton()); });
  expect(writes).toEqual([{ path: checkoutPath, body: expect.objectContaining({
    ...heldAcceptance, handoff_token: handoffToken,
  }) }]);
});

it('reviews the same held agreement after a buyer-initiated listing checkout refusal', async () => {
  renderListingCheckout(listingId);
  await confirmLicenceAuthority();
  expect(writes).toEqual([]);
  await act(async () => { fireEvent.click(payButton()); });
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ listing_id: listingId, version_id: activeVersion.version_id });
  expect(writes[0].body).not.toHaveProperty('held_agreement_accepted');

  await reviewAndConfirmHeldAgreement();
  expect(writes).toHaveLength(1);
  await act(async () => { fireEvent.click(payButton()); });
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({ path: checkoutPath, body: expect.objectContaining(heldAcceptance) });
});

it('leaves the ordinary listing checkout free of held agreement controls', async () => {
  renderListingCheckout(ordinaryListingId);
  await confirmLicenceAuthority();
  expect(screen.queryByRole('checkbox', { name: agreement.checkbox })).toBeNull();
  expect(screen.queryByText(agreement.text, { normalizer: value => value })).toBeNull();
  expect(payButton().disabled).toBe(false);
  expect(writes).toEqual([]);
});
