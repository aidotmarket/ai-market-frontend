import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

const visits = [
  { referrer: '/requests', target: '/requests/new', signedInHeading: 'Post a data request' },
  { referrer: '/', target: '/dashboard?from=public', signedInHeading: 'Welcome back, Buyer' },
];

const account = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'buyer@example.test',
  first_name: 'Buyer',
  role: 'buyer',
  status: 'active',
};
const session = { access_token: 'synthetic-session' };
const backDelays = [0, 1000, 3000];

async function openProtectedPage(page: Page, { referrer, target }: typeof visits[number]) {
  if (referrer === '/requests') {
    await page.getByRole('link', { name: 'Post a Data Request', exact: true }).first().click();
  } else {
    await page.goto(target, { waitUntil: 'commit' });
  }
}

for (const visit of visits) {
  const { referrer, target, signedInHeading } = visit;
  const login = `/login?redirect=${encodeURIComponent(target)}`;

  test(`one Back returns from sign-in for ${target} on repeated visits`, async ({ page, baseURL }) => {
    await page.route('**/api/v1/auth/refresh', route => route.fulfill({
      headers: { 'access-control-allow-origin': baseURL!, 'access-control-allow-credentials': 'true' },
      status: 401,
      json: {},
    }));
    await page.goto(referrer);

    for (const delay of backDelays) {
      await test.step(`Back after ${delay} ms`, async () => {
        await openProtectedPage(page, visit);
        await expect(page).toHaveURL(login);
        if (delay) await page.waitForTimeout(delay);
        await page.goBack({ waitUntil: 'commit' });
        await expect(page).toHaveURL(referrer);
      });
    }
  });

  test(`expired session keeps a single sign-in entry for ${target}`, async ({ page, baseURL }) => {
    let remainingRestores = referrer === '/' ? 2 : 1;
    // Only the first unread-count request waits for the signed-in form. Later
    // ones (after the session expires) must not wait on a form that never
    // returns, or they outlive the test (main abc1fd03, run 46656317287).
    let holdUnreadCount = referrer === '/requests';
    const headers = {
      'access-control-allow-origin': new URL(baseURL!).origin,
      'access-control-allow-credentials': 'true',
    };
    await page.route('**/api/v1/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/v1/auth/refresh') {
        return remainingRestores-- > 0
          ? route.fulfill({ headers, json: session })
          : route.fulfill({ headers, status: 401, json: {} });
      }
      if (pathname === '/api/v1/auth/me') return route.fulfill({ headers, json: account });
      if (pathname === '/api/v1/auth/capabilities') {
        return route.fulfill({ headers, status: 401, json: {} });
      }
      if (pathname === '/api/v1/notifications/unread-count' && holdUnreadCount) {
        holdUnreadCount = false;
        // Let the pending request fail after the signed-in form commits. A
        // teardown while waiting is not a test failure.
        const committed = await page.getByRole('button', { name: 'Save draft' }).waitFor()
          .then(() => true, () => false);
        if (!committed) return;
        return route.fulfill({ headers, status: 401, json: {} }).catch(() => undefined);
      }
      return route.fulfill({ headers, json: { items: [], total: 0, unread_count: 0, enabled: false } });
    });

    await page.goto(referrer);
    await expect(page.getByRole('link', { name: 'Dashboard', exact: true }).first()).toBeVisible();
    const entries = await page.evaluate(() => window.history.length);
    await openProtectedPage(page, visit);

    await expect(page).toHaveURL(login);
    await expect(page.getByRole('heading', { name: 'Log in to ai.market' })).toBeVisible();
    expect(await page.evaluate(() => window.history.length)).toBe(entries + 1);
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(referrer);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test(`password sign-in returns to ${target} and Back returns to the referrer`, async ({ page, baseURL }) => {
    const buyer = { effective_status: 'active', persisted_status: 'active' };
    const seller = { effective_status: 'not_requested', persisted_status: 'not_requested' };
    const headers = {
      'access-control-allow-origin': new URL(baseURL!).origin,
      'access-control-allow-credentials': 'true',
    };
    const responses = new Map<string, unknown>([
      ['/api/v1/auth/login', session],
      ['/api/v1/auth/me', account],
      ['/api/v1/auth/capabilities', { buyer, seller }],
      ['/api/v1/connector-oauth/status', { enabled: false }],
    ]);
    await page.route('**/api/v1/**', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/v1/auth/refresh') return route.fulfill({ headers, status: 401, json: {} });
      return route.fulfill({ headers, json: responses.get(pathname) ?? { items: [], total: 0, unread_count: 0 } });
    });

    await page.goto(referrer);
    await openProtectedPage(page, visit);
    await expect(page).toHaveURL(login);
    const entries = await page.evaluate(() => window.history.length);
    await page.getByLabel('Email', { exact: true }).fill(account.email);
    await page.getByLabel('Password').fill('test-password');
    await page.getByRole('button', { name: 'Log in', exact: true }).click();

    await expect(page).toHaveURL(target);
    await expect(page.getByRole('heading', { name: signedInHeading })).toBeVisible();
    expect(await page.evaluate(() => window.history.length)).toBe(entries);
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(referrer);
  });
}

for (const browser of ['Chromium headless', 'Chrome headed'] as const) {
  test.describe(`persistent profile in ${browser}`, () => {
    const headedChrome = browser === 'Chrome headed';
    test.skip(headedChrome && process.env.AUTH_BACK_HEADED_CHROME !== '1',
      'Set AUTH_BACK_HEADED_CHROME=1 on a host that allows headed browsers');

    for (const profile of ['clean', 'previously visited'] as const) {
      for (const visit of visits) {
        for (const delay of backDelays) {
          test(`${profile} · ${visit.target} · one Back after ${delay} ms`, async ({ baseURL }, testInfo) => {
            let context: BrowserContext;
            try {
              // An empty path gives each trial its own temporary user data directory.
              context = await chromium.launchPersistentContext('', {
                baseURL,
                headless: !headedChrome,
                ...(headedChrome ? { channel: 'chrome' } : {}),
              });
            } catch (error) {
              if (headedChrome && String(error).includes("Chromium distribution 'chrome' is not found")) {
                test.skip(true, 'Google Chrome is not installed');
              }
              throw error;
            }

            try {
              if (!process.env.AUTH_BACK_BASE_URL || new URL(baseURL!).hostname === '127.0.0.1') {
                await context.route('**/api/v1/auth/refresh', route => route.fulfill({ status: 401, json: {} }));
              }
              if (profile === 'previously visited') {
                const priorVisit = await context.newPage();
                await priorVisit.goto('/pricing');
                await priorVisit.evaluate(user => {
                  localStorage.setItem('token', 'expired-synthetic-token');
                  localStorage.setItem('refresh_token', 'expired-synthetic-refresh-token');
                  localStorage.setItem('user', JSON.stringify(user));
                }, account);
                await priorVisit.close();
                expect((await context.cookies()).some(cookie => cookie.name === 'refresh_token')).toBe(false);
              }

              const page = context.pages()[0];
              const urls: string[] = [];
              const refreshStatuses: number[] = [];
              page.on('framenavigated', frame => {
                if (frame === page.mainFrame()) urls.push(frame.url());
              });
              page.on('response', response => {
                if (new URL(response.url()).pathname === '/api/v1/auth/refresh') {
                  refreshStatuses.push(response.status());
                }
              });
              const devtools = await context.newCDPSession(page);
              await page.goto(visit.referrer);
              const before = await devtools.send('Page.getNavigationHistory');
              try {
                await openProtectedPage(page, visit);
                await page.waitForURL(`/login?redirect=${encodeURIComponent(visit.target)}`, { waitUntil: 'commit' });
                if (delay) await page.waitForTimeout(delay);
                await page.goBack();

                await expect(page).toHaveURL(visit.referrer);
                const after = await devtools.send('Page.getNavigationHistory');
                expect(after.currentIndex).toBe(before.currentIndex);
                expect(after.entries).toHaveLength(before.entries.length + 1);
              } catch (error) {
                const after = await devtools.send('Page.getNavigationHistory').catch(() => undefined);
                await testInfo.attach('navigation history', {
                  body: JSON.stringify({ before, after, urls, refreshStatuses, url: page.url() }, null, 2),
                  contentType: 'application/json',
                });
                throw error;
              }
            } finally {
              await context.close();
            }
          });
        }
      }
    }
  });
}
