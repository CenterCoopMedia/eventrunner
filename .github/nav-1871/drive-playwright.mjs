// Temporary (#1871): local smoke driver for Playwright WebKit.
//   node drive-playwright.mjs <run-label>
import { createRequire } from 'node:module';

const require = createRequire(`${process.cwd()}/package.json`);
const { webkit } = require('@playwright/test');
const run = process.argv[2] || 'webkit';
const browser = await webkit.launch();
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:8701/go?run=${run}`);
const deadline = Date.now() + 15 * 60_000;
while (Date.now() < deadline) {
  const tap = await (await fetch(`http://127.0.0.1:8701/tap?run=${run}`)).json();
  if (tap.r) {
    await fetch(`http://127.0.0.1:8701/tapped?r=${encodeURIComponent(tap.r)}&how=playwright-click`);
    void page.click('#nav1871-link', { noWaitAfter: true }).catch((error) => console.error(error.message));
  }
  const status = await (await fetch('http://127.0.0.1:8701/status')).json();
  const mine = status.plans.find((plan) => plan.run === run);
  if (mine.next >= mine.total && (await page.textContent('body').catch(() => '')).startsWith('done')) break;
  await new Promise((resolve) => setTimeout(resolve, 200));
}
await browser.close();
