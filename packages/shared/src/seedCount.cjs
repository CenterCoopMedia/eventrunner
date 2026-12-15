'use strict';

// Which seeded blocks the launch check counts (#2007). Kept apart from
// seed.cjs, which the public site loads: only the admin, the functions and
// the scripts need this, and the public bundle has a size budget.

const { isStarterContent } = require('./seed.cjs');

/**
 * The blocks init builds from the event settings on every apply, keyed
 * `section.field` (scripts/lib/seed.cjs CONFIG_SEEDS builds each one). They
 * stay the seed's on purpose: an edit would stop them reading the settings.
 */
const CONFIG_SEED_KEYS = Object.freeze(new Set([
  'hero.title',
  'stats.attendees',
  'stats.sessions',
  'info.when',
  'info.where',
  'travel_venue.venue_name',
  'travel_venue.venue_address',
  'footer.contact_link',
  'contact_channels.support',
  'conduct_reporting.how_to_report',
]));

/**
 * The address a config seed falls back to when the event has no support
 * address. It is a placeholder like `[Replace]`, but stays a working link
 * shape, so isStarterContent (which hides a block on the public site) does
 * not test for it; countsAsSeeded does.
 */
const SEED_FALLBACK_EMAIL = 'support@example.org';

/** Whether init builds this block from the event settings. */
function isConfigSeed(block) {
  return CONFIG_SEED_KEYS.has(`${block?.section}.${block?.field}`);
}

/**
 * Whether a published block counts toward the launch check's seeded-content
 * row (§5.1.1) and the setup step that names it: still flagged `seeded`,
 * unless init fills it from the settings and it holds neither starter
 * text nor the fallback address (the When fact with dates). A seeded block copied from a template
 * counts until the operator publishes an edit, whatever it says.
 *
 * @param {object|null|undefined} block a live content doc
 * @returns {boolean}
 */
function countsAsSeeded(block) {
  if (block?.seeded !== true) return false;
  if (!isConfigSeed(block) || isStarterContent(block)) return true;
  return Object.values(block).some((value) => typeof value === 'string' && value.includes(SEED_FALLBACK_EMAIL));
}

module.exports = { CONFIG_SEED_KEYS, SEED_FALLBACK_EMAIL, countsAsSeeded, isConfigSeed };
