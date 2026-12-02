import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { GatewayRelease } from '../types/sellerGateway';

const dashboard = '/dashboard/gateways';
const baseURL = process.env.S1964_BASE_URL ?? `http://127.0.0.1:${process.env.KD_BRIDGE_PORT_BASE ?? '3000'}`;
const gatewayId = '647e1fc6-0926-4bdf-b564-b8b5a7b3b706';
const guide = 'https://guide.example.test/install';
const image = `ghcr.io/aidotmarket/aim-gateway@sha256:${'a'.repeat(64)}`;
const code = '0123456789AB';
const groupedCode = '0123-4567-89AB';
const legacySetup = `services:\n  gateway:\n    image: ${image}\n    environment:\n      AIM_PAIRING_CODE: ${code}\n`;
const paused = 'New gateway connections are paused. Try again later.';
const release = {
  schema_version: 1, kit_version: '1.2.3', gateway_version: '1.2.3', minimum_version: '1.0.0', image,
  manifest_url: 'https://guide.example.test/manifest.json', signature_url: 'https://guide.example.test/manifest.sig',
  install_guide_url: guide, onboarding_enabled: true, synthetic_protocol: 1,
} satisfies GatewayRelease;

test.use({ baseURL, viewport: { width: 375, height: 900 }, serviceWorkers: 'block' });

async function fixtures(context: BrowserContext, options: { mode?: 'legacy' | 'new' | 'closed'; preparation?: boolean } = {}) {
  const active = { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null };
  const time = Date.parse('2026-03-19T13:00:00Z');
  const attempt = {
    attempt_id: randomUUID(), request_id: '', state: 'waiting',
    created_at: new Date(time).toISOString(),
    expires_at: new Date(time + 900_000).toISOString(),
    server_time: new Date(time).toISOString(),
    gateway_id: null as string | null, paired_at: null as string | null,
    remaining_creations: 4, creation_reset_at: null, retry_after_seconds: 2,
  };
  const projection = {
    schema_version: 1, onboarding_started_at: null as string | null,
    journey_acknowledged: false, attempt: null, ready_to_list: false, retry_after_seconds: 1,
  };
  const state = {
    mode: options.mode ?? 'new',
    capabilityFails: false,
    creationCloses: false,
    retired: false,
    loseCreateResponse: false,
    rateLimit: false,
    beforeCreate: undefined as (() => Promise<void>) | undefined,
    afterCreate: undefined as (() => Promise<void>) | undefined,
    cancelFails: false,
    afterCancel: undefined as (() => Promise<void>) | undefined,
    staleAttemptRead: undefined as (() => Promise<void>) | undefined,
    requests: [] as { request_id: string; code: string; replace_attempt_id: string | null }[],
    legacyCreates: 0,
    gatewayListReads: 0,
    starts: [] as unknown[],
    saves: [] as unknown[],
    reads: [] as string[],
    missingReleaseField: null as keyof GatewayRelease | null,
    releaseOverride: {} as Partial<GatewayRelease>,
    attempt,
  };
  const issuedTokens = new Set<string>();
  await context.addInitScript(() => {
    const realRandom = crypto.getRandomValues.bind(crypto);
    Object.defineProperty(crypto, 'getRandomValues', {
      value: (bytes: ArrayBufferView) => {
        if (bytes instanceof Uint8Array && bytes.length === 12) {
          bytes.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
          return bytes;
        }
        return realRandom(bytes);
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (value: string) => { (window as Window & { fixtureClipboard?: string }).fixtureClipboard = value; } },
    });
  });
  await context.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (!pathname.startsWith('/api/v1/')) return origin === baseURL ? route.continue() : route.abort();
    const path = pathname.slice('/api/v1'.length);
    const headers = {
      'access-control-allow-origin': baseURL,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': 'Authorization, Content-Type, X-CSRF-Token',
    };
    const respond = (json: unknown, status = 200, extra: Record<string, string> = {}) =>
      route.fulfill({ json, status, headers: { ...headers, ...extra } });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if ((method === 'POST' && path === '/gateways/onboarding-start') || (method === 'PATCH' && path === '/gateways/onboarding')) {
      const { authorization, 'x-csrf-token': csrf } = route.request().headers();
      const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
      if (!issuedTokens.has(token) || csrf !== createHash('sha256').update('aim.pending.csrf.v1\0' + token).digest('hex')) {
        return respond({ error: { code: 'CSRF_REQUIRED' } }, 403);
      }
    }
    switch (`${method} ${path}`) {
      case 'POST /auth/refresh': {
        const token = randomUUID();
        issuedTokens.add(token);
        return respond({ access_token: token });
      }
      case 'GET /auth/me': return respond({ id: gatewayId, role: 'seller', first_name: 'Seller' });
      case 'GET /auth/capabilities': return respond({ buyer: active, seller: active, next_action: null });
      case 'GET /gateways':
        state.gatewayListReads++;
        return respond({ gateways: [{
          gateway_id: gatewayId, name: attempt.state === 'paired' ? 'Connected gateway' : 'Existing gateway', status: 'online',
          last_seen_at: attempt.server_time, listing_count: 0, open_order_count: 0, can_publish: true,
        }] });
      case 'GET /gateways/pairing-capabilities':
        state.reads.push(path);
        return state.capabilityFails ? respond({}, 503) : respond({
          schema_version: 1, pairing_mode: state.mode, onboarding_enabled: options.preparation ?? false,
        });
      case 'GET /gateways/release-configuration': {
        const payload: Partial<GatewayRelease> = {
          ...release, onboarding_enabled: options.preparation ?? false, ...state.releaseOverride,
        };
        if (state.missingReleaseField) delete payload[state.missingReleaseField];
        return respond(payload);
      }
      case 'GET /gateways/onboarding': return respond(projection);
      case 'POST /gateways/onboarding-start':
        state.starts.push(route.request().postDataJSON());
        projection.onboarding_started_at = attempt.server_time;
        return respond({ started_at: projection.onboarding_started_at });
      case 'PATCH /gateways/onboarding':
        state.saves.push(route.request().postDataJSON());
        projection.journey_acknowledged = true;
        return respond(projection);
      case 'POST /gateways/pairing-codes':
        state.legacyCreates++;
        return state.retired ? respond({ error: { code: 'pairing_creation_retired' } }, 410) : respond({
          code, expires_at: new Date(Date.now() + 900_000).toISOString(), image, install_guide_url: guide,
          compose_snippet: legacySetup,
        }, 201);
      case 'POST /gateways/pairing-attempts': {
        const input = route.request().postDataJSON();
        state.requests.push(input);
        await state.beforeCreate?.();
        if (state.creationCloses) return respond({ error: { code: 'pairing_creation_closed' } }, 503);
        if (state.rateLimit) return respond({ error: { code: 'pairing_rate_limited', details: {
          retry_at: new Date(time + 60_000).toISOString(), remaining_creations: 0,
        } } }, 429, { 'Retry-After': '60' });
        if (attempt.request_id) attempt.attempt_id = randomUUID();
        attempt.request_id = input.request_id;
        attempt.state = 'waiting';
        if (state.loseCreateResponse) return route.abort();
        const created = { ...attempt };
        await state.afterCreate?.();
        return respond(created, 201);
      }
    }
    if (path.startsWith('/gateways/pairing-attempts/by-request/')) {
      state.reads.push(path);
      return path.endsWith('/' + attempt.request_id) ? respond(attempt) : respond({}, 404);
    }
    if (path === `/gateways/pairing-attempts/${attempt.attempt_id}`) {
      state.reads.push(path);
      if (method === 'GET' && state.staleAttemptRead) {
        const finishRead = state.staleAttemptRead;
        state.staleAttemptRead = undefined;
        await finishRead();
        return respond({}, 404);
      }
      if (method === 'DELETE') {
        if (state.cancelFails) return respond({}, 500);
        attempt.state = 'cancelled';
        await state.afterCancel?.();
      }
      return respond(attempt, 200, { 'Retry-After': '2' });
    }
    return respond({}, 404);
  });
  return state;
}

test('notices come first and mobile setup requires the relevant confirmations', async ({ context, page }) => {
  const state = await fixtures(context, { preparation: true });
  await page.goto(dashboard);
  const notice = page.getByLabel('Before you choose');
  await expect(notice).toContainText('Your files stay on your own infrastructure');
  await expect(notice).toContainText('Buyers receive copies');
  await expect(notice).toContainText('limited approved metadata');
  await expect(notice).toContainText('can see the data');
  await expect(notice).toContainText('4 KB');
  await expect(notice).toContainText('200 KB');
  await expect(page.getByLabel('1. Choose a platform')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start setup' }).click();
  const platform = page.getByLabel('1. Choose a platform');
  const connection = page.getByLabel('2. Choose a connection');
  const save = page.getByRole('button', { name: 'Save setup choices' });
  await expect(connection).toHaveValue('own_https');
  await expect(connection.locator('option')).toHaveCount(2);
  expect(await notice.evaluate(element => !!(element.compareDocumentPosition(document.querySelector('select')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await platform.selectOption('windows_wsl2');
  await page.getByLabel('A proxy or tunnel provider sits in front').check();
  await page.getByLabel('Confirm you read how data is transferred').check();
  await page.getByLabel('Confirm the Windows sign-in and sleep settings').check();
  await expect(save).toBeDisabled();
  await page.getByLabel('Confirm your Docker licence covers this use').check();
  await expect(save).toBeDisabled();
  await page.getByLabel('Confirm your provider plan allows data delivery').check();
  await expect(save).toBeEnabled();
  await connection.selectOption('cloudflare_named');
  await expect(page.getByText('Temporary tunnels do not work', { exact: false })).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByLabel('Confirm you read how data is transferred').check();
  await expect(save).toBeDisabled();
  await page.getByLabel('Confirm your provider plan allows data delivery').check();
  await save.click();
  await expect(page.getByRole('link', { name: 'Read the install guide' })).toHaveAttribute('href', guide);
  await page.getByRole('button', { name: 'Copy setup summary' }).click();
  expect(await page.evaluate(() => (window as Window & { fixtureClipboard?: string }).fixtureClipboard)).toBe(
    'Platform: Windows with WSL 2\nConnection: Named Cloudflare tunnel\nRelease: 1.2.3\nChecklist: Setup choices saved. Follow the install guide before pairing.',
  );
  expect(state.starts).toEqual([{ request_id: expect.stringMatching(/^[\da-f-]{36}$/) }]);
  expect(state.saves).toEqual([{
    kit_version: '1.2.3', platform: 'windows_wsl2', door_choice: 'cloudflare_named', provider_in_front: false,
    traffic_disclosure_ack: true, plan_terms_ack: true, windows_availability_ack: true, docker_licence_ack: true,
  }]);
  expect(state.requests).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('pairing-secrets reveals once and keeps the code out of storage, clipboard and navigation', async ({ context, page }) => {
  const state = await fixtures(context);
  await page.goto(dashboard);
  await expect(page.getByRole('heading', { name: 'Prepare your gateway' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const reveal = page.getByRole('region', { name: 'Pairing code' });
  await expect(reveal).toHaveAttribute('data-replay-exclude', 'true');
  await expect(reveal).toHaveAttribute('data-sentry-mask', 'true');
  await expect(reveal).toHaveAttribute('data-allai-exclude', 'true');
  await expect(reveal).toHaveClass(/\brr-block\b/);
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(1);
  await expect(reveal.getByText(/Time left (?:15:00|14:5\d)/)).toBeVisible();
  await expect(reveal.getByRole('button', { name: /copy/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  expect(state.requests).toEqual([{ request_id: expect.stringMatching(/^[\da-f-]{36}$/), code, replace_attempt_id: null }]);
  const captured = await page.evaluate(() => JSON.stringify({
    local: { ...localStorage }, session: { ...sessionStorage }, cookies: document.cookie,
    location: location.href,
    attributes: [...document.querySelectorAll('*')].flatMap(element => [...element.attributes].map(attribute => attribute.value)),
    clipboard: (window as Window & { fixtureClipboard?: string }).fixtureClipboard,
  }));
  expect(captured).not.toContain(code);
  expect(captured).not.toContain(groupedCode);
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(0);
  await page.goto(dashboard);
  await expect(page.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  expect(state.requests).toHaveLength(1);
});

for (const field of ['manifest_url', 'signature_url', 'gateway_version', 'minimum_version', 'synthetic_protocol'] as const) {
  test(`pairing holds Create until retry supplies ${field}`, async ({ context, page }) => {
    const state = await fixtures(context);
    state.missingReleaseField = field;
    await page.goto(dashboard);
    await expect(page.getByRole('alert').filter({ hasText: 'We could not load the current installation guide.' })).toBeVisible();
    const create = page.getByRole('button', { name: 'Create pairing code' });
    await expect(create).toBeDisabled();
    expect(state.requests).toHaveLength(0);
    state.missingReleaseField = null;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(create).toBeEnabled();
  });
}

for (const field of ['manifest_url', 'signature_url', 'install_guide_url'] as const) {
  test(`pairing blocks credentials and queries in ${field} until a successful retry`, async ({ context, page }) => {
    const state = await fixtures(context);
    const alert = page.getByRole('alert').filter({ hasText: 'We could not load the current installation guide.' });
    const create = page.getByRole('button', { name: 'Create pairing code' });
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    state.releaseOverride[field] = 'https://user:dummy@example.invalid/i';
    await page.goto(dashboard);
    await expect(alert).toBeVisible();
    await expect(create).toBeDisabled();
    state.releaseOverride[field] = 'https://example.invalid/i?token=sample';
    await retry.click();
    await expect(alert).toBeVisible();
    await expect(create).toBeDisabled();
    expect(state.requests).toHaveLength(0);
    delete state.releaseOverride[field];
    await retry.click();
    await expect(create).toBeEnabled();
  });
}

test('a tab opened before creation resumes the shared attempt without spending another creation', async ({ context, page }) => {
  const state = await fixtures(context, { preparation: false });
  const otherTab = await context.newPage();
  await Promise.all([page.goto(dashboard), otherTab.goto(dashboard)]);
  const otherCreate = otherTab.getByRole('button', { name: 'Create pairing code' });
  await expect(otherCreate).toBeEnabled();
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  const key = 'aim-gateway-pairing:' + gatewayId;
  const receipt = { request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id };
  expect(JSON.parse((await page.evaluate(key => localStorage.getItem(key), key))!)).toEqual(receipt);

  await otherCreate.click();
  await expect(otherTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  await expect(otherTab.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
  expect(state.reads).toContain(`/gateways/pairing-attempts/by-request/${receipt.request_id}`);
  expect(state.requests).toHaveLength(1);
  expect(JSON.parse((await page.evaluate(key => localStorage.getItem(key), key))!)).toEqual(receipt);

  await Promise.all([page.close(), otherTab.close()]);
  const freshTab = await context.newPage();
  await freshTab.goto(dashboard);
  await expect(freshTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  await freshTab.getByRole('button', { name: 'Cancel pairing code' }).click();
  await expect(freshTab.getByText(/You cancelled this pairing code/)).toBeVisible();
  expect(state.attempt.state).toBe('cancelled');
  expect(state.requests).toHaveLength(1);
  expect(await freshTab.evaluate(key => localStorage.getItem(key), key)).toBeNull();
});

const receiptKey = 'aim-gateway-pairing:' + gatewayId;

function watchForObsoleteCode(page: Page) {
  return page.addInitScript(code => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(code)) window.name = 'obsolete code revealed';
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, groupedCode);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('overlapping Creates share one POST even when recovery gets a 404 before it finishes', async ({ context, page }) => {
  const state = await fixtures(context);
  const post = deferred();
  state.beforeCreate = () => post.promise;
  const otherTab = await context.newPage();
  await Promise.all([page.goto(dashboard), otherTab.goto(dashboard)]);
  const create = (tab: typeof page) => tab.getByRole('button', { name: 'Create pairing code' });
  await expect(create(page)).toBeEnabled();
  await expect(create(otherTab)).toBeEnabled();

  const lockName = 'aim-gateway-pairing-receipt:' + gatewayId;
  await page.evaluate(name => new Promise<void>(held => {
    void navigator.locks.request(name, () => new Promise<void>(release => {
      window.addEventListener('release-test-lock', () => release(), { once: true });
      held();
    }));
  }), lockName);
  const queuedClaims = () => page.evaluate(async name =>
    (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length, lockName);
  const releaseLock = () => page.evaluate(() => window.dispatchEvent(new Event('release-test-lock')));

  try {
    await create(page).click();
    await expect.poll(queuedClaims).toBe(1);
    await create(otherTab).click();
    await expect.poll(queuedClaims).toBe(2);
    expect(state.requests).toHaveLength(0);

    const notFound = otherTab.waitForResponse(response =>
      new URL(response.url()).pathname.includes('/pairing-attempts/by-request/') && response.status() === 404);
    await releaseLock();
    const response = await notFound;
    await expect.poll(() => state.requests.length).toBe(1);
    const { request_id } = state.requests[0];
    const lookup = '/gateways/pairing-attempts/by-request/' + request_id;
    expect(new URL(response.url()).pathname).toContain(lookup);
    await expect.poll(() => state.reads.filter(path => path === lookup).length).toBeGreaterThanOrEqual(2);
    await expect(otherTab.getByText('Checking your previous pairing request…')).toBeVisible();
    await expect.poll(() => otherTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey))
      .toEqual({ request_id, pending_until: expect.any(Number) });
  } finally {
    post.resolve();
    await releaseLock();
  }

  await expect(page.getByRole('region', { name: 'Pairing code' })).toBeVisible();
  await expect(otherTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  const freshTab = await context.newPage();
  await freshTab.goto(dashboard);
  await expect(freshTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  expect(await freshTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey)).toEqual({
    request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id,
  });
  expect(state.requests).toHaveLength(1);
});

test('a slow Create keeps its claim beyond the original expiry through another tab’s 404', async ({ context, page }) => {
  const state = await fixtures(context);
  const post = deferred();
  state.beforeCreate = () => post.promise;
  const otherTab = await context.newPage();
  await Promise.all([page.clock.install(), otherTab.clock.install()]);
  await Promise.all([page.goto(dashboard), otherTab.goto(dashboard)]);
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey);
  try {
    await page.getByRole('button', { name: 'Create pairing code' }).click();
    await expect.poll(() => state.requests.length).toBe(1);
    const originalExpiry = (await saved()).pending_until;
    await page.clock.runFor(31_000);
    await expect.poll(async () => (await saved()).pending_until).toBeGreaterThan(originalExpiry + 1000);
    await otherTab.clock.setSystemTime(new Date(originalExpiry + 1000));

    const notFound = otherTab.waitForResponse(response =>
      response.url().endsWith('/by-request/' + state.requests[0].request_id) && response.status() === 404);
    await otherTab.getByRole('button', { name: 'Create pairing code' }).click();
    await notFound;
    await expect(otherTab.getByText('Checking your previous pairing request…')).toBeVisible();
    await expect(otherTab.getByRole('button', { name: 'Create pairing code' })).toBeDisabled();
  } finally {
    post.resolve();
  }

  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  await expect(otherTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  const freshTab = await context.newPage();
  await freshTab.goto(dashboard);
  await expect(freshTab.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  expect(await saved()).toEqual({ request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id });
  expect(state.requests).toHaveLength(1);
});

test('a Create keeps its expired claim without a heartbeat until the POST finishes', async ({ context, page }) => {
  const state = await fixtures(context);
  const post = deferred();
  state.beforeCreate = () => post.promise;
  const observer = await context.newPage();
  await Promise.all([page.goto(dashboard), observer.goto(dashboard)]);
  const saved = () => observer.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey);
  try {
    await page.getByRole('button', { name: 'Create pairing code' }).click();
    await expect.poll(() => state.requests.length).toBe(1);
    const receipt = await saved();
    await observer.evaluate(expiredAt => {
      Date.now = () => expiredAt;
    }, receipt.pending_until + 1000);

    await observer.getByRole('button', { name: 'Create pairing code' }).click();
    const lookup = '/gateways/pairing-attempts/by-request/' + receipt.request_id;
    await expect.poll(() => state.reads.filter(path => path === lookup).length).toBeGreaterThanOrEqual(2);
    await expect(observer.getByText('Checking your previous pairing request…')).toBeVisible();
    await expect(observer.getByRole('button', { name: 'Create pairing code' })).toBeDisabled();
    expect(await saved()).toEqual(receipt);
    expect(state.requests).toHaveLength(1);
  } finally {
    post.resolve();
  }
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  await expect(observer.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  await expect(observer.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
  expect(state.requests).toHaveLength(1);
});

test('tabs stop checking an abandoned claim after another tab clears it', async ({ context, page }) => {
  const state = await fixtures(context);
  const receipt = { request_id: randomUUID(), pending_until: Date.now() + 30_000 };
  await page.addInitScript(({ key, receipt }) => localStorage.setItem(key, JSON.stringify(receipt)),
    { key: receiptKey, receipt });
  await page.goto(dashboard);
  await expect.poll(() => state.reads).toContain('/gateways/pairing-attempts/by-request/' + receipt.request_id);
  await expect(page.getByText('Checking your previous pairing request…')).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.clock.setSystemTime(new Date(receipt.pending_until + 1000));
  await otherTab.goto(dashboard);
  for (const tab of [otherTab, page]) {
    const pairing = tab.getByRole('region', { name: 'Connect a gateway' });
    await expect(pairing.getByRole('alert')).toContainText('We could not find a saved pairing request.');
    await expect(pairing.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  }
  expect(await otherTab.evaluate(key => localStorage.getItem(key), receiptKey)).toBeNull();
  expect(state.requests).toHaveLength(0);
});

for (const lockFailure of ['unavailable', 'rejected'] as const) {
  test(`two tabs cannot Create when the cross-tab lock is ${lockFailure}`, async ({ context, page }) => {
    const state = await fixtures(context);
    await context.addInitScript(failure => {
      Object.defineProperty(navigator, 'locks', {
        value: failure === 'unavailable' ? undefined : {
          request: () => Promise.reject(new DOMException('Lock unavailable', 'SecurityError')),
        },
      });
    }, lockFailure);
    const otherTab = await context.newPage();
    const tabs = [page, otherTab];
    await Promise.all(tabs.map(tab => tab.goto(dashboard)));
    await Promise.all(tabs.map(tab => tab.getByRole('button', { name: 'Create pairing code' }).click()));
    for (const tab of tabs) {
      const pairing = tab.getByRole('region', { name: 'Connect a gateway' });
      await expect(pairing.getByRole('alert')).toContainText('could not share the pairing request across tabs');
      await expect(pairing.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
    }
    expect(state.requests).toHaveLength(0);
  });
}

for (const failure of ['rejected lock', 'failed storage removal'] as const) {
  test(`an expired receipt reports a ${failure} and can be cleared on retry`, async ({ context, page }) => {
    const state = await fixtures(context);
    const receipt = { request_id: randomUUID(), pending_until: Date.now() - 1000 };
    await page.addInitScript(({ failure, key, lockName, receipt }) => {
      localStorage.setItem(key, JSON.stringify(receipt));
      const removeItem = Storage.prototype.removeItem;
      if (failure === 'rejected lock') {
        const locks = navigator.locks;
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: {
            request: (name: string, ...args: unknown[]) => name === lockName
              ? Promise.reject(new DOMException('Lock unavailable', 'SecurityError'))
              : Reflect.apply(locks.request, locks, [name, ...args]),
          },
        });
      } else {
        Storage.prototype.removeItem = function (name) {
          if (this === localStorage && name === key) throw new DOMException('Storage unavailable', 'SecurityError');
          removeItem.call(this, name);
        };
      }
      window.addEventListener('restore-test-coordination', () => {
        Reflect.deleteProperty(navigator, 'locks');
        Storage.prototype.removeItem = removeItem;
      }, { once: true });
    }, { failure, key: receiptKey, lockName: 'aim-gateway-pairing-receipt:' + gatewayId, receipt });
    await page.goto(dashboard);
    const pairing = page.getByRole('region', { name: 'Connect a gateway' });
    await expect(pairing.getByRole('alert')).toContainText('could not share the pairing request across tabs');
    expect(await page.evaluate(key => localStorage.getItem(key), receiptKey)).toBe(JSON.stringify(receipt));
    expect(state.requests).toHaveLength(0);

    await page.evaluate(() => window.dispatchEvent(new Event('restore-test-coordination')));
    await pairing.getByRole('button', { name: 'Retry status check' }).click();
    await expect(pairing.getByRole('alert')).toContainText('We could not find a saved pairing request.');
    expect(await page.evaluate(key => localStorage.getItem(key), receiptKey)).toBeNull();
    await pairing.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
    expect(state.requests).toHaveLength(1);
  });
}

test('an unreadable recovery receipt can be cleared by retrying the status check', async ({ context, page }) => {
  const state = await fixtures(context);
  const receipt = { request_id: randomUUID(), pending_until: Date.now() - 1000 };
  await page.addInitScript(({ key, receipt }) => {
    localStorage.setItem(key, JSON.stringify(receipt));
    const getItem = Storage.prototype.getItem;
    let receiptReads = 0;
    Storage.prototype.getItem = function (name) {
      if (this === localStorage && name === key && ++receiptReads > 1) {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
      return getItem.call(this, name);
    };
    window.addEventListener('restore-test-storage', () => { Storage.prototype.getItem = getItem; }, { once: true });
  }, { key: receiptKey, receipt });
  await page.goto(dashboard);
  const pairing = page.getByRole('region', { name: 'Connect a gateway' });
  await expect(pairing.getByRole('alert')).toContainText('could not share the pairing request across tabs');
  expect(state.reads).not.toContain('/gateways/pairing-attempts/by-request/' + receipt.request_id);
  expect(state.requests).toHaveLength(0);

  await page.evaluate(() => window.dispatchEvent(new Event('restore-test-storage')));
  expect(await page.evaluate(key => localStorage.getItem(key), receiptKey)).toBe(JSON.stringify(receipt));
  await pairing.getByRole('button', { name: 'Retry status check' }).click();
  await expect(pairing.getByRole('alert')).toContainText('We could not find a saved pairing request.');
  expect(await page.evaluate(key => localStorage.getItem(key), receiptKey)).toBeNull();
  expect(state.requests).toHaveLength(0);
});

for (const writeFailure of ['throws', 'drops the write'] as const) {
  test(`Create requires storage readback when setItem ${writeFailure}`, async ({ context, page }) => {
    const state = await fixtures(context);
    await page.addInitScript(({ failure, key }) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) {
          if (failure === 'throws') throw new DOMException('Storage unavailable', 'QuotaExceededError');
          return;
        }
        return setItem.call(this, name, value);
      };
      window.addEventListener('restore-test-storage', () => { Storage.prototype.setItem = setItem; }, { once: true });
    }, { failure: writeFailure, key: receiptKey });
    await page.goto(dashboard);
    const pairing = page.getByRole('region', { name: 'Connect a gateway' });
    await pairing.getByRole('button', { name: 'Create pairing code' }).click();
    await expect(pairing.getByRole('alert')).toContainText('Allow site storage and retry');
    expect(state.requests).toHaveLength(0);
    await page.evaluate(() => window.dispatchEvent(new Event('restore-test-storage')));
    await pairing.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
    expect(state.requests).toHaveLength(1);
  });
}

test('a delayed Create response never reveals a code cancelled in another tab', async ({ context, page }) => {
  const state = await fixtures(context);
  const createResponse = deferred();
  const createCommitted = deferred();
  const cancelResponse = deferred();
  const cancelCommitted = deferred();
  state.afterCreate = () => {
    createCommitted.resolve();
    return createResponse.promise;
  };
  state.afterCancel = () => {
    cancelCommitted.resolve();
    return cancelResponse.promise;
  };
  await watchForObsoleteCode(page);
  await page.goto(dashboard);
  const otherTab = await context.newPage();
  try {
    await page.getByRole('button', { name: 'Create pairing code' }).click();
    await createCommitted.promise;
    await otherTab.goto(dashboard);
    await otherTab.getByRole('button', { name: 'Cancel pairing code' }).click();
    await cancelCommitted.promise;
    expect(await otherTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey))
      .toMatchObject({ request_id: state.attempt.request_id, cancelling: expect.any(String) });

    createResponse.resolve();
    await expect(page.getByText(/You cancelled this pairing code/)).toBeVisible();
    await expect(otherTab.getByRole('button', { name: 'Cancel pairing code' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
    expect(await page.evaluate(() => window.name)).toBe('');
  } finally {
    createResponse.resolve();
    cancelResponse.resolve();
  }
  await expect(otherTab.getByText(/You cancelled this pairing code/)).toBeVisible();
  expect(await otherTab.evaluate(key => localStorage.getItem(key), receiptKey)).toBeNull();
  expect(await page.evaluate(() => window.name)).toBe('');
  expect(state.requests).toHaveLength(1);
});

test('a failed Cancel allows another attempt but suppresses a delayed Create reveal', async ({ context, page }) => {
  const state = await fixtures(context);
  const createResponse = deferred();
  const createCommitted = deferred();
  state.afterCreate = () => {
    createCommitted.resolve();
    return createResponse.promise;
  };
  await watchForObsoleteCode(page);
  const otherTab = await context.newPage();
  await page.goto(dashboard);
  const pairing = otherTab.getByRole('region', { name: 'Connect a gateway' });
  const cancel = pairing.getByRole('button', { name: 'Cancel pairing code' });
  try {
    await page.getByRole('button', { name: 'Create pairing code' }).click();
    await createCommitted.promise;
    await otherTab.goto(dashboard);
    state.cancelFails = true;
    await cancel.click();
    await expect(pairing.getByRole('alert')).toContainText('We could not confirm cancellation.');
    const receipt = () => otherTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey);
    expect(await receipt()).toMatchObject({ cancelling: expect.any(String) });
    await expect(cancel).toBeEnabled();
    const reconciledReceipt = await receipt();

    createResponse.resolve();
    await expect(page.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
    await expect(page.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
    expect(await page.evaluate(() => window.name)).toBe('');
    expect(reconciledReceipt).toEqual({
      request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id, reveal_suppressed: true,
    });

    state.cancelFails = false;
    await cancel.click();
    await expect(otherTab.getByText(/You cancelled this pairing code/)).toBeVisible();
    expect(state.requests).toHaveLength(1);
  } finally {
    createResponse.resolve();
  }
});

for (const claim of ['expired', 'locked', 'superseded'] as const) {
  test(`pairing recovery handles the ${claim} replacement claim`, async ({ context, page }) => {
    const state = await fixtures(context);
    state.attempt.request_id = randomUUID();
    const receipt = {
      request_id: randomUUID(), attempt_id: state.attempt.attempt_id, pending_until: Date.now() - 1000,
    };
    const newer = { request_id: randomUUID(), pending_until: Date.now() + 30_000 };
    await page.addInitScript(({ key, receipt }) => localStorage.setItem(key, JSON.stringify(receipt)),
      { key: receiptKey, receipt });

    const readStarted = deferred();
    const statusReply = deferred();
    await page.route(`**/api/v1/gateways/pairing-attempts/${receipt.attempt_id}`, async route => {
      readStarted.resolve();
      await statusReply.promise;
      await route.fallback();
    });

    try {
      await page.goto(dashboard);
      const gatewayList = page.getByRole('region', { name: 'Your gateways' });
      await expect(gatewayList.getByRole('link', { name: 'Existing gateway' })).toBeVisible();
      const initialGatewayReads = state.gatewayListReads;
      await readStarted.promise;
      expect(state.reads).toContain('/gateways/pairing-attempts/by-request/' + receipt.request_id);
      if (claim === 'locked') {
        await page.evaluate(lockName => new Promise<void>(ready => {
          void navigator.locks.request(lockName, () => new Promise<void>(release => {
            window.addEventListener('release-test-lock', () => release(), { once: true });
            ready();
          }));
        }), `aim-gateway-pairing-receipt:${gatewayId}:create:${receipt.request_id}`);
      } else if (claim === 'superseded') {
        await page.evaluate(({ key, newer }) => localStorage.setItem(key, JSON.stringify(newer)),
          { key: receiptKey, newer });
      }

      state.attempt.state = 'paired';
      state.attempt.gateway_id = gatewayId;
      statusReply.resolve();
      await expect(page.getByText(/Your gateway connected/)).toBeVisible();
      await expect(gatewayList.getByRole('link', { name: 'Connected gateway' })).toBeVisible();
      expect(state.gatewayListReads).toBe(initialGatewayReads + 1);
      expect(state.requests).toHaveLength(0);

      const saved = await page.evaluate(({ key, lockName }) =>
        navigator.locks.request(lockName, () => localStorage.getItem(key)),
      { key: receiptKey, lockName: 'aim-gateway-pairing-receipt:' + gatewayId });
      if (claim === 'expired') {
        expect(saved).toBeNull();
        await page.getByRole('button', { name: 'Create pairing code' }).click();
        await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
        expect(state.requests).toHaveLength(1);
      } else {
        expect(saved).toBe(JSON.stringify(claim === 'locked' ? receipt : newer));
      }
    } finally {
      statusReply.resolve();
      if (claim === 'locked') await page.evaluate(() => window.dispatchEvent(new Event('release-test-lock')));
    }
  });
}

test('a receipt read failure hides the code while status polling can still confirm pairing', async ({ context, page }) => {
  const state = await fixtures(context);
  await page.clock.install();
  await page.goto(dashboard);
  const gatewayList = page.getByRole('region', { name: 'Your gateways' });
  await expect(gatewayList.getByRole('link', { name: 'Existing gateway' })).toBeVisible();
  const initialGatewayReads = state.gatewayListReads;
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const reveal = page.getByRole('region', { name: 'Pairing code' });
  await expect(reveal.getByText(groupedCode, { exact: true })).toBeVisible();
  expect(state.requests).toHaveLength(1);
  const statusPath = `/gateways/pairing-attempts/${state.attempt.attempt_id}`;

  const statusReply = deferred();
  const waitingAttempt = { ...state.attempt };
  await page.route(`**/api/v1${statusPath}`, async route => {
    await statusReply.promise;
    await route.fulfill({ json: waitingAttempt });
  }, { times: 1 });
  try {
    await page.evaluate(key => {
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (name) {
        if (this === localStorage && name === key) throw new DOMException('Storage unavailable', 'SecurityError');
        return getItem.call(this, name);
      };
    }, receiptKey);
    await page.clock.fastForward(2_000);
    await expect(reveal).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry status check' })).toBeVisible();
    expect(state.gatewayListReads).toBe(initialGatewayReads);

    state.attempt.state = 'paired';
    state.attempt.gateway_id = gatewayId;
    statusReply.resolve();
    await expect(page.getByText(/Your gateway connected/)).toBeVisible();
    await expect(gatewayList.getByRole('link', { name: 'Connected gateway' })).toBeVisible();
    expect(state.reads).toContain(statusPath);
    await page.clock.fastForward(10_000);
    expect(state.gatewayListReads).toBe(initialGatewayReads + 1);
    expect(state.requests).toHaveLength(1);
  } finally {
    statusReply.resolve();
  }
});

test('a confirmed pairing removes the visible code and refreshes gateways once if receipt cleanup fails', async ({ context, page }) => {
  const state = await fixtures(context);
  await page.clock.install();
  await page.goto(dashboard);
  const gatewayList = page.getByRole('region', { name: 'Your gateways' });
  await expect(gatewayList.getByRole('link', { name: 'Existing gateway' })).toBeVisible();
  const initialGatewayReads = state.gatewayListReads;
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const reveal = page.getByRole('region', { name: 'Pairing code' });
  await expect(reveal.getByText(groupedCode, { exact: true })).toBeVisible();

  await page.evaluate(key => {
    const removeItem = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (name) {
      if (this === localStorage && name === key) {
        sessionStorage.setItem('test-receipt-removal', 'attempted');
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
      removeItem.call(this, name);
    };
  }, receiptKey);
  state.attempt.state = 'paired';
  state.attempt.gateway_id = gatewayId;
  await page.clock.fastForward(2_000);
  await expect(page.getByText(/Your gateway connected/)).toBeVisible();
  await expect(reveal).toHaveCount(0);
  await expect(gatewayList.getByRole('link', { name: 'Connected gateway' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-receipt-removal'))).toBe('attempted');
  expect(await page.evaluate(key => localStorage.getItem(key), receiptKey)).not.toBeNull();
  await page.clock.fastForward(10_000);
  expect(state.gatewayListReads).toBe(initialGatewayReads + 1);
});

test('a stale lookup cannot remove a replacement receipt while its POST is pending', async ({ context, page }) => {
  const state = await fixtures(context);
  state.attempt.request_id = randomUUID();
  const previous = { request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id };
  await context.addInitScript(({ key, receipt }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(receipt));
  }, { key: receiptKey, receipt: previous });
  const staleTab = await context.newPage();
  await staleTab.goto(dashboard);
  const replace = (tab: typeof page) => tab.getByRole('button', { name: 'Replace pairing code' });
  await expect(replace(staleTab)).toBeEnabled();

  const staleRead = deferred();
  const staleReadStarted = deferred();
  state.staleAttemptRead = () => {
    staleReadStarted.resolve();
    return staleRead.promise;
  };
  const post = deferred();
  state.beforeCreate = () => post.promise;
  try {
    await staleReadStarted.promise;
    await page.goto(dashboard);
    await replace(page).click();
    await expect.poll(() => state.requests.length).toBe(1);
    const { request_id } = state.requests[0];

    staleRead.resolve();
    await expect(staleTab.getByText('Checking your previous pairing request…')).toBeVisible();
    await expect.poll(() => state.reads).toContain('/gateways/pairing-attempts/by-request/' + request_id);
    expect(await staleTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey)).toEqual({
      request_id, attempt_id: previous.attempt_id, pending_until: expect.any(Number),
    });
  } finally {
    staleRead.resolve();
    post.resolve();
  }

  await expect(page.getByRole('region', { name: 'Pairing code' })).toBeVisible();
  await expect(replace(staleTab)).toBeEnabled();
  expect(await staleTab.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), receiptKey)).toEqual({
    request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id,
  });
  expect(state.requests).toEqual([{ request_id: state.attempt.request_id, replace_attempt_id: previous.attempt_id, code }]);
});

test('a new tab recovers the attempt with preparation disabled and replaces it on request', async ({ context, page }) => {
  const state = await fixtures(context);
  await page.goto(dashboard);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  const first = state.attempt.attempt_id;
  const secondTab = await context.newPage();
  await secondTab.goto(dashboard);
  await expect(secondTab.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
  await secondTab.getByRole('button', { name: 'Replace pairing code' }).click();
  await expect(secondTab.getByText(groupedCode, { exact: true })).toBeVisible();
  expect(state.requests[1].replace_attempt_id).toBe(first);
});

test('pairing-resume uses the request lookup after a lost response and requires a click to replace', async ({ context, page }) => {
  const state = await fixtures(context);
  state.loseCreateResponse = true;
  await page.goto(dashboard);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  const first = state.attempt.attempt_id;
  expect(state.reads).toContain(`/gateways/pairing-attempts/by-request/${state.attempt.request_id}`);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Replace pairing code' })).toBeEnabled();
  await expect.poll(() => state.reads).toContain(`/gateways/pairing-attempts/${first}`);
  expect(state.requests).toHaveLength(1);
  await expect(page.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
  state.loseCreateResponse = false;
  await page.getByRole('button', { name: 'Replace pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  expect(state.requests[1].replace_attempt_id).toBe(first);
  state.attempt.state = 'paired';
  state.attempt.gateway_id = gatewayId;
  await expect(page.getByRole('link', { name: 'Open gateway', exact: true })).toBeVisible();
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(0);
});

test('pairing-resume disables creation until capabilities load and handles closure after an open read', async ({ context, page }) => {
  const state = await fixtures(context);
  state.capabilityFails = true;
  await page.goto(dashboard);
  const pairing = page.getByRole('region', { name: 'Connect a gateway' });
  await expect(pairing.getByRole('alert')).toContainText('Retry before creating');
  await expect(pairing.getByRole('button', { name: 'Create pairing code' })).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Existing gateway' })).toBeVisible();
  state.capabilityFails = false;
  await pairing.getByRole('button', { name: 'Retry' }).click();
  await pairing.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  state.creationCloses = true;
  state.mode = 'closed';
  await pairing.getByRole('button', { name: 'Replace pairing code' }).click();
  await expect(pairing.getByText(paused)).toBeVisible();
  await expect(pairing.getByRole('button', { name: 'Create pairing code' })).toBeDisabled();
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(0);
  await expect.poll(() => state.reads.filter(path => path.endsWith('pairing-capabilities'))).toHaveLength(3);
  await expect(page.getByRole('link', { name: 'Existing gateway' })).toBeVisible();
  await expect(pairing.getByText('A pairing code is still active.', { exact: true })).toBeVisible();
  await pairing.getByRole('button', { name: 'Cancel pairing code' }).click();
  await expect(pairing.getByText(/You cancelled this pairing code/)).toBeVisible();
  await expect(pairing.getByText(/Create a new code when your IT team is ready/)).toHaveCount(0);
  expect(state.attempt.state).toBe('cancelled');
});

for (const outcome of ['cancel', 'connect'] as const) {
  test(`first load during closure recovers a saved attempt and can ${outcome}`, async ({ context, page }) => {
    const state = await fixtures(context, { mode: 'closed' });
    state.attempt.request_id = randomUUID();
    await page.addInitScript(({ owner, receipt }) => {
      localStorage.setItem('aim-gateway-pairing:' + owner, JSON.stringify(receipt));
    }, { owner: gatewayId, receipt: { request_id: state.attempt.request_id, attempt_id: state.attempt.attempt_id } });
    await page.goto(dashboard);
    const pairing = page.getByRole('region', { name: 'Connect a gateway' });
    await expect(pairing.getByText(paused)).toBeVisible();
    await expect(pairing.getByRole('button', { name: 'Create pairing code' })).toBeDisabled();
    await expect(pairing.getByText('A pairing code is still active.', { exact: true })).toBeVisible();
    await expect(pairing.getByRole('region', { name: 'Pairing code' })).toHaveCount(0);
    expect(state.reads).toContain(`/gateways/pairing-attempts/by-request/${state.attempt.request_id}`);
    const cancel = pairing.getByRole('button', { name: 'Cancel pairing code' });
    await expect(cancel).toBeEnabled();
    if (outcome === 'cancel') {
      await cancel.click();
      await expect(pairing.getByText(/You cancelled this pairing code/)).toBeVisible();
      expect(state.attempt.state).toBe('cancelled');
    } else {
      state.attempt.state = 'paired';
      state.attempt.gateway_id = gatewayId;
      await expect(pairing.getByText(/Your gateway connected/)).toBeVisible();
      await expect(page.getByRole('region', { name: 'Your gateways' }).getByRole('link', { name: 'Connected gateway' })).toBeVisible();
      await expect(pairing.getByRole('link', { name: 'Open gateway' })).toBeVisible();
    }
    expect(state.requests).toHaveLength(0);
  });
}

test('legacy pairing can create even when preparation cannot load a release', async ({ context, page }) => {
  const state = await fixtures(context, { mode: 'legacy', preparation: true });
  state.missingReleaseField = 'install_guide_url';
  await page.goto(dashboard);
  await expect(page.getByText(/We could not load the current installation guide/)).toBeVisible();
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByRole('region', { name: 'Pairing code' })).toBeVisible();
  expect(state.legacyCreates).toBe(1);
});

test('pairing-resume keeps the exact legacy install text and refreshes after retirement', async ({ context, page }) => {
  const state = await fixtures(context, { mode: 'legacy' });
  await page.goto(dashboard);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const reveal = page.getByRole('region', { name: 'Pairing code' });
  await expect(reveal.locator('pre')).toBeHidden();
  const copy = reveal.getByRole('button', { name: 'Copy', exact: true });
  await expect(copy).toBeHidden();
  await reveal.getByText('Technical details for your IT team').click();
  expect(await reveal.locator('pre').textContent()).toBe(legacySetup);
  await copy.click();
  expect(await page.evaluate(() => (window as Window & { fixtureClipboard?: string }).fixtureClipboard)).toBe(legacySetup);
  state.retired = true;
  state.mode = 'new';
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await page.getByRole('button', { name: 'Refresh pairing options' }).click();
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  expect(state.legacyCreates).toBe(2);
  expect(state.requests).toHaveLength(1);
  await expect(page.getByRole('heading', { name: 'Prepare your gateway' })).toHaveCount(0);
});

test('pairing-resume shows the server reset and holds retry after a rate limit', async ({ context, page }) => {
  const state = await fixtures(context);
  state.rateLimit = true;
  await page.goto(dashboard);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const reset = await page.evaluate(() => new Date('2026-03-19T13:01:00Z').toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'short',
  }));
  const pairing = page.getByRole('region', { name: 'Connect a gateway' });
  await expect(pairing.getByRole('alert')).toContainText(`Retry at ${reset}`);
  await expect(pairing.getByRole('button', { name: 'Retry' })).toBeDisabled();
  expect(state.requests).toHaveLength(1);
});

test('pairing-resume clears the reveal after expiry and cancellation without minting another code', async ({ context, page }) => {
  const state = await fixtures(context);
  const normalExpiry = state.attempt.expires_at;
  state.attempt.expires_at = new Date(Date.parse(state.attempt.server_time) + 1_500).toISOString();
  await page.goto(dashboard);
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(0);
  state.attempt.state = 'expired';
  await expect(page.getByText('This pairing code expired.', { exact: false })).toBeVisible();
  expect(state.requests).toHaveLength(1);
  state.attempt.expires_at = normalExpiry;
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel pairing code' }).click();
  await expect(page.getByText(groupedCode, { exact: true })).toHaveCount(0);
  await expect(page.getByText('You cancelled this pairing code.', { exact: false })).toBeVisible();
  expect(state.requests).toHaveLength(2);
});
