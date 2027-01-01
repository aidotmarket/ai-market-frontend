import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));

vi.mock('./client', () => ({ api: client }));

import {
  SellerWorkspaceApiError,
  saveConnector,
  createIdempotencyKey,
  createSellerWorkspaceConnection,
  disconnectSellerWorkspaceConnection,
  getSellerWorkspaceAuthorization,
  getSellerWorkspaceCapabilities,
  isAWSConnectionAvailable,
  listSellerWorkspaceConnections,
  rotateSellerWorkspaceConnection,
  verifySellerWorkspaceConnection,
  isAWSProfilingAvailable,
  isAWSDiscoveryAvailable,
  listWorkspaceObjects,
  cancelWorkspaceProfileJob,
  uploadWorkspaceSample,
  DEFAULT_SAMPLE_LIMITS,
  type WorkspaceProfileJob,
} from './sellerWorkspace';

const enabledCapabilities = {
  master: { enabled: true, status: 'available' as const, reason: 'enabled' },
  providers: {
    aws: {
      connect: { enabled: true, status: 'available' as const, reason: 'enabled' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
    r2: {
      connect: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
  },
};

function responseError(status: number, detail: unknown): AxiosError {
  const config = { headers: {} } as InternalAxiosRequestConfig;
  return new AxiosError('unsafe provider ExternalId=secret', 'ERR_BAD_RESPONSE', config, undefined, {
    config,
    data: { detail },
    headers: {},
    status,
    statusText: 'Error',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Seller Workspace capability truth', () => {
  it('does not enable profiling from connect availability or contradictory flags', () => {
    expect(isAWSProfilingAvailable(enabledCapabilities)).toBe(false);
    const enabled = { ...enabledCapabilities, providers: { ...enabledCapabilities.providers, aws: { ...enabledCapabilities.providers.aws, profile: { enabled: true, status: 'available' as const, reason: 'enabled' } } } };
    expect(isAWSProfilingAvailable(enabled)).toBe(true);
    expect(isAWSProfilingAvailable({ ...enabled, master: { enabled: true, status: 'disabled', reason: 'disabled' } })).toBe(false);
    expect(isAWSProfilingAvailable({} as never)).toBe(false);
  });
  it('does not require profiling for source discovery or infer discovery from profiling', () => {
    expect(isAWSDiscoveryAvailable(enabledCapabilities)).toBe(false);
    const available = { enabled: true, status: 'available' as const, reason: 'enabled' };
    const capabilities = { ...enabledCapabilities, providers: { ...enabledCapabilities.providers, aws: { ...enabledCapabilities.providers.aws, discovery: available } } };
    expect(isAWSDiscoveryAvailable(capabilities)).toBe(true);
    expect(isAWSProfilingAvailable(capabilities)).toBe(false);
    expect(isAWSDiscoveryAvailable({ ...capabilities, master: { enabled: false, status: 'disabled', reason: 'disabled' } })).toBe(false);
  });
  it('uses only the frozen capability endpoint', async () => {
    client.get.mockResolvedValueOnce({ data: enabledCapabilities });
    await expect(getSellerWorkspaceCapabilities()).resolves.toEqual(enabledCapabilities);
    expect(client.get).toHaveBeenCalledWith('/seller-workspace/capabilities');
  });
  it('uses the documented fixed sample limits',()=>{
    expect(DEFAULT_SAMPLE_LIMITS).toEqual({max_files:10,max_file_bytes:64*1024*1024,max_total_bytes:256*1024*1024});
  });

  it('defaults off unless both master and AWS connect are explicitly available', () => {
    expect(isAWSConnectionAvailable(enabledCapabilities)).toBe(true);
    expect(
      isAWSConnectionAvailable({
        ...enabledCapabilities,
        master: { enabled: false, status: 'disabled', reason: 'disabled_by_default' },
      })
    ).toBe(false);
    expect(
      isAWSConnectionAvailable({
        ...enabledCapabilities,
        providers: {
          ...enabledCapabilities.providers,
          aws: {
            ...enabledCapabilities.providers.aws,
            connect: { enabled: false, status: 'disabled', reason: 'stage_disabled' },
          },
        },
      })
    ).toBe(false);
    expect(isAWSConnectionAvailable({} as never)).toBe(false);
  });
});

describe('Seller Workspace frozen routes', () => {
  it.each(['d64ef7e7-62cf-4325-ac4e-b7ce003912c8', undefined])('sends CSRF proof for a sample upload with draft ID %s', async (draftId) => {
    const file = new File(['abc'], 'sample.csv');
    const token = 'seller-session';
    const auth = vi.spyOn(useAuthStore, 'getState').mockReturnValue({ ...useAuthStore.getState(), token });
    client.post.mockResolvedValueOnce({ data: {} });

    try {
      await uploadWorkspaceSample('connection-1', 2, 0, file, 'sample-key', vi.fn(), draftId);
      const [url, body, config] = client.post.mock.lastCall!;
      const uri = axios.getUri({ url, params: config.params });
      expect(uri).toBe(`/seller-workspace/listing-source/connection-1/2/samples/0?size=3${draftId ? `&draft_id=${draftId}` : ''}`);
      expect(body).toBe(file);
      expect(config.headers).toEqual({
        'Idempotency-Key': 'sample-key',
        'Content-Type': 'application/octet-stream',
        'X-CSRF-Token': sessionCsrf(token),
      });
    } finally {
      auth.mockRestore();
    }
  });

  it('passes object scope and opaque cursor as query parameters', async () => {
    client.get.mockResolvedValue({ data: { objects: [], next_cursor: null } });
    await listWorkspaceObjects('connection-1', 'datasets/a&b/', 'opaque+/=');
    expect(client.get).toHaveBeenCalledWith('/seller-workspace/connections/connection-1/source-objects', { params: { prefix: 'datasets/a&b/', version_mode: 'current', limit: 100, cursor: 'opaque+/=' } });
  });

  it('binds cancellation to the observed job version and idempotency key', async () => {
    client.post.mockResolvedValue({ data: {} });
    await cancelWorkspaceProfileJob({ id: 'job-1', version: 4 } as WorkspaceProfileJob, 'sw.cancel-job.123');
    expect(client.post).toHaveBeenCalledWith('/seller-workspace/profile-jobs/job-1/cancel', { expected_version: 4 }, { headers: { 'Idempotency-Key': 'sw.cancel-job.123' } });
  });
  it('lists connections and retrieves open authorization without mutation headers', async () => {
    client.get
      .mockResolvedValueOnce({ data: { connections: [] } })
      .mockResolvedValueOnce({ data: { external_id: 'server-owned' } });

    await expect(listSellerWorkspaceConnections()).resolves.toEqual([]);
    await getSellerWorkspaceAuthorization('connection-1');

    expect(client.get).toHaveBeenNthCalledWith(1, '/seller-workspace/connections');
    expect(client.get).toHaveBeenNthCalledWith(
      2,
      '/seller-workspace/connections/connection-1/authorization'
    );
  });

  it('sends a safe Idempotency-Key on every mutation and never sends principal or ExternalId', async () => {
    client.post.mockResolvedValue({ data: { connection: {}, authorization: null, replayed: false } });
    const scope = {
      role_arn: 'arn:aws:iam::123456789012:role/seller-data',
      bucket: 'seller-bucket',
      prefix: 'bounded/data',
      region: 'eu-west-1',
    };

    await createSellerWorkspaceConnection('safe-create');
    await verifySellerWorkspaceConnection('connection-1', scope, 'safe-verify');
    await rotateSellerWorkspaceConnection('connection-1', 'start', 'safe-rotate-start');
    await rotateSellerWorkspaceConnection('connection-1', 'complete', 'safe-rotate-complete');
    await disconnectSellerWorkspaceConnection('connection-1', 'safe-disconnect');

    expect(client.post.mock.calls).toEqual([
      ['/seller-workspace/connections', { provider: 'aws' }, { headers: { 'Idempotency-Key': 'safe-create' } }],
      ['/seller-workspace/connections/connection-1/verify', scope, { headers: { 'Idempotency-Key': 'safe-verify' } }],
      ['/seller-workspace/connections/connection-1/rotate', { action: 'start' }, { headers: { 'Idempotency-Key': 'safe-rotate-start' } }],
      ['/seller-workspace/connections/connection-1/rotate', { action: 'complete' }, { headers: { 'Idempotency-Key': 'safe-rotate-complete' } }],
      ['/seller-workspace/connections/connection-1/disconnect', undefined, { headers: { 'Idempotency-Key': 'safe-disconnect' } }],
    ]);
    expect(JSON.stringify(client.post.mock.calls)).not.toMatch(/external_id|principal_arn|trust_policy/i);
  });

  it('generates a backend-safe collision-resistant idempotency key', () => {
    const key = createIdempotencyKey('Rotate Start');
    expect(key).toMatch(/^sw\.rotate-start\.[a-z0-9-]+$/);
    expect(key.length).toBeLessThanOrEqual(128);

    const boundedKey = createIdempotencyKey(`Verify ${'LONG '.repeat(40)}`);
    expect(boundedKey).toMatch(/^[a-z0-9][a-z0-9_.:-]+$/);
    expect(boundedKey.length).toBeLessThanOrEqual(128);
  });

  it('rejects unsafe caller-provided idempotency keys before any mutation', () => {
    expect(() => createSellerWorkspaceConnection('Unsafe Key')).toThrow(
      new SellerWorkspaceApiError('unavailable')
    );
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe('Seller Workspace safe errors', () => {
  it.each([
    [403, 'Complete 2FA setup before connecting cloud storage', 'two_factor_required'],
    [403, { reason: 'secret seller response' }, 'active_seller_required'],
    [409, 'Connection authorization is unavailable', 'authorization_expired'],
    [422, 'Connection scope is invalid', 'invalid_scope'],
    [422, 'unsafe AccessDenied secret', 'verification_failed'],
    [503, 'Connection verification outcome is unknown', 'verification_outcome_unknown'],
    [503, 'unsafe configuration secret', 'unavailable'],
  ])('reduces status %s to a safe code', async (status, detail, code) => {
    client.get.mockRejectedValueOnce(responseError(status, detail));
    const rejection = getSellerWorkspaceAuthorization('connection-1');
    await expect(rejection).rejects.toMatchObject({code,status,detail:typeof detail==='string'?detail:undefined,message:code});
    await expect(rejection).rejects.not.toThrow(/secret|AccessDenied|ExternalId/i);
  });
});

it('keeps network errors safe with no HTTP status or backend detail',async()=>{
 client.get.mockRejectedValueOnce(new AxiosError('private provider text','ERR_NETWORK'));
 const rejection=listWorkspaceObjects('c','data/');
 await expect(rejection).rejects.toBeInstanceOf(SellerWorkspaceApiError);
 await expect(rejection).rejects.toMatchObject({code:'unknown',status:undefined,detail:undefined,message:'unknown'});
 await expect(rejection).rejects.not.toThrow('private provider text');
});

it.each([
  {provider:'alibaba_oss',access_key_id:'Private01',access_key_secret:'Private02',bucket:'sales',region:'oss-us-east-1'},
  {provider:'tencent_cos',secret_id:'Private01',secret_key:'Private02',bucket:'sales-0012',region:'ap-singapore'},
] as const)('binds $provider writes and discards unsafe errors', async fields => {
  const input={...fields, account_id:'0012',scope:'prefix',prefix:'sales',expected_version:0,
    dedicated_bucket_readonly:true,bandwidth_cost_acknowledged:true,disclosure_version:'v1'} as const;
  const options={headers:{'Idempotency-Key':'sw.create.1'}};
  client.post.mockResolvedValue({data:{connection:{id:'id'},replayed:false}});
  await saveConnector(input,'sw.create.1');
  expect(client.post).toHaveBeenCalledWith('/seller-workspace/connections/'+fields.provider,input,options);
  client.put.mockRejectedValue(responseError(403,'Complete 2FA setup before connecting cloud storage'));
  const rotation={...input,expected_version:1};
  await expect(saveConnector(rotation,'sw.create.1','id')).rejects.toMatchObject({code:'two_factor_required'});
  expect(client.put).toHaveBeenCalledWith('/seller-workspace/connections/id/'+fields.provider+'-credentials',rotation,options);
  client.put.mockRejectedValue(responseError(422,'Private02'));
  const error = await saveConnector(rotation,'sw.create.1','id').catch(reason => reason);
  expect(error.code).toBe('verification_failed');
  expect(error.detail).toBeUndefined();
  expect(JSON.stringify(error)).not.toContain('Private');
});
