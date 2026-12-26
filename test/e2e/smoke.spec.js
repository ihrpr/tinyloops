/* global document, console */
import { test, expect } from '@playwright/test';

// Demo mode needs no auth, no Google, no D1 rows — it exercises the full
// stack (Worker → views.js → React render) with sample data.

test('demo log view renders the tracker', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.locator('#logView')).toBeVisible();
  await expect(page.getByText('Day summary')).toBeVisible();
  await expect(page.getByRole('button', { name: /Start|Log now/ })).toBeVisible();
  // the 24h day strip inside the summary widget, pageable to previous days
  await expect(page.locator('#summary .day-band')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day' }).click();
  // the name may carry a day-mood emoji ("Yesterday 😊")
  await expect(page.locator('#summary .day-name')).toContainText('Yesterday');
  await expect(page.locator('#summary .day-band')).toBeVisible();
  // the entry list follows the selected day (its h2 renders uppercase via CSS)
  await expect(page.locator('.col-b h2')).toHaveText(/yesterday/i);

  // the day name doubles as a date picker: jump past the shipped week, so
  // the day comes from /api/days — band, rows and list must still render
  const back20 = new Date(Date.now() - 20 * 864e5);
  const iso = back20.toISOString().slice(0, 10);
  await page.locator('.day-name input[type=date]').fill(iso);
  await expect(page.locator('#summary .day-band')).toBeVisible();
  await expect(page.locator('#summary .day-name')).not.toContainText('Yesterday');
  await expect(page.locator('#todayList .evt').first()).toBeVisible();
});

test('demo stats view renders charts with actual bars', async ({ page }) => {
  await page.goto('/stats?demo');
  // .first(): the foods-tried list is a second .stat-table once data lands
  await expect(page.locator('.stat-table').first()).toBeVisible();
  await expect(page.locator('.foods-table')).toBeVisible();
  // Recharts must have drawn real bar geometry, not just empty axes
  // (toBeAttached waits for the stats fetch to land and the bars to mount)
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeAttached();
  // the rhythm section: stacked week bands (today's loop lives on the log view)
  await expect(page.locator('.rhythm-week')).toBeVisible();
  // the night-stretch scatter with its worded verdict
  await expect(page.getByRole('heading', { name: 'Night stretch vs the day before' })).toBeVisible();
  await expect(page.locator('.recharts-scatter-symbol').first()).toBeAttached();
});

test('demo growth view renders WHO curves, points and the table', async ({ page }) => {
  await page.goto('/growth?demo');
  // centile curves plus the baby's line, with dots on the measurements
  await expect(page.locator('.recharts-line').first()).toBeAttached();
  await expect(page.locator('.recharts-line-dot').first()).toBeAttached();
  await expect(page.getByRole('heading', { name: 'Weight (kg)' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Height (cm)' })).toBeVisible();
  await expect(page.locator('.stat-table').first()).toBeVisible();
  await expect(page.getByText(/centile at/).first()).toBeVisible();
});

test('error screen shows when the session check fails', async ({ page }) => {
  await page.route('**/api/me*', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText('Something went wrong')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
});

test('demo milestones view renders the timeline', async ({ page }) => {
  await page.goto('/milestones?demo');
  await expect(page.locator('.ms-item').first()).toBeVisible();
  await expect(page.getByText('First smile')).toBeVisible();
  await expect(page.getByRole('heading', { name: /months? old/i }).first()).toBeVisible();
});

test('demo weaning view renders the first-foods chart', async ({ page }) => {
  await page.goto('/weaning?demo');
  await expect(page.getByText(/\d+ foods tried/)).toBeVisible();
  await expect(page.getByRole('heading', { name: /Vegetables/ })).toBeVisible();
  await expect(page.locator('.wn-food.tried').first()).toBeVisible();
});

test('solids quick-log builds a meal from chips and typed foods', async ({ page }) => {
  await page.goto('/?demo');
  await page.locator('.type-btn', { hasText: 'Solids' }).click();
  await page.locator('.food-chips .food-chip', { hasText: 'egg' }).first().click();
  const add = page.getByLabel('Add a food not in the list');
  await add.fill('Avocado'); // matches a chip whatever the casing
  await add.press('Enter');
  await add.fill('oatcake, toast,'); // a comma commits each typed food
  const tray = page.locator('.meal-tray');
  await expect(tray.locator('.food-chip')).toHaveCount(4);
  await expect(tray).toContainText('avocado');
  await expect(page.getByRole('button', { name: 'Log meal · 4 foods' })).toBeVisible();
  await tray.locator('.food-chip', { hasText: 'toast' }).click(); // tap to remove
  await expect(tray.locator('.food-chip')).toHaveCount(3);
});

test('solids show in the day plan and the stats bands', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.locator('.plan-cap')).toContainText(/of 1 meal$/);
  await expect(page.locator('.target-band')).toContainText('Planned solids 12:00');
  await expect(page.locator('#summary .rhythm-legend')).toContainText('Solids');
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.locator('.day-band')).toContainText('Solids');
  await page.goto('/stats?demo');
  await expect(page.locator('.rhythm-week')).toContainText('Solids');
});

test('the app runs under its CSP without violations', async ({ page }) => {
  const violations = [];
  page.on('console', (msg) => {
    if (/Content Security Policy/i.test(msg.text())) violations.push(msg.text());
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`Content Security Policy violation: ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  // (not 'networkidle': the tracker polls, so the network never goes idle)
  for (const [path, ready] of [['/?demo', '#logView'], ['/stats?demo', '.recharts-bar-rectangle'],
    ['/growth?demo', '.recharts-surface'], ['/signin', '#view-signin']]) {
    await page.goto(path);
    await expect(page.locator(ready).first()).toBeAttached();
  }
  expect(violations).toEqual([]);
});
