import { describe, expect, it } from 'vitest';
import { siteHasRoute } from './conferenceRoutes.js';

describe('siteHasRoute', () => {
  it('keeps every route on a conference site', () => {
    for (const path of ['schedule', 'speakers/:slug', 'tickets', 'updates']) expect(siteHasRoute(path, {})).toBe(true);
  });

  it('drops the conference routes on an organization site and keeps the rest', () => {
    const features = { events: true };
    for (const path of ['schedule/mine', 'speaker/accept', 'speakers', 'sponsors', 'attendees/:uid', 'pitch/:stepSlug?', 'registration/:stepSlug?', 'ticket/claim', '/tickets/mine', 'updates']) {
      expect(siteHasRoute(path, features), path).toBe(false);
    }
    for (const path of ['signin', 'profile', 'dashboard', 'contact', '/ticketing-policy', '*']) expect(siteHasRoute(path, features), path).toBe(true);
    expect(siteHasRoute('updates/:id', { events: true, updates: true })).toBe(true);
  });
});
