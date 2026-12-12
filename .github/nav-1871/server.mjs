// Temporary (#1871): does a page that is leaving reject its in-flight lazy
// import, and does beforeunload or pagehide fire first? Serves the
// error-recovery fixture from two builds (old on 8701, fix on 8702), holds
// every HeldImport chunk request until its round ends, holds the next
// document for HOLD_MS after the page acts, and logs every document request
// and every probe event with Date.now() to <out>/events.jsonl.
//
//   node server.mjs --old <dist> --fix <dist> --out <dir> --runs <label,...> [--rounds 5]
//
// A browser opens http://127.0.0.1:8701/go?run=<label> once. The pages then
// drive themselves through every round; a tap round asks the driver to tap
// the link (GET /tap?run=<label>, POST /tapped?r=<id>).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, index, all) => {
  if (arg.startsWith('--')) pairs.push([arg.slice(2), all[index + 1]]);
  return pairs;
}, []));
const ROUNDS = Number(args.rounds || 5);
const HOLD_MS = 3000;
const BUILDS = { old: { port: 8701, dist: path.resolve(args.old) }, fix: { port: 8702, dist: path.resolve(args.fix) } };
const MODES = ['tap', 'assign', 'back'];
const out = path.resolve(args.out);
fs.mkdirSync(out, { recursive: true });
const logFile = path.join(out, 'events.jsonl');
const log = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
const probe = fs.readFileSync(new URL('./probe.js', import.meta.url), 'utf8');

const plans = new Map();
for (const run of String(args.runs).split(',')) {
  const rounds = [];
  for (let k = 1; k <= ROUNDS; k += 1) {
    for (const build of ['old', 'fix']) for (const mode of MODES) rounds.push({ id: `${run}.${build}.${mode}.${k}`, run, build, mode });
  }
  plans.set(run, { rounds, next: 0 });
}
const rounds = new Map([...plans.values()].flatMap((plan) => plan.rounds.map((round) => [round.id, round])));
for (const round of rounds.values()) Object.assign(round, { acted: false, importHeld: false, held: [], landed: null, tapWanted: false });

const active = { old: null, fix: null };

function endRound(round) {
  round.ended = true;
  for (const response of round.held) response.destroy();
  round.held = [];
}

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${probe}</script></head><body>${body}</body></html>`;

function serveApp(build, response) {
  const html = fs.readFileSync(path.join(BUILDS[build].dist, 'index.html'), 'utf8').replace('<head>', `<head><script>${probe}</script>`);
  response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  response.end(html);
}

function serveFile(build, pathname, response) {
  const root = BUILDS[build].dist;
  const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(response);
  return true;
}

const json = (response, value) => {
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
};

function readBody(request) {
  return new Promise((resolve) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => resolve(body));
  });
}

function handler(build) {
  return async (request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${BUILDS[build].port}`);
    const r = url.searchParams.get('r');
    const round = r ? rounds.get(r) : null;
    const { pathname } = url;

    if (pathname === '/log' && request.method === 'POST') {
      const body = await readBody(request);
      let event;
      try { event = JSON.parse(body); } catch { event = { bad: body.slice(0, 200) }; }
      log({ kind: 'probe', build, ...event });
      const target = rounds.get(event.r);
      if (target && event.ev === 'landing' && !target.landed) target.landed = event.path;
      response.writeHead(204).end();
      return;
    }
    if (pathname === '/next') {
      const plan = plans.get(url.searchParams.get('run'));
      const next = plan && plan.rounds[plan.next];
      if (!next) return json(response, { done: true });
      plan.next += 1;
      log({ kind: 'round', r: next.id });
      return json(response, { url: `http://127.0.0.1:${BUILDS[next.build].port}/start?r=${encodeURIComponent(next.id)}` });
    }
    if (pathname === '/state') return json(response, round ? { mode: round.mode, acted: round.acted, importHeld: round.importHeld, tapWanted: round.tapWanted } : {});
    if (pathname === '/act' && round) {
      round.acted = true;
      round.actAt = Date.now();
      if (round.mode === 'tap') round.tapWanted = true;
      log({ kind: 'act', r, build, mode: round.mode });
      return json(response, { ok: true });
    }
    if (pathname === '/end' && round) {
      endRound(round);
      log({ kind: 'end', r, build });
      return json(response, { ok: true });
    }
    if (pathname === '/tap') {
      const run = url.searchParams.get('run');
      const wanted = [...rounds.values()].find((item) => item.run === run && item.tapWanted);
      return json(response, wanted ? { r: wanted.id } : {});
    }
    if (pathname === '/tapped' && round) {
      round.tapWanted = false;
      log({ kind: 'tapped', r, build, how: url.searchParams.get('how') });
      return json(response, { ok: true });
    }
    if (pathname === '/status') return json(response, { plans: [...plans].map(([run, plan]) => ({ run, next: plan.next, total: plan.rounds.length })) });

    const accept = String(request.headers.accept || '');
    const isDocument = accept.includes('text/html') || pathname === '/go' || pathname === '/start';
    if (isDocument) log({ kind: 'document', build, path: pathname, search: url.search, r });

    if (/^\/assets\/HeldImport-[^/]+\.js$/.test(pathname)) {
      // A module's referer is the importing script, so the request belongs to
      // the round this build's /start page began most recently.
      const owner = active[build] && !active[build].ended ? active[build] : null;
      log({ kind: 'held-import', build, r: owner?.id ?? null });
      if (owner) { owner.importHeld = true; owner.held.push(response); }
      else response.destroy();
      request.on('close', () => log({ kind: 'held-import-closed', build, r: owner?.id ?? null }));
      return;
    }

    // The next document after the page acts waits HOLD_MS, so the import
    // can fail while the visitor's navigation is pending.
    const holdNext = round && round.acted && ((round.mode === 'back' && pathname === '/start') || (round.mode !== 'back' && pathname === '/working'));
    if (holdNext) {
      log({ kind: 'hold-document', build, r, path: pathname });
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      if (request.destroyed || response.destroyed) { log({ kind: 'held-document-gone', build, r, path: pathname }); return; }
      log({ kind: 'release-document', build, r, path: pathname });
    }

    if (pathname === '/go') {
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      response.end(page('<p>Next round</p>'));
      return;
    }
    if (pathname === '/start') {
      if (round && !round.acted) active[build] = round;
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      response.end(page(`<h1>Start ${r}</h1>`));
      return;
    }
    if (pathname.startsWith('/telemetry/')) {
      const body = await readBody(request);
      log({ kind: 'report', build, path: pathname, body: body.slice(0, 500) });
      return json(response, { received: true });
    }
    if (serveFile(build, pathname, response)) return;
    if (pathname.includes('.')) { response.writeHead(404).end(); return; }
    serveApp(build, response);
  };
}

for (const [build, { port }] of Object.entries(BUILDS)) {
  http.createServer(handler(build)).listen(port, '127.0.0.1', () => console.log(`${build} on ${port}`));
}
