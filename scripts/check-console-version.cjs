'use strict';

/** Waits until the Console serves the commit of this deploy (deploy-console.yml). */

const { waitForSignal } = require('shared/waitForSignal');

/** @param {{ publicUrl: string, commit: string, fetch?: typeof globalThis.fetch, sleep?: (ms: number) => Promise<void>, now?: () => number }} opts */
async function checkConsoleVersion({ publicUrl, commit, fetch = globalThis.fetch, sleep, now }) {
  let served;
  await waitForSignal(async (signal) => {
    try {
      const response = await fetch(new URL('/version.json', publicUrl), { signal });
      served = response.ok ? (await response.json()).commit : `HTTP ${response.status}`;
    } catch (error) {
      served = error.message;
    }
    return served === commit;
  }, {
    // An edge can answer from the previous release for a moment. The client check allows the same time (lib/live-pages.cjs).
    everyMs: 10_000, limitMs: 20_000, sleep, now,
    limitError: () => new Error(`/version.json does not name ${commit}. The last read gave: ${served}`),
  });
}

if (require.main === module) {
  checkConsoleVersion({ publicUrl: process.env.CONSOLE_PUBLIC_URL, commit: process.env.CONSOLE_COMMIT })
    .then(() => console.log(`The Console serves ${process.env.CONSOLE_COMMIT}.`))
    .catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}

module.exports = { checkConsoleVersion };
