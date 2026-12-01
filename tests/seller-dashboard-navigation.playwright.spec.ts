import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const active = { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null };
const available = { enabled: true, status: 'available' };
const responses: Record<string, unknown> = {
  'POST /auth/refresh': { access_token: randomUUID() },
  'GET /auth/me': { id: 'synthetic-seller', first_name: 'Synthetic Seller', role: 'seller' },
  'GET /auth/capabilities': { buyer: active, seller: active, next_action: null },
  'GET /seller-workspace/capabilities': { master: available, providers: { aws: { connect: available } } },
  'GET /gateways': { gateways: [] },
  'GET /listings/mine': [{
    id: 'synthetic-listing', title: 'Synthetic seller dataset', status: 'published',
    category: 'Research', price: 100, created_at: '2026-09-01T12:00:00Z',
  }],
  'GET /sellers/me/listings': { count: 0, listings: [] },
  'GET /connect/status': { payouts_enabled: true },
  'GET /orders/mine': [],
  'GET /seller/stats': { total_views: 3, total_sales: 2, period_revenue_display: '$100.00', pending_fulfillments: 1 },
};

const destinations = ['Overview', 'Listings', 'Seller Workspace', 'Gateways', 'Sales',
  'Purchases', 'My Requests', 'Inquiries', 'Settings'];

test.use({ hasTouch: true, serviceWorkers: 'block' });

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`seller navigation, Overview label and newsletter consent fit at ${viewport.width}px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(viewport);
    await context.route('**/*', async (route) => {
      const { origin, pathname } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname.startsWith('/api/v1/')) {
        const headers = {
          'access-control-allow-origin': baseURL!,
          'access-control-allow-credentials': 'true',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'Authorization, Content-Type, X-CSRF-Token',
        };
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const json = responses[`${method} ${pathname.slice('/api/v1'.length)}`];
        if (json !== undefined) return route.fulfill({ json, headers });
        return route.fulfill({ status: 404, json: {}, headers });
      }
      return origin === baseURL ? route.continue() : route.abort();
    });

    await page.goto('/dashboard/listings');
    const listing = page.getByRole('link', { name: 'Synthetic seller dataset' });
    await expect(listing).toBeVisible();

    const form = page.getByRole('form', { name: 'Newsletter subscription' });
    const privacy = form.getByRole('link', { name: 'Privacy Notice' });
    const consent = form.getByText('By selecting Subscribe', { exact: false });
    await expect(consent).toHaveText(
      'By selecting Subscribe, you subscribe to the ai.market newsletter. Read our Privacy Notice.',
    );
    await expect(privacy).toHaveAttribute('href', '/legal/privacy');
    await expect.poll(() => consent.evaluate((element, width) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, right } = element.closest('form')!.getBoundingClientRect();
      const lines = [...range.getClientRects()];
      return {
        fits: lines.length > 0 && lines.every(line =>
          line.left >= Math.max(0, left) && line.right <= Math.min(right, document.documentElement.clientWidth)),
        wraps: width !== 390 || new Set(lines.map(line => line.top)).size > 1,
      };
    }, viewport.width)).toEqual({ fits: true, wraps: true });

    const nav = page.getByRole('navigation', { name: 'Dashboard' });
    const links = nav.getByRole('link');
    await expect(links).toHaveText(destinations);
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Listings');
    for (const name of destinations) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);

    if (viewport.width === 390) {
      await links.first().focus();
      for (const name of destinations.slice(1)) {
        await page.keyboard.press('Tab');
        await expect(nav.getByRole('link', { name, exact: true })).toBeFocused();
      }
    } else {
      const sidebar = await nav.boundingBox();
      const content = await listing.boundingBox();
      expect(sidebar!.x + sidebar!.width).toBeLessThan(content!.x);
    }

    const overview = nav.getByRole('link', { name: 'Overview', exact: true });
    if (viewport.width === 390) await overview.tap();
    else await overview.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Overview');

    const sales = page.getByRole('link', { name: 'Sales awaiting delivery' });
    const label = sales.locator('dt');
    await expect(label).toHaveText('Sales awaiting delivery');
    await expect(label).toBeVisible();
    await expect.poll(() => label.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
  });
}
