// Temporary (#1871): drive one run label through server.mjs.
//   node drive-apple.mjs safari <label>          desktop Safari via safaridriver on :4444
//   node drive-apple.mjs ios <label> <udid>      Mobile Safari in the Simulator; taps with idb when present
import { spawnSync } from 'node:child_process';

const [kind, run, udid] = process.argv.slice(2);
const SERVER = 'http://127.0.0.1:8701';
const WD = 'http://127.0.0.1:4444';
const get = async (url) => (await fetch(url)).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const wd = async (method, path, body) => (await fetch(`${WD}${path}`, {
  method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
})).json();

let session;
let tapPoint;
if (kind === 'safari') {
  session = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).value.sessionId;
  await wd('POST', `/session/${session}/window/rect`, { x: 0, y: 0, width: 1280, height: 900 }).catch(() => {});
  await wd('POST', `/session/${session}/url`, { url: `${SERVER}/go?run=${run}` });
} else {
  const describe = spawnSync('idb', ['describe', '--udid', udid, '--json'], { encoding: 'utf8' });
  if (describe.status === 0) {
    const screen = JSON.parse(describe.stdout).screen_dimensions;
    tapPoint = [Math.round(screen.width_points / 2), Math.round(screen.height_points / 2)];
    console.log(`idb tap point ${tapPoint}`);
  } else {
    console.log(`idb unavailable (${(describe.stderr || describe.error?.message || '').trim().slice(0, 200)}); tap rounds use a scripted click`);
  }
  spawnSync('xcrun', ['simctl', 'openurl', udid, `${SERVER}/go?run=${run}`], { stdio: 'inherit' });
}

const deadline = Date.now() + 20 * 60_000;
let lastProgress = Date.now();
let lastNext = -1;
while (Date.now() < deadline) {
  const tap = await get(`${SERVER}/tap?run=${run}`);
  if (tap.r && kind === 'safari') {
    await fetch(`${SERVER}/tapped?r=${encodeURIComponent(tap.r)}&how=webdriver-click`);
    const element = await wd('POST', `/session/${session}/element`, { using: 'css selector', value: '#nav1871-link' });
    const id = element.value && Object.values(element.value)[0];
    // A WebDriver click can wait for the held navigation; do not await it.
    if (id) void wd('POST', `/session/${session}/element/${id}/click`, {}).catch(() => {});
  } else if (tap.r && tapPoint) {
    await fetch(`${SERVER}/tapped?r=${encodeURIComponent(tap.r)}&how=idb-tap`);
    spawnSync('idb', ['ui', 'tap', '--udid', udid, String(tapPoint[0]), String(tapPoint[1])], { stdio: 'inherit' });
  }
  const plan = (await get(`${SERVER}/status`)).plans.find((item) => item.run === run);
  if (plan.next !== lastNext) { lastNext = plan.next; lastProgress = Date.now(); console.log(`${run}: round ${plan.next}/${plan.total}`); }
  if (plan.next >= plan.total && Date.now() - lastProgress > 9000) break;
  // A round that stalls for 30 s: start the next one.
  if (Date.now() - lastProgress > 30_000) {
    console.log(`${run}: stalled at ${plan.next}; reopening /go`);
    lastProgress = Date.now();
    if (kind === 'safari') void wd('POST', `/session/${session}/url`, { url: `${SERVER}/go?run=${run}` }).catch(() => {});
    else spawnSync('xcrun', ['simctl', 'openurl', udid, `${SERVER}/go?run=${run}`]);
  }
  await sleep(150);
}
if (session) await wd('DELETE', `/session/${session}`).catch(() => {});
