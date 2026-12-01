import { expect, test, type Page } from '@playwright/test';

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

    for (const delay of [0, 1000, 3000]) {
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
      if (pathname === '/api/v1/notifications/unread-count' && referrer === '/requests') {
        // Let the pending request fail after the signed-in form commits.
        await page.getByRole('button', { name: 'Save draft' }).waitFor();
        return route.fulfill({ headers, status: 401, json: {} });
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
