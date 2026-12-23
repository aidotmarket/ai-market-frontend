// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

// Registration through the REAL shared Axios client and its 401 refresh/replay
// interceptor. Only the HTTP transport (the Axios adapter) is mocked, so every
// count below is the number of requests that would actually leave the browser.

import axios, { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCheckpoint } from '@/lib/continuity/checkpoint';
import { encodeListingDiscovery, LISTING_TAB_FENCE } from '@/lib/continuity/listing-admission-discovery';
import {
  clearListingPasswordSignupTransition,
  clearListingPasswordTwoFactorReturn,
  LISTING_FLOW_GRANT_HEADER,
  LISTING_RETURN_ATTEMPT_HEADER,
  LISTING_RETURN_DESTINATION_HEADER,
  LISTING_RETURN_FLOW_HEADER,
  LISTING_RETURN_LISTING_HEADER,
} from '@/lib/continuity/listing-password-auth';
import { LISTING_RETURN_JOURNAL, saveListingReturnJournal } from '@/lib/continuity/listing-return-journal';

type Reply = (config: InternalAxiosRequestConfig) => AxiosResponse | Promise<AxiosResponse>;
type Sent = { url: string; headers: Record<string, string> };

const sent: Sent[] = [];
let registerReplies: Reply[] = [];
let refreshReplies: Reply[] = [];

const transport: AxiosAdapter = async (config) => {
  const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
  const headers = Object.fromEntries(
    Object.entries(AxiosHeaders.from(config.headers).toJSON()).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  sent.push({ url, headers });
  const queue = url.endsWith('/auth/refresh') ? refreshReplies : url.endsWith('/auth/register') ? registerReplies : null;
  const reply = queue?.shift();
  if (!reply) throw new Error(`Unexpected request ${url}`);
  return reply(config);
};

// Installed before the client module is created so `api` and the bare refresh
// transport (`axios.post`) both inherit it.
axios.defaults.adapter = transport;
const { api } = await import('./client');
const { register } = await import('./auth');
const { useAuthStore } = await import('@/store/auth');
api.defaults.adapter = transport;

function respond(status: number, data: unknown): Reply {
  return (config) => {
    const response = { data, status, statusText: String(status), headers: {}, config } as AxiosResponse;
    if (status >= 200 && status < 300) return response;
    throw new AxiosError(`Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, {}, response);
  };
}
const timeout: Reply = (config) => {
  throw new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED, config, {});
};
const lostResponse: Reply = (config) => {
  throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config, {});
};

const REFUSAL = { error: 'unavailable', code: 'continuity_precommit_refused' };
const created = { id: '00000000-0000-4000-8000-000000000077' };
const refreshed = respond(200, { access_token: 'refreshed-token' });

const marketOrigin = 'https://market.example.test';
const apiOrigin = 'https://api.example.test';
const listingId = '00000000-0000-4000-8000-000000000022';
const flowId = '00000000-0000-4000-8000-000000000011';
const visitId = 'c3'.repeat(32);
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const destination = '/listings/alpha';
const correlatedHeaders = {
  [LISTING_FLOW_GRANT_HEADER.toLowerCase()]: credential,
  [LISTING_RETURN_FLOW_HEADER.toLowerCase()]: flowId,
  [LISTING_RETURN_LISTING_HEADER.toLowerCase()]: listingId,
  [LISTING_RETURN_DESTINATION_HEADER.toLowerCase()]: destination,
  [LISTING_RETURN_ATTEMPT_HEADER.toLowerCase()]: attemptId,
};
const REGISTER_URL = /\/api\/v1\/auth\/register$/;
const REFRESH_URL = /\/api\/v1\/auth\/refresh$/;

function seedPreparedAttempt() {
  const scope = { kind: 'listing' as const, visitId, generation: '1', flowId, resourceId: listingId, destination };
  const startedAt = 1_000_000;
  const expiresAt = 1_060_000;
  const opened = openCheckpoint({
    scope,
    storage: sessionStorage,
    now: () => startedAt + 100,
    authorization: () => ({
      status: 'active' as const, scope, credential, accountId: null, sessionGeneration: '1',
      startedAt, expiresAt, minimumRevision: 0,
    }),
  }, 'start', credential, new Uint8Array(32).fill(7));
  if (opened.status !== 'ready') throw new Error('Failed to seed checkpoint');
  opened.checkpoint.accept({ type: 'edit-question', question: 'Test question?' });
  opened.checkpoint.release();
  const discovery = {
    admission: { admissionId: '00000000-0000-4000-8000-000000000055', listingId, destination },
    scope, startedAt, expiresAt,
  };
  sessionStorage.setItem(LISTING_TAB_FENCE, encodeListingDiscovery(discovery));
  const operation = {
    flowId, listingId, destination, requestId: '00000000-0000-4000-8000-000000000066',
    previousAttemptId: null, entry: 'register' as const, revision: 1,
    selection: { kind: 'draft' as const, draftRevision: 1 },
  };
  const pendingRaw = saveListingReturnJournal(sessionStorage, discovery, null, {
    version: 1, scope, startedAt, expiresAt, operation, phase: 'pending',
  });
  if (!pendingRaw) throw new Error('Failed to save pending journal');
  const preparedRaw = saveListingReturnJournal(sessionStorage, discovery, pendingRaw, {
    version: 1, scope, startedAt, expiresAt, operation, phase: 'prepared',
    receipt: { attemptId, expiresAt: expiresAt - 5_000 },
  });
  if (!preparedRaw) throw new Error('Failed to save prepared journal');
}

function enableCorrelatedAttempt() {
  vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
  vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
  seedPreparedAttempt();
  history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
}

const registrations = () => sent.filter((r) => REGISTER_URL.test(r.url));
const refreshes = () => sent.filter((r) => REFRESH_URL.test(r.url));
const listingHeaders = (r: Sent) =>
  Object.fromEntries(Object.entries(r.headers).filter(([k]) => k.startsWith('x-listing-')));
const submit = () => register({ email: 'new@example.com', password: 'password123' });

function expectCorrelated(r: Sent) {
  expect(listingHeaders(r)).toEqual(correlatedHeaders);
  expect(r.headers).not.toHaveProperty('authorization');
}
function expectUncorrelated(r: Sent) {
  expect(listingHeaders(r)).toEqual({});
  expect(r.headers).not.toHaveProperty('authorization');
}

beforeEach(() => {
  sent.length = 0;
  registerReplies = [];
  refreshReplies = [];
  sessionStorage.clear();
  localStorage.clear();
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  history.replaceState(null, '', '/');
  useAuthStore.setState({
    user: null, token: null, isAuthenticated: false, isLoading: false, hydrated: true, pendingTwoFactor: null,
  });
  vi.unstubAllEnvs();
  vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', undefined);
  vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
});

afterEach(() => {
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  vi.unstubAllEnvs();
});

describe('registration with no active attempt keeps the shared interceptor behaviour', () => {
  it('is refreshed and resubmitted once by the real interceptor after a 401 (control)', async () => {
    registerReplies = [respond(401, { detail: 'Not authenticated' }), respond(201, created)];
    refreshReplies = [refreshed];
    await expect(submit()).resolves.toEqual(created);
    expect(registrations()).toHaveLength(2);
    expect(refreshes()).toHaveLength(1);
    expectUncorrelated(registrations()[0]);
    expect(listingHeaders(registrations()[1])).toEqual({});
    expect(registrations()[1].headers.authorization).toBe('Bearer refreshed-token');
  });
});

describe('correlated registration sequence through the real interceptor', () => {
  it('sends exactly one correlated request on success', async () => {
    enableCorrelatedAttempt();
    registerReplies = [respond(201, created)];
    await expect(submit()).resolves.toEqual(created);
    expect(registrations()).toHaveLength(1);
    expectCorrelated(registrations()[0]);
    expect(sent).toHaveLength(1);
  });

  it('does not refresh or resubmit a correlated 401 even when a refresh would succeed', async () => {
    enableCorrelatedAttempt();
    const journalBefore = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
    registerReplies = [respond(401, { detail: 'Not authenticated' })];
    refreshReplies = [refreshed];
    await expect(submit()).rejects.toMatchObject({ response: { status: 401 } });
    expect(registrations()).toHaveLength(1);
    expectCorrelated(registrations()[0]);
    expect(refreshes()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(useAuthStore.getState().token).toBeNull();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journalBefore);
  });

  it('sends exactly one uncorrelated fallback after the exact refusal', async () => {
    enableCorrelatedAttempt();
    registerReplies = [respond(403, REFUSAL), respond(201, created)];
    await expect(submit()).resolves.toEqual(created);
    expect(registrations()).toHaveLength(2);
    expectCorrelated(registrations()[0]);
    expectUncorrelated(registrations()[1]);
    expect(refreshes()).toHaveLength(0);
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
  });

  it('does not refresh or resubmit a 401 on the uncorrelated fallback', async () => {
    enableCorrelatedAttempt();
    registerReplies = [respond(403, REFUSAL), respond(401, { detail: 'Not authenticated' })];
    refreshReplies = [refreshed];
    await expect(submit()).rejects.toMatchObject({ response: { status: 401 } });
    expect(registrations()).toHaveLength(2);
    expectCorrelated(registrations()[0]);
    expectUncorrelated(registrations()[1]);
    expect(refreshes()).toHaveLength(0);
    expect(sent).toHaveLength(2);
    expect(useAuthStore.getState().token).toBeNull();
  });

  it.each([
    ['a refusal body with an extra field', () => respond(403, { ...REFUSAL, detail: 'extra' })],
    ['an ordinary 403', () => respond(403, { detail: 'Registration is disabled' })],
    ['a timeout', () => timeout],
    ['a lost response', () => lostResponse],
    ['a 500', () => respond(500, { detail: 'boom' })],
    ['a 503 carrying the refusal body', () => respond(503, REFUSAL)],
  ] as const)('sends exactly one correlated request and no fallback on %s', async (_name, reply) => {
    enableCorrelatedAttempt();
    const journalBefore = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
    registerReplies = [reply()];
    refreshReplies = [refreshed];
    await expect(submit()).rejects.toBeInstanceOf(AxiosError);
    expect(registrations()).toHaveLength(1);
    expectCorrelated(registrations()[0]);
    expect(refreshes()).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journalBefore);
  });

  it.each([
    ['a timeout', () => timeout],
    ['a lost response', () => lostResponse],
    ['a 500', () => respond(500, { detail: 'boom' })],
    ['an ordinary 403', () => respond(403, { detail: 'Registration is disabled' })],
    ['a second refusal', () => respond(403, REFUSAL)],
  ] as const)('surfaces %s on the fallback with exactly two requests in total', async (_name, reply) => {
    enableCorrelatedAttempt();
    registerReplies = [respond(403, REFUSAL), reply()];
    refreshReplies = [refreshed];
    await expect(submit()).rejects.toBeInstanceOf(AxiosError);
    expect(registrations()).toHaveLength(2);
    expectCorrelated(registrations()[0]);
    expectUncorrelated(registrations()[1]);
    expect(refreshes()).toHaveLength(0);
    expect(sent).toHaveLength(2);
  });
});
