// Regenerates the README and sign-in page screenshots (web/public/screens/)
// from demo mode. Start the Worker first, then:
//
//   npm run dev:worker &
//   node scripts/landing-screens.mjs        # BASE_URL overrides the address
//
// Captured light-theme on a 390×780 phone viewport and written 520px wide
// (the sign-in page shows them in phone frames; the extra density keeps
// them crisp on retina screens).
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:8787';
const OUT = 'web/public/screens';

// [path, file name, selector that means the view has finished drawing]
const PAGES = [
  ['/?demo', 'log', '.type-btn'],
  ['/stats?demo', 'stats', '.recharts-bar-rectangle'],
  ['/growth?demo', 'growth', '.recharts-line-dot'],
  ['/milestones?demo', 'milestones', '.ms-item'],
  ['/weaning?demo', 'weaning', '.wn-food.tried'],
];

const browser = await chromium.launch();
const page = await browser.newPage({
  baseURL: BASE,
  viewport: { width: 390, height: 780 },
  deviceScaleFactor: 520 / 390, isMobile: true, hasTouch: true,
  colorScheme: 'light',
});

// Demo data is generated relative to "now", so capture at a fixed 20:45 —
// a full day of sleeps and feeds on every screen, whenever the script runs.
const evening = new Date();
evening.setHours(20, 45, 0, 0);
await page.clock.setFixedTime(evening);

const shoot = async (name) => {
  await page.waitForTimeout(300); // let chart entry animations settle
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('captured', name);
};

for (const [path, name, ready] of PAGES) {
  await page.goto(path);
  await page.locator(ready).first().waitFor({ state: 'attached' });
  await shoot(name);
}

// the day-strip widget: the log view scrolled so the Day summary owns the frame
await page.goto('/?demo');
await page.locator('h2', { hasText: 'Day summary' })
  .evaluate((el) => window.scrollTo(0, el.offsetTop - 10));
await shoot('rhythm');

// the settings modal ("choose what to track") opens over the log view
await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole('button', { name: 'Settings' }).click();
await page.locator('#settingsModal').waitFor();
await shoot('settings');
await browser.close();
