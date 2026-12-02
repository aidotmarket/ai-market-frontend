import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';
import { acknowledgeGatewayIdentity, createPairingAttempt, createPairingCode, getPairingCapabilities, describeGatewayFile, getGatewayFile, getGatewayListingSource, getGatewayRelease, getSellerGateway, listGatewayFiles, listReceivedMessages, listSellerGateways, patchSellerGateway, revokeSellerGateway, saveGatewayListingSource, saveGatewayPreparation, startDoorCheck, startGatewayOnboarding } from './sellerGateways';
import { sessionCsrf } from '@/lib/session-csrf';
import { isGatewayRelease, type GatewayPreparation, type GatewayRelease } from '@/types/sellerGateway';

const auth = vi.hoisted(() => ({ token: 'seller-session' }));
vi.mock('@/store/auth', () => ({ useAuthStore: { getState: () => auth } }));
vi.mock('./client', () => ({ api: { defaults: { baseURL: 'https://api.example.test/api/v1' }, get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), put: vi.fn() } }));
const response = { data: {}, headers: {} };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.get).mockResolvedValue(response);
  vi.mocked(api.post).mockResolvedValue(response);
  vi.mocked(api.patch).mockResolvedValue(response);
  vi.mocked(api.delete).mockResolvedValue(response);
  vi.mocked(api.put).mockResolvedValue(response);
});
afterEach(() => vi.unstubAllGlobals());

const release = {
  schema_version: 1,
  kit_version: '1.2.3-rc.1+build.03',
  gateway_version: '1.2.3',
  minimum_version: '1.0.0',
  image: `ghcr.io/aidotmarket/aim-gateway@sha256:${'a'.repeat(64)}`,
  manifest_url: 'https://example.test/manifest.json',
  signature_url: 'https://example.test/manifest%2Esig',
  install_guide_url: 'https://example.test:8443/install',
  onboarding_enabled: false,
  synthetic_protocol: 1,
} satisfies GatewayRelease;

const invalidRelease = {
  schema_version: '1',
  kit_version: '',
  gateway_version: '1.02.3',
  minimum_version: '1.0.0-01',
  image: release.image.toUpperCase(),
  manifest_url: 'http://example.test/manifest.json',
  signature_url: 'https:example.test/manifest.sig',
  install_guide_url: 'https://',
  onboarding_enabled: 'false',
  synthetic_protocol: 2,
} satisfies Record<keyof GatewayRelease, unknown>;

describe('seller gateway API', () => {
  it('sends the exact session-bound CSRF header on both onboarding mutations', async () => {
    const signal = new AbortController().signal;
    const input: GatewayPreparation = {
      kit_version: '1.2.3', platform: 'linux_server', door_choice: 'own_https',
      provider_in_front: false, traffic_disclosure_ack: true,
    };
    await startGatewayOnboarding('request', signal);
    await saveGatewayPreparation(input, signal);
    const options = { signal, headers: { 'X-CSRF-Token': sessionCsrf(auth.token) } };
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/gateways/onboarding-start', { request_id: 'request' }, options);
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/gateways/onboarding', input, options);
  });

  it('reads a complete release configuration', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(release));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await expect(getGatewayRelease(signal)).resolves.toEqual(release);
    expect(fetch).toHaveBeenCalledWith('https://api.example.test/api/v1/gateways/release-configuration', { signal, cache: 'no-store' });
  });

  it.each(Object.keys(invalidRelease) as (keyof GatewayRelease)[])('rejects a missing or invalid %s release field', async field => {
    const incomplete: Partial<GatewayRelease> = { ...release };
    delete incomplete[field];
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(incomplete))
      .mockResolvedValueOnce(Response.json({ ...release, [field]: invalidRelease[field] })));
    const signal = new AbortController().signal;
    await expect(getGatewayRelease(signal)).rejects.toThrow('Unsupported gateway release');
    await expect(getGatewayRelease(signal)).rejects.toThrow('Unsupported gateway release');
  });

  it.each([
    'HTTPS://example.invalid/i', 'https:///example.invalid/i',
    'https://user:dummy@example.invalid/i', 'https://@example.invalid/i',
    'https://example.invalid/i?query=value', 'https://example.invalid/i?',
    'https://example.invalid/i#fragment', 'https://example.invalid/i#',
    'https://example.invalid/%ZZ', 'https://example.invalid/%2', 'https://example.invalid/i%',
    'https://localhost/i', 'https://example.localhost/i', 'https://127.0.0.1/i', 'https://0x7f.0x1/i',
    'https://[::1]/i', 'https://release/i', 'https://.../i', 'https://example..invalid/i', 'https://example.invalid./i',
    'https://-example.invalid/i', 'https://example.invalid:0/i', 'https://example.invalid:99999/i',
    'https://example.invalid:/i', 'https://example.invalid/i y', 'https://example.invalid/i\ny',
    'https://example.invalid/i\n', 'https://example.invalid/i\\y', 'https://example.invalid/i\u0085y',
  ])('rejects %s in every release URL field', url => {
    for (const field of ['manifest_url', 'signature_url', 'install_guide_url'] as const) {
      expect(isGatewayRelease({ ...release, [field]: url }), field).toBe(false);
    }
  });

  it('uses the seller routes and request bodies', async () => {
    await createPairingCode(); await listSellerGateways(); await getSellerGateway('id');
    await patchSellerGateway('id', { name: 'A', door_url: 'https://door.example' });
    await revokeSellerGateway('id'); await revokeSellerGateway('id', true);
    await startDoorCheck('id'); await acknowledgeGatewayIdentity('id');
    await listGatewayFiles('id', 'file-1', 200); await getGatewayFile('id', 'file/1');
    await describeGatewayFile('id', 'file/1');
    await listReceivedMessages('id', '7', 200, 'receipt');
    expect(api.post).toHaveBeenCalledWith('/gateways/pairing-codes', {});
    expect(api.get).toHaveBeenCalledWith('/gateways');
    expect(api.get).toHaveBeenCalledWith('/gateways/id');
    expect(api.patch).toHaveBeenCalledWith('/gateways/id', { name: 'A', door_url: 'https://door.example' });
    expect(api.delete).toHaveBeenCalledWith('/gateways/id', { data: {} });
    expect(api.delete).toHaveBeenCalledWith('/gateways/id', { data: { confirm_open_orders: true } });
    expect(api.post).toHaveBeenCalledWith('/gateways/id/door-check', {});
    expect(api.post).toHaveBeenCalledWith('/gateways/id/identity-acknowledgement', { acknowledged: true });
    expect(api.get).toHaveBeenCalledWith('/gateways/id/files', { params: { cursor: 'file-1', limit: 200 } });
    expect(api.get).toHaveBeenCalledWith('/gateways/id/files/file%2F1');
    expect(api.post).toHaveBeenCalledWith('/gateways/id/files/file%2F1/describe', { confirm: true });
    expect(api.get).toHaveBeenCalledWith('/gateways/id/received', { params: { cursor: '7', limit: 200, message_type: 'receipt' } });
  });
  it('reads authenticated capabilities and rejects unknown modes', async () => {
    const capability = { schema_version: 1, pairing_mode: 'new', onboarding_enabled: false };
    vi.mocked(api.get).mockResolvedValueOnce({ data: capability }).mockResolvedValueOnce({ data: { ...capability, pairing_mode: 'other' } });
    const signal = new AbortController().signal;
    await expect(getPairingCapabilities(signal)).resolves.toEqual(capability);
    expect(api.get).toHaveBeenCalledWith('/gateways/pairing-capabilities', { signal });
    await expect(getPairingCapabilities(signal)).rejects.toThrow('Unsupported pairing capabilities');
  });

  it('strips the create request body from a pairing transport error', async () => {
    const input = { request_id: 'request', code: '0123456789AB', replace_attempt_id: null };
    vi.mocked(api.post).mockRejectedValueOnce({
      config: { data: input },
      response: { status: 503, headers: { 'retry-after': '2' }, data: { error: { code: 'pairing_retry' } } },
    });
    const signal = new AbortController().signal;
    const rejected = await createPairingAttempt(input, signal).catch(error => error);
    expect(api.post).toHaveBeenLastCalledWith('/gateways/pairing-attempts', input, { signal });
    expect(rejected).toMatchObject({ status: 503, code: 'pairing_retry', retryAfter: 2 });
    expect(rejected).not.toHaveProperty('config');
    expect(JSON.stringify(rejected)).not.toContain(input.code);
  });

  it('reads Retry-After on accepted work', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ data: { door_check: { state: 'pending' } }, headers: { 'retry-after': '3' } });
    expect((await startDoorCheck('id')).retryAfter).toBe(3);
    vi.mocked(api.post).mockResolvedValueOnce({ data: {}, headers: { 'retry-after': '10' } });
    expect((await describeGatewayFile('id', 'file')).retryAfter).toBe(10);
    vi.mocked(api.get).mockResolvedValueOnce({ data: {}, headers: { 'retry-after': '12' } });
    expect((await getGatewayFile('id', 'file')).retryAfter).toBe(12);
  });
  it('sends only the gateway source envelope to the listing route', async () => {
    const source = { type: 'gateway' as const, gateway_id: 'gateway-1', file_ids: ['a', 'b'] };
    vi.mocked(api.put).mockResolvedValueOnce({ data: { source } });
    expect(await saveGatewayListingSource('listing/1', source)).toEqual(source);
    expect(api.put).toHaveBeenCalledWith('/listings/listing%2F1/gateway-source', { source });
  });
  it('reads a saved gateway source or null', async () => {
    const source = { type: 'gateway' as const, gateway_id: 'gateway-1', file_ids: ['a'] };
    vi.mocked(api.get).mockResolvedValueOnce({ data: { source } }).mockResolvedValueOnce({ data: { source: null } });
    expect(await getGatewayListingSource('listing/1')).toEqual(source);
    expect(await getGatewayListingSource('listing/1')).toBeNull();
    expect(api.get).toHaveBeenCalledWith('/listings/listing%2F1/gateway-source', undefined);
  });
  it('forwards a caller-scoped timeout and cancellation signal for the optional source read', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: { source: null } });
    const options = { timeout: 10_000, signal: new AbortController().signal };
    expect(await getGatewayListingSource('listing/1', options)).toBeNull();
    expect(api.get).toHaveBeenLastCalledWith('/listings/listing%2F1/gateway-source', options);
  });
});
