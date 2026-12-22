// Every feature switch has a What's new entry, and every entry can be drawn.
//
// The failure this stops: a feature ships off by default, and no organizer
// learns that it exists (issue #2218). Delete the coverage test when the
// entry's words live in the feature schema itself, where a key cannot be
// added without them.
import { describe, expect, it } from 'vitest';
import { KNOWN_FEATURE_KEYS } from 'shared/config';
import { DOCKET } from './AdminLayout.jsx';
import { WHATS_NEW } from './whatsNewEntries.js';

const FIELDS = ['id', 'date', 'title', 'summary', 'setup', 'needs', 'feature', 'to', 'conference'];

// Switches that organizers cannot use yet, each with its reason. The pull
// request that makes one usable removes its line here and adds its entry.
const NOT_READY = {
  events: 'Small events have no public page yet.',
};

describe('What’s new entries', () => {
  it.each(KNOWN_FEATURE_KEYS.filter((key) => !NOT_READY[key]))('tells organizers about the feature "%s"', (key) => {
    const count = WHATS_NEW.filter((entry) => entry.feature === key).length;
    expect(count, `The feature "${key}" needs one What's new entry and has ${count}. Add `
      + `apps/web/src/admin/whatsNew/<short-name>.json with "feature": "${key}". `
      + 'CONTRIBUTING.md, "Tell organizers about a feature", has the format.').toBe(1);
  });

  it('announces no feature that is not ready', () => {
    expect(WHATS_NEW.filter((entry) => NOT_READY[entry.feature]).map((entry) => entry.id)).toEqual([]);
  });

  it.each(WHATS_NEW.map((entry) => [entry.id, entry]))('%s is complete', (_id, entry) => {
    expect(Object.keys(entry).filter((field) => !FIELDS.includes(field))).toEqual([]);
    expect(new Date(entry.date).toISOString().slice(0, 10)).toBe(entry.date);
    expect(entry.title.trim() && entry.summary.trim()).toBeTruthy();
    expect([undefined, 'team', 'stripe']).toContain(entry.needs);
    // One action: the feature's switch, or the admin page where it lives.
    expect(Boolean(entry.feature)).toBe(!entry.to);
    if (entry.feature) expect(KNOWN_FEATURE_KEYS).toContain(entry.feature);
    else expect(DOCKET.flatMap((group) => group.items).map((item) => item.to)).toContain(entry.to.split('/')[0]);
  });

  it('puts the newest first', () => {
    const dates = WHATS_NEW.map((entry) => entry.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });
});
