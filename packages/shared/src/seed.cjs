'use strict';

const { isSectionShown } = require('./page.cjs');

/**
 * Who seeded a document, and whether it is still the seed's.
 *
 * A seeded block carries `seeded: true`, and EDITING IT
 * CLEARS THE FLAG. That flag is what every reader of "has a human touched
 * this?" keys off — the seed's own re-run rules (scripts/lib/idempotency.cjs),
 * the launch-readiness count, the sample-content chips, and the home page's
 * live When fact (apps/web/src/pages/Home.jsx).
 *
 * THE FLAG ALONE IS NOT ENOUGH (adversarial review, 2026-09-24). The CMS
 * merged an edit onto the stored fields and carried `seeded: true` along
 * with them, so every block an operator had edited still read as the
 * seed's: a re-run of init overwrote it, and the home page replaced an
 * operator's When fact with the live range for good. The write path now
 * clears the flag, but deployments already live hold edited documents that
 * still carry it. So ownership is decided by the flag AND by who wrote the
 * document: the seed's writes carry SEED_ACTOR as `updatedBy` (drafts) and
 * `publishedBy` (live docs), and a document any other actor wrote is the
 * client's whatever its flag says. A document naming no writer at all — a
 * fixture, or data from before the publish model recorded one — is judged
 * by its flag alone.
 *
 * One rule, shared by the scripts, the functions and the web, so the three
 * cannot disagree about whose a document is.
 */

/** The actor recorded on every seeded write; not a person, and deliberately visible. */
const SEED_ACTOR = Object.freeze({ uid: 'init-event-script', email: 'init-event-script' });

/**
 * What the seeded When fact says when the event states no dates. The seed
 * writes it (scripts/lib/seed.cjs), and the home page shows it for a
 * seed-owned When fact whose live day list holds no date, so the card never
 * keeps a range the settings no longer state.
 */
const SEED_WHEN_PLACEHOLDER = '[Replace] The dates the event runs.';

/** Whether a recorded writer is the seed. Absent counts as the seed's. */
function wroteAsSeed(who) {
  return who == null || who === SEED_ACTOR.uid || who === SEED_ACTOR.email;
}

/**
 * Whether a document is still the seed's: flagged, and written by nobody
 * but the seed in the revision it describes.
 *
 * @param {object|null|undefined} doc a live doc, a draft, or a public copy
 * @returns {boolean}
 */
function isSeedOwned(doc) {
  if (doc == null || typeof doc !== 'object') return false;
  if (doc.seeded !== true) return false;
  return wroteAsSeed(doc.publishedBy) && wroteAsSeed(doc.updatedBy);
}

/**
 * The public shape of a content document: `seeded` states ownership by the
 * rule above (present and true, or absent), and the writer bookkeeping
 * that decided it stays off the public copy. Used at every boundary the
 * public site reads through — the committed snapshot, the public content
 * endpoint, and the live listener — so an operator's edit wins on every
 * path, on a deployment from before the write path cleared the flag too.
 *
 * @param {object} doc
 * @returns {object}
 */
function publicContentDoc(doc) {
  const { seeded, publishedBy, publishedByUid, updatedBy, blockVisible, ...rest } = doc;
  // A switched-off page section is not part of the public page at all. Its
  // id stays in `sectionsOff`, so a reader can tell it from a section the
  // page never had (ContentPage's venue map fallback).
  if (Array.isArray(rest.sections)) {
    const off = rest.sections.filter((section) => !isSectionShown(section)).map((section) => section?.id);
    rest.sections = rest.sections.filter(isSectionShown);
    if (off.length > 0) rest.sectionsOff = off;
  }
  return isSeedOwned(doc) ? { ...rest, seeded: true } : rest;
}

/** The mark every seeded placeholder string carries (scripts/lib/seed.cjs). */
const STARTER_MARK = '[Replace]';

/** Fields that describe a block rather than hold what it says. */
const STARTER_SKIP_FIELDS = new Set(['id', 'section', 'field', 'blockType', 'seededAt']);

/**
 * Whether a content block still holds starter text: any field the seed
 * wrote as a `[Replace]` instruction, or a seeded statistic that still
 * reads 0. The public site draws no such block, and the admin says the
 * block is hidden until it is filled in.
 *
 * @param {object|null|undefined} block a draft, a live doc, or a public copy
 * @returns {boolean}
 */
function isStarterContent(block) {
  if (block == null || typeof block !== 'object') return false;
  for (const [key, value] of Object.entries(block)) {
    if (STARTER_SKIP_FIELDS.has(key)) continue;
    if (typeof value === 'string' && value.includes(STARTER_MARK)) return true;
  }
  return block.blockType === 'stat' && block.seeded === true && String(block.value ?? '').trim() === '0';
}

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

/** Whether a string is empty or still the seed's instruction. */
function isStarterText(value) {
  return typeof value !== 'string' || value.trim() === '' || value.includes(STARTER_MARK);
}

module.exports = {
  SEED_ACTOR,
  SEED_WHEN_PLACEHOLDER,
  STARTER_MARK,
  CONFIG_SEED_KEYS,
  SEED_FALLBACK_EMAIL,
  countsAsSeeded,
  isConfigSeed,
  isSeedOwned,
  isStarterContent,
  isStarterText,
  publicContentDoc,
};
