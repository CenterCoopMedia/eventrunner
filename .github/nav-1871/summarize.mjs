// Temporary (#1871): one row per round, then one per run, build and mode.
//   node summarize.mjs <events.jsonl>
import fs from 'node:fs';

const events = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const byRound = new Map();
for (const event of events) {
  if (!event.r) continue;
  if (!byRound.has(event.r)) byRound.set(event.r, []);
  byRound.get(event.r).push(event);
}
const LIVE = 'eventrunner-live';
const rows = [];
for (const [r, list] of byRound) {
  const [run, build, mode, k] = r.split('.');
  const act = list.find((event) => event.kind === 'probe' && event.ev === 'act');
  if (!act) { rows.push({ r, run, build, mode, k, result: 'no act' }); continue; }
  // The page that acted, after it acted.
  const leaving = list.filter((event) => event.kind === 'probe' && event.page === act.page && event.seq >= act.seq)
    .sort((a, b) => a.seq - b.seq);
  const first = (name) => leaving.find((event) => event.ev === name);
  const rejection = first('rejection');
  const beforeunload = first('beforeunload');
  const pagehide = first('pagehide');
  const click = leaving.find((event) => event.ev === 'click' && event.target === 'nav1871-link');
  const reloads = list.filter((event) => event.kind === 'document' && String(event.search).includes(LIVE));
  const landing = list.find((event) => event.kind === 'probe' && event.ev === 'landing');
  const target = mode === 'back' ? '/start' : '/working';
  const kept = landing && landing.path === target && !String(landing.search).includes(LIVE);
  const tapped = list.find((event) => event.kind === 'tapped');
  const order = (a, b) => (a && b ? (a.seq < b.seq ? 'before' : 'after') : '-');
  rows.push({
    r, run, build, mode, k,
    how: mode === 'tap' ? (tapped?.how ?? 'none') : mode,
    rejectionMs: rejection ? rejection.t - act.t : null,
    beforeunloadMs: beforeunload ? beforeunload.t - act.t : null,
    pagehideMs: pagehide ? pagehide.t - act.t : null,
    clickMs: click ? click.t - act.t : null,
    rejectionVsBeforeunload: order(rejection, beforeunload),
    rejectionVsPagehide: order(rejection, pagehide),
    reloads: reloads.length,
    final: landing ? `${landing.path}${landing.search}` : 'none',
    kept: Boolean(kept),
    reason: rejection?.reason ?? '',
  });
}
console.log(JSON.stringify(rows));
const median = (values) => {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : '-';
};
console.log('\n| Run | Build | Navigation | Kept | Reloads | Rejected | beforeunload fired | Rejection before beforeunload | Rejection before pagehide | ms act to rejection | ms act to beforeunload | ms act to pagehide |');
console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
const groups = new Map();
for (const row of rows) {
  const key = `${row.run}|${row.build}|${row.mode}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}
for (const [key, list] of groups) {
  const [run, build, mode] = key.split('|');
  const n = list.length;
  const count = (test) => list.filter(test).length;
  const hows = [...new Set(list.map((row) => row.how))].join('/');
  console.log(`| ${run} | ${build} | ${mode === 'tap' ? `tap (${hows})` : mode} | ${count((row) => row.kept)}/${n} | ${count((row) => row.reloads > 0)}/${n} | ${count((row) => row.rejectionMs !== null)}/${n} | ${count((row) => row.beforeunloadMs !== null)}/${n} | ${count((row) => row.rejectionVsBeforeunload === 'before')}/${n} | ${count((row) => row.rejectionVsPagehide === 'before')}/${n} | ${median(list.map((row) => row.rejectionMs))} | ${median(list.map((row) => row.beforeunloadMs))} | ${median(list.map((row) => row.pagehideMs))} |`);
}
