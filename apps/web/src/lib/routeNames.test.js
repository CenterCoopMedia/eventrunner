import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROUTE_NAMES } from './routeNames.js';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const routePaths = [...read('../routes.jsx').matchAll(/pageRoute\('([^']+)'/g)].map((m) => m[1]);
const shellRoutes = JSON.parse(read('../../../../firebase.json')).hosting.rewrites
  .filter((rule) => rule.destination === '/app-shell.html' && rule.source !== '/index.html')
  .map((rule) => rule.source.replace(/^\//, '').replace(/\/\*\*$/, ''))
  .filter((source) => !source.startsWith('admin'));

describe('route names (issue 957)', () => {
  it('names only routes that exist', () => {
    for (const key of Object.keys(ROUTE_NAMES)) expect(routePaths).toContain(key);
  });

  it('gives every account route the shell serves a name, or a page document names it', () => {
    // This takes the schedule's page document (RouteTitle.jsx), which the
    // build snapshot carries, so it is named from the first render.
    const derived = new Set(['schedule/mine']);
    for (const source of shellRoutes) {
      if (derived.has(source)) continue;
      const named = Object.keys(ROUTE_NAMES).some((key) => key === source || key.startsWith(`${source}/:`)
        || (source.includes('/') === false && key.startsWith(`${source}/`)));
      expect(named, source).toBe(true);
    }
  });

  it("matches the page's own title, so the tab does not change when the page renders", () => {
    const pages = {
      'tickets/status': 'TicketStatus', 'tickets/mine': 'MyTickets', 'registration/:stepSlug?': 'CompleteRegistration',
      'profile/change-requests': 'MyChangeRequests', 'profile/organization': 'OrganizationProfile',
    };
    for (const [key, page] of Object.entries(pages)) {
      const [english, spanish] = ROUTE_NAMES[key];
      expect(read(`../pages/${page}.jsx`)).toContain(spanish
        ? `useDocumentTitle(text('${english}', '${spanish}'))` : `useDocumentTitle('${english}')`);
    }
  });
});
