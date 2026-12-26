import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSiteReadCall } from 'shared/siteReadCalls';
import { describe, expect, it, vi } from 'vitest';
import { IDLE_WINDOW_MS, SECTION_WRITES, noteEndpointContact, warmAdminEndpoints, warmAdminSection, warmAdminUrl } from './adminWarmup.js';

const ADMIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const sent = (sendBeacon) => sendBeacon.mock.calls.map((args) => {
  const url = new URL(args[0]);
  return [url.pathname + url.search, args.length];
});

describe('warmAdminEndpoints', () => {
  it('asks each endpoint to start with a beacon that carries no token and no data', () => {
    const sendBeacon = vi.fn(() => true);
    warmAdminEndpoints(['warmA', 'warmB'], { now: 0, sendBeacon });
    expect(sent(sendBeacon)).toEqual([['/warmA?warmup=1', 1], ['/warmB?warmup=1', 1]]);
  });

  it('warms an endpoint at most once per idle window, counting calls as contact', () => {
    const sendBeacon = vi.fn(() => true);
    warmAdminEndpoints(['onceA'], { now: 1000, sendBeacon });
    warmAdminEndpoints(['onceA'], { now: 1000 + IDLE_WINDOW_MS - 1, sendBeacon });
    noteEndpointContact('onceB', 1000);
    warmAdminEndpoints(['onceB'], { now: 2000, sendBeacon });
    expect(sent(sendBeacon)).toEqual([['/onceA?warmup=1', 1]]);
    warmAdminEndpoints(['onceA', 'onceB'], { now: 1000 + IDLE_WINDOW_MS, sendBeacon });
    expect(sent(sendBeacon).slice(1)).toEqual([['/onceA?warmup=1', 1], ['/onceB?warmup=1', 1]]);
  });

  it('never throws when a warm-up cannot be sent, and tries again next time', () => {
    expect(() => warmAdminEndpoints(['failA'], { now: 0, sendBeacon: () => { throw new TypeError('blocked'); } })).not.toThrow();
    expect(() => warmAdminEndpoints(['failB'], { now: 0, sendBeacon: undefined })).not.toThrow();
    warmAdminEndpoints(['failC'], { now: 0, sendBeacon: () => false });
    const sendBeacon = vi.fn(() => true);
    warmAdminEndpoints(['failA', 'failC'], { now: 1, sendBeacon });
    expect(sent(sendBeacon)).toEqual([['/failA?warmup=1', 1], ['/failC?warmup=1', 1]]);
  });

  it('warms the section an admin URL names, and nothing for other URLs', () => {
    const sendBeacon = vi.fn(() => true);
    for (const url of ['/admin', '/admin/', '/speakers', '/', '/admin/overview', '/schedule/import']) warmAdminUrl(url, { now: 0, sendBeacon });
    expect(sendBeacon).not.toHaveBeenCalled();
    warmAdminUrl('/admin/Import/abc', { now: 0, sendBeacon });
    expect(sent(sendBeacon)).toEqual([['/importRecordsCsv?warmup=1', 1]]);
    warmAdminUrl('/admin/attendees', { now: 0, sendBeacon }, '/summit/');
    warmAdminUrl('/summit/admin/attendees', { now: 0, sendBeacon }, '/summit/');
    expect(sent(sendBeacon).slice(1).map(([url]) => url)).toEqual(['/updateAttendee?warmup=1', '/resendApprovalEmail?warmup=1', '/removeUserCustomBadge?warmup=1', '/reverseUserCustomBadgeRemoval?warmup=1', '/deleteAttendee?warmup=1', '/undoApproval?warmup=1']);
  });

  it('warms nothing for a section it does not list', () => {
    const sendBeacon = vi.fn(() => true);
    warmAdminSection('constructor', { now: 0, sendBeacon });
    warmAdminSection(undefined, { now: 0, sendBeacon });
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

// Each section's routes in AdminApp.jsx, and every admin module they import,
// make only writes its SECTION_WRITES entry lists.
function routeFiles() {
  const app = readFileSync(path.join(ADMIN_DIR, 'AdminApp.jsx'), 'utf8');
  const fileOf = {};
  for (const [, name, file] of app.matchAll(/const (\w+) = lazy\(\(\) => import\('(\.\/[^']+)'\)/g)) fileOf[name] = file;
  for (const [, name, file] of app.matchAll(/import (\w+)(?:, \{[^}]*\})? from '(\.\/[^']+\.jsx?)'/g)) fileOf[name] ??= file;
  const bySection = new Map();
  for (const [, route, element] of app.matchAll(/<Route\s+path="([^"]+)"\s+element=\{([\s\S]*?)\}\s*\/>/g)) {
    const section = route.split('/')[0];
    for (const [, name] of element.matchAll(/<([A-Z]\w+)/g)) {
      if (!fileOf[name]) continue;
      if (!bySection.has(section)) bySection.set(section, new Set());
      bySection.get(section).add(path.join(ADMIN_DIR, fileOf[name]));
    }
  }
  return bySection;
}

function writesFrom(files) {
  const seen = new Set();
  const writes = new Set();
  const todo = [...files];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, name] of source.matchAll(/call\('([A-Za-z]+)'/g)) if (!isSiteReadCall(name, {})) writes.add(name);
    for (const [, spec] of source.matchAll(/(?:from |import\()'(\.{1,2}\/[^']+\.jsx?)'/g)) {
      const next = path.resolve(path.dirname(file), spec);
      if (next.startsWith(ADMIN_DIR)) todo.push(next);
    }
  }
  return writes;
}

describe('SECTION_WRITES', () => {
  it('lists every write each section can make', () => {
    const sections = routeFiles();
    for (const [section, listed] of SECTION_WRITES) {
      expect(sections.has(section), `${section} is an admin route`).toBe(true);
      const writes = writesFrom(sections.get(section));
      expect(writes.size, `${section} makes writes`).toBeGreaterThan(0);
      for (const name of writes) expect(listed, `${section} makes ${name}`).toContain(name);
    }
  });
});
