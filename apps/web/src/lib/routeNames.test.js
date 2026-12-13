import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROUTE_NAMES, routeNameFor } from './routeNames.js';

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
    // These take their section's page document (RouteTitle.jsx) instead.
    const derived = new Set(['attendees', 'schedule/mine']);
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
      expect(read(`../pages/${page}.jsx`)).toContain(`useDocumentTitle('${ROUTE_NAMES[key][0]}')`);
    }
  });

  it('finds the name for a path, with or without its optional step', () => {
    expect(routeNameFor(ROUTE_NAMES, '/tickets/mine')).toBe('Your tickets');
    expect(routeNameFor(ROUTE_NAMES, '/speaker/profile')).toBe('Your speaker profile');
    expect(routeNameFor(ROUTE_NAMES, '/speaker/profile/details/')).toBe('Your speaker profile');
    expect(routeNameFor(ROUTE_NAMES, '/signin')).toBe('Sign in');
    expect(routeNameFor(ROUTE_NAMES, '/speaker/profile/details/more')).toBeNull();
    expect(routeNameFor(ROUTE_NAMES, '/tickets')).toBeNull();
    expect(routeNameFor(ROUTE_NAMES, '/')).toBeNull();
  });
});
