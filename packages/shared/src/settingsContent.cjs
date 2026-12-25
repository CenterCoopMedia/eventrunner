'use strict';

// Content the site fills from its settings each time it is read, so a page
// never keeps a name, a venue or a legal notice the settings no longer state.

const { isSeedOwned } = require('./seed.cjs');
const { venueAddress } = require('./venueFields.cjs');

/** Marker text on every seeded legal clause that needs counsel's attention (scripts/lib/legal.cjs). */
const REVIEW_MARKER = '[Client legal review required]';
/** What the seeded introduction of both legal pages says until counsel approves them. */
const UNREVIEWED_SENTENCE = 'This template describes how the site works today; it has not been reviewed by counsel.';

/** Blocks init copies from the event settings, as the settings state them now. */
const FROM_SETTINGS = {
  'hero.title': (event) => event.name && { value: event.name },
  'info.where': (event) => event.venue && {
    value: event.venue.name || '[Replace] The venue’s name.',
    note: venueAddress(event.venue) || undefined,
  },
  'travel_venue.venue_name': (event) => event.venue && { value: event.venue.name || '[Replace] Venue name.' },
  'travel_venue.venue_address': (event) => event.venue && {
    value: venueAddress(event.venue) || '[Replace] Street address of the venue.',
  },
};

/** Whether a block is part of the privacy policy or the terms (scripts/lib/legal.cjs names the sections). */
function isLegalBlock(block) {
  return /^(?:privacy|terms)_/.test(block?.section ?? '');
}

/** Whether a block at this address can read the settings. */
function readsSettings({ section, field }) {
  return isLegalBlock({ section }) || Object.hasOwn(FROM_SETTINGS, `${section}.${field}`);
}

/** A legal clause without the notices that stand until counsel approves it. */
function withoutNotices(value) {
  return typeof value === 'string'
    ? value.replaceAll(` ${UNREVIEWED_SENTENCE}`, '').replaceAll(` ${REVIEW_MARKER}`, '')
    : value;
}

/**
 * A public block with what the settings say now. A block the client edited
 * reads as they wrote it, except that an approved legal page never says it
 * was not reviewed.
 *
 * @param {object} block a public copy (shared/seed publicContentDoc)
 * @param {object} event config/event
 * @returns {object}
 */
function withSettings(block, event) {
  if (isLegalBlock(block)) {
    if (event?.legal?.reviewRequired !== false || !block.value) return block;
    const approved = { ...block, value: withoutNotices(block.value) };
    const spanish = block.translations?.es;
    if (spanish?.value) {
      approved.translations = { ...block.translations, es: { ...spanish, value: withoutNotices(spanish.value) } };
    }
    return approved;
  }
  const live = isSeedOwned(block) ? FROM_SETTINGS[`${block.section}.${block.field}`]?.(event ?? {}) : null;
  if (!live) return block;
  const shown = { ...block, ...live };
  if (shown.note === undefined) delete shown.note;
  return shown;
}

module.exports = { REVIEW_MARKER, UNREVIEWED_SENTENCE, isLegalBlock, readsSettings, withSettings };
