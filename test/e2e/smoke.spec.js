/* global document, console */
import { test, expect } from '@playwright/test';

// Demo mode needs no auth, no Google, no D1 rows — it exercises the full
// stack (Worker → views.js → React render) with sample data.

test('demo log view renders the tracker', async ({ page }) => {
  await page.goto('/?demo');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  // the log buttons sit at the bottom; tapping one opens its form
  await page.locator('.dock-btn:visible', { hasText: 'Bottle' }).click();
  await page.getByRole('button', { name: 'Last: 60ml milk + 30ml formula' }).click();
  await expect(page.getByLabel('Breast milk (ml)')).toHaveValue('60');
  await expect(page.getByLabel('Formula (ml)')).toHaveValue('30');
  await expect(page.getByRole('button', { name: 'Log now' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#logModal')).toHaveCount(0);
  // three totals, which open the full list
  await expect(page.locator('.totals > span')).toHaveCount(3);
  await page.locator('.totals').click();
  await expect(page.locator('#summary .sum-row.sub').first()).toBeVisible();
  // the 24h day strip inside the summary widget, pageable to previous days
  await expect(page.locator('#summary .day-band')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.getByRole('heading', { name: 'Yesterday' })).toBeVisible();
  await expect(page.locator('#summary .day-band')).toBeVisible();

  // the day name doubles as a date picker: jump past the shipped week, so
  // the day comes from /api/days — band, rows and list must still render
  const back20 = new Date(Date.now() - 20 * 864e5);
  const iso = back20.toISOString().slice(0, 10);
  await page.getByLabel('Pick a day').fill(iso);
  await expect(page.locator('#summary .day-band')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yesterday' })).toHaveCount(0);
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
  await page.locator('.dock-btn:visible', { hasText: 'Solids' }).click();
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
  await expect(page.locator('.target-band')).toContainText('Planned nap');
  await expect(page.locator('.target-band')).toContainText('Planned feed');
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
  for (const [path, ready] of [['/?demo', '#summary'], ['/stats?demo', '.recharts-bar-rectangle'],
    ['/growth?demo', '.recharts-surface'], ['/signin', '#view-signin']]) {
    await page.goto(path);
    await expect(page.locator(ready).first()).toBeAttached();
  }
  expect(violations).toEqual([]);
});

test('a phone keeps the log buttons at the bottom, a laptop above the day', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?demo');
  await expect(page.locator('.dock-btn:visible')).toHaveCount(5);
  await page.getByRole('button', { name: /^More/ }).click();
  await page.locator('#logModal .dock-btn', { hasText: 'Pump' }).click();
  await expect(page.getByLabel('Amount pumped (ml)')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.locator('.dock-btn:visible', { hasText: 'Nappy' }).click();
  await page.getByRole('button', { name: 'Log now' }).click();
  await expect(page.locator('.toast')).toContainText('Wet or dirty?');
  await page.getByRole('button', { name: 'Close' }).click();
  // the other views are reachable from the bottom, and lead back
  await page.getByRole('link', { name: 'Baby' }).click();
  await page.getByRole('link', { name: 'Weaning' }).click();
  await page.getByRole('link', { name: 'Today' }).click();
  await expect(page.locator('#summary')).toBeVisible();

  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.locator('.dock-btn:visible')).toHaveCount(10);
  const dock = await page.locator('.dock').boundingBox();
  const card = await page.locator('#summary').boundingBox();
  expect(dock.y + dock.height).toBeLessThanOrEqual(card.y);
});
