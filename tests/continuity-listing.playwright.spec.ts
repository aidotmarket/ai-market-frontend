import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

test.use({ ignoreHTTPSErrors: true });

const marker = 'ai-market:listing-visit-bootstrap:v1';
const listingId = '01234567-aaaa-bbbb-cccc-0123456789ab';
const destination = '/listings/alpha';
const answer = 'Verified schema answer.';
const question = 'What fields are included?';

async function listen(server: Server, offset: number) {
  const port = process.env.KD_BRIDGE_PORT_BASE ? Number(process.env.KD_BRIDGE_PORT_BASE) + offset : 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  return `https://127.0.0.1:${address.port}`;
}

test('listing questions survive a dropped visit and a legacy pending marker over HTTPS', async ({ page }) => {
  const directory = mkdtempSync(join(process.env.KD_BRIDGE_JOB_SCRATCH ?? tmpdir(), 'listing-'));
  const key = join(directory, 'key.pem');
  const cert = join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(directory, { recursive: true });

  let breakVisit = false;
  let script = '';
  const requests: string[] = [];
  const startedAt = Date.now() - 1000;
  const authorization = {
    status: 'active', accountId: null, credential: 'ab'.repeat(32), sessionGeneration: '1',
    startedAt, expiresAt: startedAt + 3_600_000, minimumRevision: 0,
    scope: { kind: 'listing', visitId: 'cd'.repeat(32), generation: '1',
      flowId: '01234567-abcd-4abc-8abc-0123456789ab', resourceId: listingId, destination },
  };
  const site = createServer(tls, (req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
    else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><div id="root"></div><script src="/app.js"></script>');
  });
  const origin = await listen(site, 6);
  const api = createServer(tls, async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Listing-Flow-Grant, Idempotency-Key');
      res.writeHead(204).end();
      return;
    }
    const path = req.url?.replace('/listing-continuity/', '');
    requests.push(path!);
    const json = (data: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    const serverTime = Date.now();
    switch (path) {
      case 'clock': return json({ serverTime });
      case 'visit':
        if (breakVisit) {
          return req.socket.destroy();
        }
        res.setHeader('Set-Cookie', 'visit=active; Secure; HttpOnly; SameSite=Strict; Path=/');
        return res.writeHead(204).end();
      case 'visit/abandon':
        breakVisit = false;
        if (!req.headers.cookie?.includes('visit=active')) return res.writeHead(403).end();
        res.setHeader('Set-Cookie', 'visit=; Max-Age=0; Secure; HttpOnly; Path=/');
        return res.writeHead(204).end();
      case 'checkpoint':
        if (!req.headers.cookie?.includes('visit=active')) return res.writeHead(403).end();
        return json({ operation: 'start', authorization, key: Array(32).fill(91) });
      case 'revalidate': return json({ authorization, serverTime });
      case 'checkpoint/document': return json({ status: 'applied', epoch: 1, serverTime });
      case 'checkpoint/edit': {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { nextRevision, epoch } = JSON.parse(body);
        return json({ status: 'applied', acceptedRevision: nextRevision, epoch, serverTime });
      }
      case 'stream':
        return res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' }).end(
          'event: progress\ndata: {"type":"progress","stage":"working"}\n\n' +
          `event: answer\ndata: {"type":"answer","outcome":"answer","locale":"en","text":"${answer}"}\n\n` +
          'event: usage\ndata: {"token_usage":{"total_tokens":12}}\n\n' +
          'event: done\ndata: {"outcome":"answer"}\n\n');
      default: return res.writeHead(403).end();
    }
  });
  try {
    const apiOrigin = await listen(api, 7);
    const bundle = await build({
      stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
        import {createRoot} from 'react-dom/client';
        import {PathnameContext, SearchParamsContext} from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
        import {AppRouterContext} from 'next/dist/shared/lib/app-router-context.shared-runtime';
        import {ListingReturnBoundary} from './components/ListingReturnBoundary';
        import InquiryWidget from './components/InquiryWidget';
        import {useAuthStore} from './store/auth';
        import {getMarketplaceListingContinuity} from './lib/continuity/listing-marketplace-continuity';
        useAuthStore.setState({hydrated:true, isLoading:false});
        const owner = getMarketplaceListingContinuity(document);
        createRoot(document.getElementById('root')).render(
          <AppRouterContext.Provider value={{}}>
            <PathnameContext.Provider value={location.pathname}>
              <SearchParamsContext.Provider value={new URLSearchParams()}>
                <ListingReturnBoundary adapter={owner.returnAdapter} initialProvider={owner.admissionProvider}>
                  <InquiryWidget listingId="${listingId}" listingSlug="alpha" listingTitle="Alpha" />
                </ListingReturnBoundary>
              </SearchParamsContext.Provider>
            </PathnameContext.Provider>
          </AppRouterContext.Provider>);
      ` },
      bundle: true, write: false, platform: 'browser', jsx: 'automatic',
      define: { 'process.env': JSON.stringify({ NODE_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: origin, NEXT_PUBLIC_API_URL: apiOrigin,
        NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED: 'true', NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED: 'true' }) },
    });
    script = bundle.outputFiles[0].text;
    const field = page.getByRole('textbox', { name: 'Your question' });
    const ask = page.getByRole('button', { name: 'Ask allAI' });
    const askAndCheck = async (expected: string[]) => {
      await field.fill(question);
      await expect(ask).toBeEnabled();
      expect(requests.slice(0, expected.length)).toEqual(expected);
      expect(await page.evaluate(k => localStorage.getItem(k), marker)).toBeNull();
      await ask.click();
      await expect(page.getByText(answer)).toBeVisible();
    };
    await page.goto(origin + destination);
    breakVisit = true;
    await field.fill(question);
    await expect(field).toHaveJSProperty('readOnly', true);
    await expect.poll(() => requests.at(-1)).toBe('visit/abandon');
    expect(requests[0]).toBe('clock');
    expect(requests.slice(1, -1)).toContain('visit');
    expect(requests).not.toContain('checkpoint');
    await expect.poll(() => page.evaluate(k => localStorage.getItem(k), marker)).toBe('pending');
    for (const scenario of ['interrupted', 'legacy', 'normal']) {
      await page.evaluate(({ marker, scenario }) => {
        sessionStorage.clear();
        if (scenario === 'legacy') localStorage.setItem(marker, 'pending');
      }, { marker, scenario });
      await page.reload();
      requests.length = 0;
      await askAndCheck(scenario === 'normal'
        ? ['clock', 'visit', 'checkpoint']
        : ['clock', 'visit', 'visit/abandon', 'visit', 'checkpoint']);
    }
  } finally {
    site.close();
    api.close();
  }
});
