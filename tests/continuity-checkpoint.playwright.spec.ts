import { expect, test, type BrowserContext } from '@playwright/test';
import { build } from 'esbuild';
import type * as Product from '../lib/continuity/checkpoint';

declare global {
  interface Window {
    continuity: typeof Product;
  }
}

const origin = 'https://continuity.test';
const startedAt = 18_000_000;
const end = startedAt + 3_600_000;
const scopes: Product.FlowScope[] = [{
  kind: 'listing', resourceId: 'listing-id', destination: '/listings/synthetic-listing',
  flowId: 'listing-flow', visitId: 'synthetic-visit', generation: 'generation',
}, {
  kind: 'respond', resourceId: '12345678-1234-1234-1234-123456789abc',
  destination: '/requests/12345678-1234-1234-1234-123456789abc',
  flowId: 'respond-flow', visitId: 'synthetic-visit', generation: 'generation',
}];

let script: string;

test.beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: "export * from './lib/continuity/checkpoint';", resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', globalName: 'continuity', platform: 'browser',
  });
  script = bundle.outputFiles[0].text;
});

async function serveFixture(context: BrowserContext) {
  await context.route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    return pathname === '/checkpoint.js'
      ? route.fulfill({ contentType: 'text/javascript', body: script })
      : route.fulfill({ contentType: 'text/html', body: '<!doctype html><script src="/checkpoint.js"></script>' });
  });
}

test('immediate same-tab reload restores both journeys at supported capacity until the original deadline', async ({ browser, context, page }) => {
  await serveFixture(context);
  await page.goto(origin);
  const brands = await page.evaluate(() => (navigator as Navigator & {
    userAgentData?: { brands: { brand: string; version: string }[] };
  }).userAgentData?.brands);
  expect(brands).toContainEqual({ brand: 'Google Chrome', version: browser.version().split('.')[0] });
  console.log(`Google Chrome ${browser.version()}`);

  // The runner supplies a synthetic external grant to each new document.
  const secrets = [
    { credential: 'a7'.repeat(32), keyByte: 77 },
    { credential: 'b6'.repeat(32), keyByte: 55 },
  ];
  const navigation = page.waitForEvent('framenavigated');
  const expected = await page.evaluate(({ scopes, secrets, startedAt, end }) => {
    const snapshots = [];
    for (const [i, scope] of scopes.entries()) {
      const { credential, keyByte } = secrets[i];
      const result = window.continuity.openCheckpoint({
        storage: sessionStorage,
        scope,
        now: () => end - 1,
        authorization: () => ({
          status: 'active', scope, credential, accountId: null, sessionGeneration: 'session',
          startedAt, expiresAt: end, minimumRevision: 0,
        }),
      }, 'start', credential, new Uint8Array(32).fill(keyByte));
      if (result.status !== 'ready') throw new Error(result.status);
      const cp = result.checkpoint;
      if (scope.kind === 'listing') {
        for (let ordinal = 1; ordinal <= 20; ordinal++) {
          const edit = cp.accept({ type: 'edit-question', question: `${ordinal}:${'💬'.repeat(3997)}` });
          const begin = cp.accept({ type: 'begin-turn' });
          const finish = cp.accept({
            type: 'finish-turn', ordinal, result: { kind: 'answered', answer: `${ordinal}:${'📚'.repeat(4096)}` },
          });
          if ([edit, begin, finish].some(event => event.status !== 'accepted')) throw new Error('Listing checkpoint failed');
        }
      }
      if (scope.kind === 'listing') {
        const accepted = cp.accept({ type: 'edit-question', question: 'Latest unsent listing draft 🧪' });
        if (accepted.status !== 'accepted') throw new Error(accepted.status);
        snapshots.push(accepted.snapshot);
      } else {
        const draft = { proposal: '', proposedPrice: '0.', timeline: '到'.repeat(100), open: true };
        const overhead = new TextEncoder().encode(JSON.stringify({
          kind: 'respond', revision: 1, draftRevision: 1, draft,
        })).byteLength;
        draft.proposal = 'x'.repeat(window.continuity.MAX_CHECKPOINT_BYTES - overhead);
        const accepted = cp.accept({ type: 'edit-response', draft });
        if (accepted.status !== 'accepted') throw new Error(accepted.status);
        const before = JSON.stringify({ ...sessionStorage });
        const overflow = cp.accept({ type: 'edit-response', draft: { ...draft, timeline: draft.timeline + 'x' } });
        if (overflow.status !== 'capacity' || JSON.stringify({ ...sessionStorage }) !== before) {
          throw new Error('Overflow changed the accepted checkpoint');
        }
        snapshots.push(accepted.snapshot);
      }
    }
    // Schedule replacement in the same JavaScript task as the last accepted edit.
    location.reload();
    return snapshots;
  }, { scopes, secrets, startedAt, end });
  await navigation;
  await page.waitForLoadState('load');

  const result = await page.evaluate(({ scopes, secrets, startedAt, end }) => {
    let now = end - 1;
    let authorization: 'active' | 'unavailable' | 'throws' = 'active';
    const before = JSON.stringify({ ...sessionStorage });
    const restore = (index: number) => {
      const scope = scopes[index];
      const { credential, keyByte } = secrets[index];
      return window.continuity.openCheckpoint({
        storage: sessionStorage,
        scope,
        now: () => now,
        authorization: () => {
          if (authorization === 'throws') throw new Error('Synthetic revalidation error');
          if (authorization === 'unavailable') return { status: 'unavailable' };
          return {
            status: 'active', scope, credential, accountId: null, sessionGeneration: 'session',
            startedAt, expiresAt: end + 100_000, minimumRevision: 0,
          };
        },
      }, 'restore', credential, new Uint8Array(32).fill(keyByte));
    };
    const live = scopes.map((_, i) => {
      const result = restore(i);
      if (result.status !== 'ready') throw new Error(result.status);
      return result.checkpoint;
    });
    const active = live.map(cp => cp.read());
    const unchanged = before === JSON.stringify({ ...sessionStorage });
    authorization = 'unavailable';
    const unavailable = live.map(cp => cp.read());
    authorization = 'active';
    now = end;
    const atDeadline = scopes.map((_, i) => restore(i).status);
    authorization = 'unavailable';
    const withheld = live.map(cp => cp.read());
    now++;
    authorization = 'throws';
    const thrown = live.map(cp => cp.read());
    authorization = 'active';
    const afterDeadline = scopes.map((_, i) => restore(i).status);
    return {
      active, atDeadline, afterDeadline, unchanged, unavailable, withheld, thrown, expired: live.map(cp => cp.read()),
      remaining: sessionStorage.length,
      privateTextFound: /Latest unsent|💬|📚|到/.test(before),
    };
  }, { scopes, secrets, startedAt, end });
  expect(result.active).toEqual(expected.map(snapshot => ({ status: 'active', snapshot, automaticSend: 'disarmed' })));
  expect(result.unchanged).toBe(true);
  expect(result.privateTextFound).toBe(false);
  expect(result.atDeadline).toEqual(['expired', 'expired']);
  expect(result.afterDeadline).toEqual(['expired', 'expired']);
  expect(result.unavailable).toEqual(scopes.map(() => ({ status: 'unavailable' })));
  expect(result.withheld).toEqual(scopes.map(() => ({ status: 'expired', cleanupPending: false })));
  expect(result.thrown).toEqual(result.withheld);
  expect(result.expired).toEqual(expected.map(({ draft }) => ({ status: 'expired', unsentDraft: draft, cleanupPending: false })));
  expect(result.remaining).toBe(0);
});

test('terminal completion survives immediate document replacement and a pending turn restores interrupted', async ({ context, page }) => {
  await serveFixture(context);
  const scope = scopes[0];
  const fixture = { scope, credential: 'c9'.repeat(32), startedAt, end };
  for (const terminal of [false, true]) {
    const flow = { ...fixture, scope: { ...scope, flowId: `listing-${terminal}` } };
    await page.goto(origin);
    const navigation = page.waitForEvent('framenavigated');
    await page.evaluate(({ scope, credential, startedAt, end, terminal }) => {
      const result = window.continuity.openCheckpoint({
        storage: sessionStorage, scope, now: () => startedAt + 1,
        authorization: () => ({
          status: 'active', scope, credential, startedAt, expiresAt: end, accountId: null,
          sessionGeneration: 'session', minimumRevision: 0,
        }),
      }, 'start', credential, new Uint8Array(32).fill(17));
      if (result.status !== 'ready') throw new Error(result.status);
      const cp = result.checkpoint;
      const edit = cp.accept({ type: 'edit-question', question: '保留这条问题' });
      const begin = cp.accept({ type: 'begin-turn' });
      if (edit.status !== 'accepted' || begin.status !== 'accepted') throw new Error('Question checkpoint failed');
      if (terminal) {
        const finish = cp.accept({ type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: '完成' } });
        if (finish.status !== 'accepted') throw new Error(finish.status);
      }
      location.reload();
    }, { ...flow, terminal });
    await navigation;
    await page.waitForLoadState('load');
    const { restored, recovery } = await page.evaluate(({ scope, credential, startedAt, end }) => {
      const result = window.continuity.openCheckpoint({
        storage: sessionStorage, scope, now: () => startedAt + 1,
        authorization: () => ({
          status: 'active', scope, credential, startedAt, expiresAt: end, accountId: null,
          sessionGeneration: 'session', minimumRevision: 0,
        }),
      }, 'restore', credential, new Uint8Array(32).fill(17));
      if (result.status !== 'ready') throw new Error(result.status);
      return {
        restored: result.checkpoint.read(),
        recovery: result.checkpoint.accept({ type: 'recover-question', ordinal: 1, draftRevision: 2 }),
      };
    }, flow);
    expect(restored).toEqual({
      status: 'active', automaticSend: 'disarmed',
      snapshot: {
        kind: 'listing', accountId: null, revision: terminal ? 3 : 2, draftRevision: 2, draft: { question: '' },
        turns: [{
          ordinal: 1, question: '保留这条问题', origin: { draftRevision: 1 },
          result: terminal ? { kind: 'answered', answer: '完成' } : { kind: 'interrupted' },
        }],
      },
    });
    expect(recovery).toMatchObject(terminal
      ? { status: 'invalid-transition' }
      : { status: 'accepted', snapshot: { draftRevision: 3, draft: { question: '保留这条问题' } } });
  }
});

test('a document reloaded at or after the deadline cannot open either checkpoint', async ({ context, page }) => {
  await serveFixture(context);
  await page.goto(origin);
  const grantArgs = { scopes, startedAt, end, credential: '9a'.repeat(32) };
  await page.evaluate(({ scopes, startedAt, end, credential }) => {
    for (const [i, scope] of scopes.entries()) {
      const result = window.continuity.openCheckpoint({
        storage: sessionStorage, scope, now: () => end - 1,
        authorization: () => ({
          status: 'active', scope, credential, startedAt, expiresAt: end, accountId: null,
          sessionGeneration: 'session', minimumRevision: 0,
        }),
      }, 'start', credential, new Uint8Array(32).fill(i + 11));
      if (result.status !== 'ready') throw new Error(result.status);
      const accepted = result.checkpoint.accept(scope.kind === 'listing'
        ? { type: 'edit-question', question: 'Private listing draft' }
        : { type: 'edit-response', draft: { proposal: 'Private proposal', proposedPrice: '-', timeline: '', open: true } });
      if (accepted.status !== 'accepted') throw new Error(accepted.status);
    }
  }, grantArgs);
  for (const now of [end, end + 1]) {
    await page.reload();
    const results = await page.evaluate(({ scopes, startedAt, end, credential, now }) => scopes.map((scope, i) => {
      const selection = window.continuity.readRestoreCredential(sessionStorage, scope);
      if (selection.status !== 'found') throw new Error(selection.status);
      return window.continuity.openCheckpoint({
        storage: sessionStorage, scope, now: () => now,
        authorization: () => ({
          status: 'active', scope, credential, startedAt, expiresAt: end + 10_000, accountId: null,
          sessionGeneration: 'session', minimumRevision: 0,
        }),
      }, 'restore', selection.credential, new Uint8Array(32).fill(i + 11)).status;
    }), { ...grantArgs, now });
    expect(results).toEqual(['expired', 'expired']);
  }
});
