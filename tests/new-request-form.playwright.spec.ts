import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const responses = new Map<string, unknown>([
    ['/api/v1/auth/refresh', { access_token: 'synthetic-session' }],
    ['/api/v1/auth/me', { id: 'buyer-1', email: 'buyer@example.test', first_name: 'Buyer', role: 'buyer', status: 'active' }],
    ['/api/v1/support/pending-profile-changes', []],
  ]);
  await page.route('**/api/v1/**', route => {
    const { pathname } = new URL(route.request().url());
    return route.fulfill({ json: responses.get(pathname) ?? { items: [], total: 0, unread_count: 0, enabled: false } });
  });
});

for (const [width, height] of [[1280, 800], [1920, 1080], [390, 844]]) {
  test(`the draft action is visible after the last field at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/requests/new');

    const field = page.getByRole('textbox', { name: 'Where the data must come from (optional)' });
    const button = page.getByRole('button', { name: 'Save draft' });
    await expect(field).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByRole('contentinfo')).toBeInViewport();

    // Scroll the document back to the last field, without scrolling the button or its ancestors into view.
    await field.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().bottom - window.innerHeight / 2));
    await expect(button).toBeVisible();
    await expect(button).toBeInViewport({ ratio: 1 });

    const fieldBox = (await field.boundingBox())!;
    const buttonBox = (await button.boundingBox())!;
    expect(buttonBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height);
    expect(buttonBox.y - fieldBox.y - fieldBox.height).toBeLessThanOrEqual(32);
    expect(await button.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [0.05, 0.5, 0.95].every(fraction =>
        element.contains(document.elementFromPoint(left + width * fraction, top + height / 2)));
    })).toBe(true);
  });
}

test('the disabled draft action keeps its opaque label and still requires a description', async ({ page }) => {
  await page.goto('/requests/new');

  const button = page.getByRole('button', { name: 'Save draft' });
  const description = page.getByRole('textbox', { name: 'Description' });
  await expect(button).toBeDisabled();
  await expect(button).toHaveCSS('opacity', '1');
  await description.fill('   ');
  await expect(button).toBeDisabled();
  await description.fill('Licensed retail sales data');
  await expect(button).toBeEnabled();
});
