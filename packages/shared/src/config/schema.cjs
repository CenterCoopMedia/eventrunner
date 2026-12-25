'use strict';

/**
 * Validation for the Tier B runtime config documents (ADR 0001, decision 2).
 *
 * Used by the validated admin config writers and by
 * init-event.cjs before any seed write. Each validator is total: it never
 * throws, and returns `{ ok, errors }` where every error names the
 * offending field.
 */

const { MAX_TOTAL_BADGES } = require('../badges.cjs');
const { languageConfigErrors } = require('../contentLanguages.cjs');
const { MAX_CAPTION_LENGTH, captionPlacementErrors } = require('../imageCaption.cjs');
const { safeUrlHref } = require('../urlSafety.cjs');
const { readClosesAt } = require('../pitchCall.cjs');
const { internalRoutePath } = require('../languageUrls.cjs');
const { MAX_TICKET_BUTTON_LABEL_LENGTH, REGISTER_PLACES } = require('../registration.cjs');
const { readCoOrganizers } = require('../smallEvent.cjs');
const {
  BUTTON_CORNERS, BUTTON_SIZES, TICKET_BUTTON_ALIGNS, TICKET_BUTTON_STYLES,
} = require('../buttonStyle.cjs');
const { MAX_SOCIAL_LABEL_LENGTH, httpsUrlHref, isHttpsUrl, isValidCalendarDate } = require('./values.cjs');
// Deliberately loose (local@domain.tld) — deliverability is the sender
// domain verification's job, not the schema's. This only refuses values
// that cannot be a From address at all.
const { isEmailAddress } = require('../email.cjs');
const { comingSoonPageErrors } = require('../comingSoonPageSchema.cjs');
const {
  VENUE_PLACE_KEYS,
  VENUE_MOVEMENT_KEYS,
  VENUE_MAP_KEYS,
  VENUE_MARKER_KEYS,
  PLACE_ID_RE,
  MAX_WALKING_MINUTES,
  MEDIA_LIBRARY_PREFIXES,
  storageObjectPath,
  isMediaLibraryPath,
} = require('../venue.cjs');
const {
  THEME_DOC_KEYS,
  THEME_COLOR_KEYS,
  THEME_FONT_ROLES,
  THEME_FONT_SET_IDS,
  THEME_HEADERS,
  THEME_HEADER_LOGOS,
  THEME_HERO_LOGOS,
  THEME_HERO_LAYOUTS,
  THEME_PHONE_HEADERS,
  THEME_HOME_LOOKS,
  THEME_SECTION_BANDS,
  THEME_IMAGE_TREATMENTS,
  THEME_AVATAR_STYLES,
  THEME_LOOK_SWITCHES,
  THEME_SITE_STYLE_FIELDS,
  THEME_ACCENT_WORDS_MAX,
  THEME_LOGO_ALT_MAX,
  THEME_LOGO_SLOTS,
  THEME_MOTIF_ART_SLOTS,
  THEME_MODE_POLICIES,
  THEME_RADIUS_IDS,
  THEME_DENSITIES,
  THEME_TEXTURES,
  THEME_PRESET_IDS,
  THEME_MOTIF_SET_IDS,
  THEME_NAV_PLACEMENTS,
  ADMIN_SCHEME_IDS,
  THEME_MODES,
  getPreset,
  canonicalColorKey,
  overrideTokenKey,
} = require('../theme.cjs');

/**
 * A track letter: one capital, A to Z (design brief §4.6, "lines, lettered
 * A, B, C"). One character because the letter is a wayfinding mark that has
 * to read at a glance inside a route shape, and 26 is more concurrent tracks
 * than any event this platform serves will run.
 */
const TRACK_LETTER_RE = /^[A-Z]$/;
/** Keys a `config/event.tracks[]` entry may carry. */
const TRACK_KEYS = Object.freeze(['letter', 'name']);
const HHMM_RE = /^\d{2}:\d{2}$/;

/** "17:00" as an organizer reads it: "5:00 PM". */
function clockText(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const NAIVE_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Keys `config/event.legal` may carry. */
const LEGAL_KEYS = Object.freeze([
  'operatorName',
  'postalAddressHtml',
  'supportEmail',
  'conductEmail',
  // The inbox the site's contact form sends to (issue #2099). Unset: no form.
  'contactEmail',
  'reviewRequired',
]);
/** Keys `config/event.social` may carry. */
const SOCIAL_KEYS = Object.freeze(['hashtag', 'handles']);
/**
 * Keys one `config/event.social.handles[]` entry may carry. `handle` is the
 * optional "@name" beside the service, the one thing that tells two accounts
 * on one service apart in the site footer.
 */
const SOCIAL_HANDLE_KEYS = Object.freeze(['platform', 'handle', 'url']);
/** Keys `config/event.speakerResources` may carry. */
const SPEAKER_RESOURCE_KEYS = Object.freeze(['slideTemplate']);
/** Keys one configured speaker resource link may carry. */
const SPEAKER_RESOURCE_LINK_KEYS = Object.freeze(['label', 'url']);
const MAX_SPEAKER_RESOURCE_LABEL_LENGTH = 80;
/** Keys `config/event.homePage` may carry (issue #1731). */
const HOME_PAGE_KEYS = Object.freeze(['liveUrl', 'recapUrl', 'recapLabel', 'recapLabelEs', 'nextDates', 'nextDatesEs', 'deadline']);
const HOME_DEADLINE_KEYS = Object.freeze(['label', 'labelEs', 'at']);
const MAX_HOME_PAGE_TEXT_LENGTH = 80;
// A hashtag is one word. A space would end it wherever it is posted.
const HASHTAG_RE = /^\S+$/;

// Every key config/features may carry (ADR 0001, decision 2). Unknown keys are
// rejected so a typo'd toggle fails loudly instead of silently defaulting.
const KNOWN_FEATURE_KEYS = [
  'schedule', 'speakers', 'sponsors', 'attendeeDirectory',
  'sessionBookmarks', 'sessionReactions', 'sessionMaterials',
  'badges', 'customBadges', 'liveUpdates', 'feedbackInbox',
  'schedulePdf', 'icsExport', 'calendarSync', 'updates',
  // Provisioning enables automatic approval for new Stripe sites.
  // The entitlement check uses the saved setting and the ticket's payment facts.
  // autoApproveFreeTickets also approves free and comp seats; it is off by
  // default because anyone who claims a free seat can then read the attendee list.
  'autoApproveTicketHolders', 'autoApproveFreeTickets', 'publicAttendeeProfiles',
  'coreWebVitals',
  'webmcpPublic',
  'webmcpAdmin',
  'changeRequests',
  // The private attendee feed (issue #506). Attendee reads and reports also
  // need attendeeDirectory; off by default like every non-core flag.
  'socialFeed',
  // The light event view at /low-bandwidth (issue #336).
  'lightView',
  // Small events and the organizer profile. While it is on,
  // /events and every address below it belong to the event list.
  'events',
  // The event email list of a site with small events (#2212). It does nothing
  // while `events` is off.
  'eventEmails',
];

// The approval settings belong to the organizer of one deployment: a
// template never carries them and a provisioning refresh keeps them.
const APPROVAL_FEATURE_KEYS = ['autoApproveTicketHolders', 'autoApproveFreeTickets'];

/** @param {*} v @returns {boolean} */
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * True when the string names a real IANA timezone, probed via Intl.
 * A config timezone must be accepted by the browser's Intl implementation.
 *
 * @param {*} tz
 * @returns {boolean}
 */
function isValidTimezone(tz) {
  if (!isNonEmptyString(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Keys one `config/event.milestones[]` entry may carry (issue #180). */
const MILESTONE_KEYS = Object.freeze(['label', 'date']);
/** The most milestones an event may list, and the longest name one may have. */
const MAX_MILESTONES = 20;
const MAX_MILESTONE_LABEL_LENGTH = 80;
/** The largest registration goal: past this a figure is a typo, not a plan. */
const MAX_REGISTRATION_GOAL = 1_000_000;

/**
 * THE MILESTONES (issue #180): the event's own dated markers, which the
 * admin overview lists with the days left until each one. Optional, and
 * null clears them. An array of at most MAX_MILESTONES `{ label, date }`:
 * the label a nonempty name of at most MAX_MILESTONE_LABEL_LENGTH
 * characters once trimmed, the date a real YYYY-MM-DD calendar date.
 * Readers sort them, so the stored order carries no meaning.
 *
 * UNKNOWN FIELDS ARE REFUSED BY NAME, for the reason the legal block's
 * are: config/event is merge-then-validate, so a field nothing reads would
 * be carried forward by every later save. config/event is also public
 * (firestore.rules) and ships in the generated bundle, so a milestone is
 * public text; the editor says so.
 *
 * @param {unknown} milestones
 * @param {string[]} errors appended to
 */
function validateMilestones(milestones, errors) {
  if (milestones == null) return;
  if (!Array.isArray(milestones)) {
    errors.push('milestones: must be an array or null');
    return;
  }
  if (milestones.length > MAX_MILESTONES) {
    errors.push(`milestones: must list at most ${MAX_MILESTONES} milestones, got ${milestones.length}`);
  }
  milestones.forEach((milestone, i) => {
    const at = `milestones[${i}]`;
    if (!milestone || typeof milestone !== 'object' || Array.isArray(milestone)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const key of Object.keys(milestone)) {
      if (!MILESTONE_KEYS.includes(key)) errors.push(`${at}.${key}: unknown milestone field`);
    }
    if (!isNonEmptyString(milestone.label)) {
      errors.push(`${at}.label: must be a nonempty string`);
    } else if (milestone.label.trim().length > MAX_MILESTONE_LABEL_LENGTH) {
      errors.push(`${at}.label: must be at most ${MAX_MILESTONE_LABEL_LENGTH} characters`);
    }
    if (!isValidCalendarDate(milestone.date)) {
      errors.push(`${at}.date: must match YYYY-MM-DD and name a real calendar date`);
    }
  });
}

/**
 * What the home page's first screen adds during and after the event (issue
 * #1731). Every field is optional, and the page changes only for the ones an
 * organizer fills in. A link is a page on this site or an https:// address.
 * `deadline` (issue #1739) is what the countdown points at until that moment:
 * a name and an RFC3339 instant, both or neither.
 */
function validateHomePage(homePage, errors) {
  if (homePage == null) return;
  if (typeof homePage !== 'object' || Array.isArray(homePage)) {
    errors.push('homePage: must be an object or null');
    return;
  }
  for (const key of Object.keys(homePage)) {
    if (!HOME_PAGE_KEYS.includes(key)) errors.push(`homePage.${key}: unknown home page field`);
  }
  for (const key of ['liveUrl', 'recapUrl']) {
    const url = homePage[key];
    if (url != null && !internalRoutePath(url) && !isHttpsUrl(url)) {
      errors.push(`homePage.${key}: must be a page on this site, such as /recap, or an https:// link`);
    }
  }
  // The Spanish texts are optional: without one, the Spanish page shows the other.
  for (const key of ['recapLabel', 'recapLabelEs', 'nextDates', 'nextDatesEs']) {
    const text = homePage[key];
    if (text != null && (!isNonEmptyString(text) || text.length > MAX_HOME_PAGE_TEXT_LENGTH || /[\r\n]/u.test(text))) {
      errors.push(`homePage.${key}: must be a single line of 1 to ${MAX_HOME_PAGE_TEXT_LENGTH} characters`);
    }
  }
  const { deadline } = homePage;
  if (deadline == null) return;
  if (typeof deadline !== 'object' || Array.isArray(deadline)) {
    errors.push('homePage.deadline: must be an object or null');
    return;
  }
  for (const key of Object.keys(deadline)) {
    if (!HOME_DEADLINE_KEYS.includes(key)) errors.push(`homePage.deadline.${key}: unknown deadline field`);
  }
  if (!isNonEmptyString(deadline.label) || deadline.label.length > MAX_HOME_PAGE_TEXT_LENGTH || /[\r\n]/u.test(deadline.label)) {
    errors.push(`homePage.deadline.label: name the deadline in a single line of 1 to ${MAX_HOME_PAGE_TEXT_LENGTH} characters`);
  }
  // The Spanish name is optional: without one, the Spanish page shows `label`.
  if (deadline.labelEs != null
    && (!isNonEmptyString(deadline.labelEs) || deadline.labelEs.length > MAX_HOME_PAGE_TEXT_LENGTH || /[\r\n]/u.test(deadline.labelEs))) {
    errors.push(`homePage.deadline.labelEs: must be a single line of 1 to ${MAX_HOME_PAGE_TEXT_LENGTH} characters`);
  }
  if (!readClosesAt(deadline.at)) {
    errors.push('homePage.deadline.at: give the deadline a date and a time');
  }
}

function validateFooterPageGroup(value, errors) {
  if (value == null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push('footerPageGroup: must be an object or null');
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'heading' && key !== 'pageIds') errors.push(`footerPageGroup.${key}: unknown field`);
  }
  if (value.heading != null && typeof value.heading !== 'string') {
    errors.push('footerPageGroup.heading: must be text or null');
  }
  validatePageIds(value.pageIds, 'footerPageGroup.pageIds', errors);
}

function validatePageIds(ids, name, errors) {
  if (ids != null && (!Array.isArray(ids)
    || ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(id))
    || new Set(ids).size !== ids.length)) {
    errors.push(`${name}: must list distinct page IDs or be null`);
  }
}

/**
 * Validate a config/event document (ADR 0001, decision 2).
 *
 * @param {object} event
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateEventConfig(event) {
  const errors = [];
  if (!event || typeof event !== 'object') {
    return { ok: false, errors: ['event: must be an object'] };
  }
  errors.push(...languageConfigErrors(event.contentLanguages));

  if (!isNonEmptyString(event.name)) errors.push('name: must be a nonempty string');
  if (!isNonEmptyString(event.shortName)) errors.push('shortName: must be a nonempty string');
  if (!isValidTimezone(event.timezone)) {
    errors.push(`timezone: must be a valid IANA timezone (got ${JSON.stringify(event.timezone)})`);
  }
  if (event.tagline != null && typeof event.tagline !== 'string') {
    errors.push('tagline: must be a string or absent');
  }
  if (event.historicalDemo !== undefined && typeof event.historicalDemo !== 'boolean') {
    errors.push('historicalDemo: must be a boolean or absent');
  }
  if (event.accountsDeletedOn != null && !isValidCalendarDate(event.accountsDeletedOn)) {
    errors.push('accountsDeletedOn: must match YYYY-MM-DD and name a real calendar date');
  }
  for (const key of ['conferenceDeletionSince', 'signupDeletionSince']) {
    if (event[key] != null && !Number.isFinite(Date.parse(event[key]))) errors.push(`${key}: must be an ISO time or absent`);
  }
  validateFooterPageGroup(event.footerPageGroup, errors);
  validatePageIds(event.lightViewPageIds, 'lightViewPageIds', errors);
  errors.push(...comingSoonPageErrors(event.comingSoonPage));

  if (!Array.isArray(event.days)) {
    errors.push('days: must be an array');
  } else {
    const seenIds = new Set();
    event.days.forEach((day, i) => {
      const at = `days[${i}]`;
      if (!day || typeof day !== 'object') {
        errors.push(`${at}: must be an object`);
        return;
      }
      if (!isNonEmptyString(day.id)) {
        errors.push(`${at}.id: must be a nonempty string`);
      } else if (seenIds.has(day.id)) {
        errors.push(`${at}.id: duplicate day id "${day.id}"`);
      } else {
        seenIds.add(day.id);
      }
      if (!isValidCalendarDate(day.date)) {
        errors.push(`${at}.date: must match YYYY-MM-DD and name a real calendar date`);
      }
      const startOk = typeof day.startTime === 'string' && HHMM_RE.test(day.startTime);
      const endOk = typeof day.endTime === 'string' && HHMM_RE.test(day.endTime);
      if (!startOk) errors.push(`${at}.startTime: must match HH:MM`);
      if (!endOk) errors.push(`${at}.endTime: must match HH:MM`);
      if (startOk && endOk && day.startTime >= day.endTime) {
        errors.push(`${at}: startTime must be before endTime`);
      }
    });
    // Days are listed in time order. Two entries may share a date (a main
    // day and an evening event, issue #1994) when the later one starts at or
    // after the earlier one ends. Readers take first/last for the event's
    // boundaries and tell days apart by id, never by date. Only checked
    // between entries whose fields parsed; messages name the panel's
    // "Day N" so an organizer knows which row to change.
    for (let i = 1; i < event.days.length; i++) {
      const prev = event.days[i - 1];
      const cur = event.days[i];
      if (!isValidCalendarDate(prev?.date) || !isValidCalendarDate(cur?.date)) continue;
      if (cur.date < prev.date) {
        errors.push(`days[${i}].date: Day ${i + 1} is dated before Day ${i}. List the days in date order.`);
      } else if (cur.date === prev.date
        && typeof prev.endTime === 'string' && HHMM_RE.test(prev.endTime)
        && typeof cur.startTime === 'string' && HHMM_RE.test(cur.startTime)
        && cur.startTime < prev.endTime) {
        errors.push(`days[${i}].startTime: Day ${i + 1} starts before Day ${i} ends on the same date. Start it at ${clockText(prev.endTime)} or later, or give it a later date.`);
      }
    }
  }

  // The event's concurrent tracks (design brief §4.6). Optional: an event
  // with one room runs no tracks, and every deployment made before this
  // field existed carries none. A session names a track by its LETTER
  // (cmsSchedule.track); the name lives here once, so renaming a track is
  // one edit rather than a sweep of every session.
  //
  // Array order is the order the schedule grid puts the columns in.
  if (event.tracks != null) {
    if (!Array.isArray(event.tracks)) {
      errors.push('tracks: must be an array');
    } else {
      const seenLetters = new Set();
      event.tracks.forEach((track, i) => {
        const at = `tracks[${i}]`;
        if (!track || typeof track !== 'object' || Array.isArray(track)) {
          errors.push(`${at}: must be an object`);
          return;
        }
        for (const key of Object.keys(track)) {
          if (!TRACK_KEYS.includes(key)) errors.push(`${at}.${key}: unknown track field`);
        }
        if (typeof track.letter !== 'string' || !TRACK_LETTER_RE.test(track.letter)) {
          errors.push(`${at}.letter: must be a single capital letter A-Z, got ${JSON.stringify(track.letter)}`);
        } else if (seenLetters.has(track.letter)) {
          errors.push(`${at}.letter: duplicate track letter "${track.letter}"`);
        } else {
          seenLetters.add(track.letter);
        }
        // A line is told apart by its letter AND its name (brief §4.6), so
        // an unnamed track is not a track.
        if (!isNonEmptyString(track.name)) {
          errors.push(`${at}.name: must be a nonempty string`);
        }
      });
    }
  }

  // THE MOVEMENT MODEL (design brief §4.6; shared/venue.cjs states the
  // whole contract and why each rule is there). Two lists under `venue`,
  // beside the address, because a route is a fact about a building rather
  // than about a session:
  //
  //   places[]     the named rooms a session can point at by `placeId`
  //   movements[]  one recorded move from one place to another, with the
  //                walk in whole minutes and, optionally, the step-free way
  //
  // Both optional. A venue that has surveyed nothing records nothing, and
  // the schedule then states no movement at all — which is exactly right,
  // and is why this validator never fills anything in.
  //
  // A MOVEMENT NAMING AN UNDEFINED PLACE IS REFUSED BY NAME. It is the one
  // error this shape actually invites: an operator renames a room, the
  // place id changes, and the routes that pointed at it become sentences
  // about a room that no longer exists. Refusing at the save is the only
  // place that can be caught — a renderer meeting it has nothing to say and
  // no way to say why.
  const venue = event.venue;
  if (venue != null) {
    if (typeof venue !== 'object' || Array.isArray(venue)) {
      errors.push('venue: must be an object or null');
    } else {
      if (venue.onlineUrl != null && !isHttpsUrl(venue.onlineUrl)) {
        errors.push(
          `venue.onlineUrl: must be null or an https:// URL, got ${JSON.stringify(venue.onlineUrl)}`,
        );
      }
      const placeIds = new Set();
      if (venue.places != null) {
        if (!Array.isArray(venue.places)) {
          errors.push('venue.places: must be an array');
        } else {
          venue.places.forEach((place, i) => {
            const at = `venue.places[${i}]`;
            if (!place || typeof place !== 'object' || Array.isArray(place)) {
              errors.push(`${at}: must be an object`);
              return;
            }
            for (const key of Object.keys(place)) {
              if (!VENUE_PLACE_KEYS.includes(key)) errors.push(`${at}.${key}: unknown place field`);
            }
            if (typeof place.id !== 'string' || !PLACE_ID_RE.test(place.id)) {
              errors.push(
                `${at}.id: must be lowercase letters, digits and single hyphens, ` +
                `got ${JSON.stringify(place.id)}`,
              );
            } else if (placeIds.has(place.id)) {
              errors.push(`${at}.id: duplicate place id "${place.id}"`);
            } else {
              placeIds.add(place.id);
            }
            // A place a reader cannot be told the name of is not a place.
            if (!isNonEmptyString(place.name)) {
              errors.push(`${at}.name: must be a nonempty string`);
            }
            if (place.floor != null && !isNonEmptyString(place.floor)) {
              errors.push(`${at}.floor: must be null or a nonempty string`);
            }
          });
        }
      }

      if (venue.movements != null) {
        if (!Array.isArray(venue.movements)) {
          errors.push('venue.movements: must be an array');
        } else {
          const seenPairs = new Set();
          venue.movements.forEach((movement, i) => {
            const at = `venue.movements[${i}]`;
            if (!movement || typeof movement !== 'object' || Array.isArray(movement)) {
              errors.push(`${at}: must be an object`);
              return;
            }
            for (const key of Object.keys(movement)) {
              if (!VENUE_MOVEMENT_KEYS.includes(key)) {
                errors.push(`${at}.${key}: unknown movement field`);
              }
            }
            for (const end of ['from', 'to']) {
              const id = movement[end];
              if (typeof id !== 'string' || !PLACE_ID_RE.test(id)) {
                errors.push(`${at}.${end}: must be a place id, got ${JSON.stringify(id)}`);
              } else if (!placeIds.has(id)) {
                errors.push(
                  `${at}.${end}: "${id}" is not one of this venue's places — ` +
                  'add it to venue.places, or correct the id',
                );
              }
            }
            // A move that starts and ends in the same place is not a move,
            // and a reader told to transfer to the room they are in has
            // been sent somewhere by a page that knows better.
            if (typeof movement.from === 'string' && movement.from === movement.to) {
              errors.push(`${at}.to: choose a different destination`);
            }
            // ONE-WAY, so the pair is ordered: A→B and B→A are two records
            // and both are welcome. Two records of the SAME direction are
            // two answers to one question, and the renderer would take
            // whichever came first.
            const pair = `${movement.from}\u0000${movement.to}`;
            if (typeof movement.from === 'string' && typeof movement.to === 'string') {
              if (seenPairs.has(pair)) {
                errors.push(`${at}.to: this one-way route is already recorded`);
              } else {
                seenPairs.add(pair);
              }
            }
            // Whole minutes, and zero is a real answer: some rooms are
            // across the corridor. The upper bound catches the typo —
            // a 600-minute walk between two rooms is a 6 that slipped.
            const minutes = movement.walkingMinutes;
            if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_WALKING_MINUTES) {
              errors.push(
                `${at}.walkingMinutes: must be a whole number of minutes from 0 to ` +
                `${MAX_WALKING_MINUTES}, got ${JSON.stringify(minutes)}`,
              );
            }
            // Absent means the venue has not surveyed a step-free route,
            // which the site states as silence. It must never be stored as
            // an empty string, because an empty assurance renders as one.
            if (movement.accessibleRoute != null && !isNonEmptyString(movement.accessibleRoute)) {
              errors.push(`${at}.accessibleRoute: must be null or a nonempty string`);
            }
          });
        }
      }

      // THE MAP: an uploaded picture of the building, its alt text, and
      // where the places above sit on it (shared/venue.cjs states the whole
      // contract). Optional — a venue with no uploaded map records none.
      //
      // TWO REFUSALS CARRY THE WHOLE FEATURE. An image with no alt text is
      // refused, because it renders for the readers who can see it and
      // states nothing to the ones who cannot, and the save is the last
      // moment somebody can still type the sentence. A marker naming an
      // undefined place is refused BY NAME, for the same reason a movement
      // is: the operator renamed a room, and a coordinate now points at
      // nothing.
      const map = venue.map;
      if (map != null) {
        if (typeof map !== 'object' || Array.isArray(map)) {
          errors.push('venue.map: must be an object or null');
        } else {
          for (const key of Object.keys(map)) {
            if (!VENUE_MAP_KEYS.includes(key)) errors.push(`venue.map.${key}: unknown map field`);
          }
          errors.push(...captionPlacementErrors(map, 'venue.map.'));
          if (map.caption !== undefined && (typeof map.caption !== 'string' || map.caption.trim().length > MAX_CAPTION_LENGTH)) {
            errors.push(`venue.map.caption: use at most ${MAX_CAPTION_LENGTH} characters.`);
          }
          // The stored value is a Storage object path, not a download URL —
          // the same identity the media library and theme.logos speak. A URL
          // pasted in here would render as a broken image on the public
          // page, so it is refused where somebody can still fix it.
          if (!isNonEmptyString(map.image)) {
            errors.push('venue.map.image: must be a nonempty storage path');
          } else if (!storageObjectPath(map.image)) {
            errors.push(
              'venue.map.image: must be a storage object path from the media library, ' +
              'not a URL',
            );
          } else if (!isMediaLibraryPath(storageObjectPath(map.image))) {
            // The other namespaces are not the library's to publish from —
            // a profile photo is owner bound, session materials are closed
            // to public reads, and neither is a picture of a building.
            errors.push(
              `venue.map.image: must be under ${MEDIA_LIBRARY_PREFIXES.join(' or ')} — ` +
              'choose the image from the media library',
            );
          }
          if (!isNonEmptyString(map.alt)) {
            errors.push(
              'venue.map.alt: must be a nonempty string describing what the map shows',
            );
          }
          if (map.markers != null) {
            if (!Array.isArray(map.markers)) {
              errors.push('venue.map.markers: must be an array');
            } else {
              const markedPlaces = new Set();
              map.markers.forEach((marker, i) => {
                const at = `venue.map.markers[${i}]`;
                if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
                  errors.push(`${at}: must be an object`);
                  return;
                }
                for (const key of Object.keys(marker)) {
                  if (!VENUE_MARKER_KEYS.includes(key)) {
                    errors.push(`${at}.${key}: unknown marker field`);
                  }
                }
                const placeId = marker.placeId;
                if (typeof placeId !== 'string' || !PLACE_ID_RE.test(placeId)) {
                  errors.push(`${at}.placeId: must be a place id, got ${JSON.stringify(placeId)}`);
                } else if (!placeIds.has(placeId)) {
                  errors.push(
                    `${at}.placeId: "${placeId}" is not one of this venue's places — ` +
                    'add it to venue.places, or correct the id',
                  );
                } else if (markedPlaces.has(placeId)) {
                  errors.push(
                    `${at}.placeId: "${placeId}" is already marked on this map — ` +
                    'a room sits in one spot',
                  );
                } else {
                  markedPlaces.add(placeId);
                }
                // Percentages of the image's own width and height, so the
                // marker stays put at every size the picture is served at.
                // 0 and 100 are the edges and both are real answers.
                for (const axis of ['x', 'y']) {
                  const value = marker[axis];
                  if (typeof value !== 'number' || !Number.isFinite(value)
                    || value < 0 || value > 100) {
                    errors.push(
                      `${at}.${axis}: must be a number from 0 to 100 (a percentage of the ` +
                      `image), got ${JSON.stringify(value)}`,
                    );
                  }
                }
              });
            }
          }
        }
      }
    }
  }

  // sender is email/send.cjs's From-address source: a config/event without
  // a usable sender.email silently kills OTP delivery, so the shape is
  // required here, not left to the mail path to discover at send time.
  const sender = event.sender;
  if (!sender || typeof sender !== 'object' || Array.isArray(sender)) {
    errors.push('sender: must be an object');
  } else {
    if (!isEmailAddress(sender.email)) {
      errors.push('sender.email: must be an email address');
    }
    if (sender.name != null && !isNonEmptyString(sender.name)) {
      errors.push('sender.name: must be null or a nonempty string');
    }
    if (sender.replyTo != null && !isEmailAddress(sender.replyTo)) {
      errors.push('sender.replyTo: must be null or an email address');
    }
  }

  validateMilestones(event.milestones, errors);
  validateHomePage(event.homePage, errors);
  // The partners the site credits as organizers: the same list a small event has (#2389).
  readCoOrganizers(event.coOrganizers, errors);

  const reg = event.registration;
  if (reg != null) {
    if (typeof reg !== 'object') {
      errors.push('registration: must be an object or null');
    } else {
      for (const key of ['opensAt', 'closesAt']) {
        const v = reg[key];
        if (v != null && (typeof v !== 'string' || !NAIVE_ISO_RE.test(v))) {
          errors.push(`registration.${key}: must be null or a naive ISO datetime "YYYY-MM-DDTHH:MM(:SS)"`);
        }
      }
      const opensOk = typeof reg.opensAt === 'string' && NAIVE_ISO_RE.test(reg.opensAt);
      const closesOk = typeof reg.closesAt === 'string' && NAIVE_ISO_RE.test(reg.closesAt);
      if (opensOk && closesOk && reg.opensAt >= reg.closesAt) {
        errors.push('registration: opensAt must be before closesAt');
      }
      // THE REGISTRATION ACTION (M7 issue 8). Two fields, both optional and
      // both nullable, because a provider that sells no tickets and a client
      // who has not been handed a link yet are the ordinary starting state:
      //
      //   externalUrl   where the action sends a reader. This is the same
      //                 field the manual ticket provider already reads for
      //                 its "some clients register through their own form"
      //                 email (functions/src/ticketing/providers/manual.cjs),
      //                 so the destination in that email and the destination
      //                 on the page are one value and cannot disagree.
      //   actionLabel   what the control says. Absent means the site's own
      //                 stated wording stands in; it is never stored empty,
      //                 because an empty label draws a blank control.
      //
      // Validated here rather than at the renderer because a destination
      // reaching the page at all is the thing worth refusing: a control the
      // site draws itself must not be able to carry a javascript: or a
      // plain-http target, and the save is the only moment that can say so
      // while an operator is still looking at the field.
      if (reg.externalUrl != null && !isHttpsUrl(reg.externalUrl)) {
        errors.push(
          'registration.externalUrl: must be null or an https:// URL, got ' +
          `${JSON.stringify(reg.externalUrl)}`,
        );
      }
      if (reg.registerAt != null && !REGISTER_PLACES.includes(reg.registerAt)) {
        errors.push(`registration.registerAt: must be ${REGISTER_PLACES.join(', ')} or null`);
      }
      if (reg.registerAt === 'link' && reg.externalUrl == null) {
        errors.push('registration.externalUrl: add the link where people register, or choose another place');
      }
      if (reg.requestEmails != null && typeof reg.requestEmails !== 'boolean') {
        errors.push('registration.requestEmails: must be true, false or null');
      }
      if (reg.actionLabel != null && !isNonEmptyString(reg.actionLabel)) {
        errors.push('registration.actionLabel: must be null or a nonempty string');
      }
      if (reg.ticketButtonLabel != null && (!isNonEmptyString(reg.ticketButtonLabel)
        || reg.ticketButtonLabel.length > MAX_TICKET_BUTTON_LABEL_LENGTH || /[\r\n]/u.test(reg.ticketButtonLabel))) {
        errors.push(`registration.ticketButtonLabel: must be null or a single line of 1 to ${MAX_TICKET_BUTTON_LABEL_LENGTH} characters`);
      }
      // The ticket button's look (issue #1619): each a choice from its list,
      // or null for the look the site draws without one.
      for (const [key, choices] of [
        ['ticketButtonStyle', TICKET_BUTTON_STYLES],
        ['ticketButtonSize', BUTTON_SIZES],
        ['ticketButtonCorners', BUTTON_CORNERS],
        ['ticketButtonAlign', TICKET_BUTTON_ALIGNS],
      ]) {
        if (reg[key] != null && !choices.includes(reg[key])) {
          errors.push(`registration.${key}: must be ${choices.join(', ')} or null`);
        }
      }
      // THE REGISTRATION GOAL (issue #180): how many approved accounts the
      // organizer is aiming for, which the overview sets against the
      // approved count. A whole number, or null for no goal.
      if (reg.goal != null
        && (!Number.isInteger(reg.goal) || reg.goal < 1 || reg.goal > MAX_REGISTRATION_GOAL)) {
        errors.push(
          `registration.goal: must be null or a whole number from 1 to ${MAX_REGISTRATION_GOAL}, ` +
          `got ${JSON.stringify(reg.goal)}`,
        );
      }
    }
  }

  // THE LEGAL BLOCK. Optional, and so is every field in it:
  // init seeds the block and an admin edits it. What IS checked is what a
  // reader meets. The support address becomes the footer's `mailto:` link
  // and the `support_email` token in every email, and the seeded conduct
  // page prints the conduct address, so a value that is not an address is
  // refused here rather than sent. An empty string is accepted beside null
  // because it is what init seeds for an address nobody answered, and every
  // reader of these fields already treats it as "not set".
  //
  // UNKNOWN FIELDS ARE REFUSED BY NAME. config/event is merge-then-validate
  // (functions/src/admin/config.cjs), so a field nothing reads, once
  // written, would be carried forward by every later save.
  const legal = event.legal;
  if (legal != null) {
    if (typeof legal !== 'object' || Array.isArray(legal)) {
      errors.push('legal: must be an object or null');
    } else {
      for (const key of Object.keys(legal)) {
        if (!LEGAL_KEYS.includes(key)) errors.push(`legal.${key}: unknown legal field`);
      }
      for (const key of ['operatorName', 'postalAddressHtml']) {
        if (legal[key] != null && typeof legal[key] !== 'string') {
          errors.push(`legal.${key}: must be null or a string`);
        }
      }
      for (const key of ['supportEmail', 'conductEmail', 'contactEmail']) {
        const value = legal[key];
        if (value != null && value !== '' && !isEmailAddress(value)) {
          errors.push(`legal.${key}: must be null or an email address, got ${JSON.stringify(value)}`);
        }
      }
      // The launch-readiness row reads `=== false`, so anything else is
      // "not reviewed" there; a stored non-boolean would only hide that.
      if (legal.reviewRequired != null && typeof legal.reviewRequired !== 'boolean') {
        errors.push('legal.reviewRequired: must be a boolean');
      }
    }
  }

  // THE SOCIAL BLOCK: the event's own accounts, which the
  // site footer and the email footer both list, and a hashtag.
  //
  // A HANDLE'S LINK IS CHECKED WITH shared/urlSafety, NOT A RULE OF ITS OWN.
  // It is a link that leaves the site, which is exactly the question
  // safeUrlHref answers for every other such link: an absolute http(s) URL,
  // with the scheme's two slashes. `javascript:`, a relative path, and
  // `https:example.org` (which a browser resolves against the event's own
  // page) are all refused. Plain http is allowed, as it is for any link an
  // operator types: this is the operator's own content, not an action the
  // site draws.
  //
  // The service name and the handle are capped at MAX_SOCIAL_LABEL_LENGTH,
  // the length the footer would otherwise cut them to. Refusing a longer one
  // here says so while the operator can still fix it.
  const social = event.social;
  if (social != null) {
    if (typeof social !== 'object' || Array.isArray(social)) {
      errors.push('social: must be an object or null');
    } else {
      for (const key of Object.keys(social)) {
        if (!SOCIAL_KEYS.includes(key)) errors.push(`social.${key}: unknown social field`);
      }
      if (social.hashtag != null
        && (typeof social.hashtag !== 'string' || !HASHTAG_RE.test(social.hashtag))) {
        errors.push(
          `social.hashtag: must be null or one word with no spaces, got ${JSON.stringify(social.hashtag)}`,
        );
      }
      if (social.handles != null) {
        if (!Array.isArray(social.handles)) {
          errors.push('social.handles: must be an array');
        } else {
          const seen = new Set();
          social.handles.forEach((entry, i) => {
            const at = `social.handles[${i}]`;
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
              errors.push(`${at}: must be an object`);
              return;
            }
            for (const key of Object.keys(entry)) {
              if (!SOCIAL_HANDLE_KEYS.includes(key)) errors.push(`${at}.${key}: unknown handle field`);
            }
            // A link with no name is a link a reader cannot choose.
            if (!isNonEmptyString(entry.platform)) {
              errors.push(`${at}.platform: must be a nonempty string`);
            } else if (entry.platform.trim().length > MAX_SOCIAL_LABEL_LENGTH) {
              errors.push(`${at}.platform: must be at most ${MAX_SOCIAL_LABEL_LENGTH} characters`);
            }
            if (entry.handle != null) {
              if (!isNonEmptyString(entry.handle)) {
                errors.push(`${at}.handle: must be null or a nonempty string`);
              } else if (entry.handle.trim().length > MAX_SOCIAL_LABEL_LENGTH) {
                errors.push(`${at}.handle: must be at most ${MAX_SOCIAL_LABEL_LENGTH} characters`);
              }
            }
            const href = safeUrlHref(entry.url);
            if (!href) {
              errors.push(
                `${at}.url: must be an absolute http:// or https:// link, got ${JSON.stringify(entry.url)}`,
              );
            } else if (isNonEmptyString(entry.platform)) {
              // One account listed twice is one link printed twice. The
              // footer would drop the repeat; the save says so instead.
              const account = `${entry.platform.trim()}\u0000${href}`;
              if (seen.has(account)) {
                errors.push(`${at}.url: this ${entry.platform.trim()} account is already listed`);
              } else {
                seen.add(account);
              }
            }
          });
        }
      }
    }
  }

  // THE SPEAKER RESOURCE BLOCK (issue #215): optional links supplied by an
  // operator. Seeded CMS pages provide their own labels and paths; this
  // block only carries resources that have no CMS page of their own.
  //
  // The URL uses the same shared safety rule as every other operator link.
  // Both this validator and the renderer call safeUrlHref, so the browser is
  // sent to the exact canonical href that passed validation.
  const speakerResources = event.speakerResources;
  if (speakerResources != null) {
    if (typeof speakerResources !== 'object' || Array.isArray(speakerResources)) {
      errors.push('speakerResources: must be an object or null');
    } else {
      for (const key of Object.keys(speakerResources)) {
        if (!SPEAKER_RESOURCE_KEYS.includes(key)) {
          errors.push(`speakerResources.${key}: unknown speaker resource field`);
        }
      }
      const slideTemplate = speakerResources.slideTemplate;
      if (slideTemplate != null) {
        if (typeof slideTemplate !== 'object' || Array.isArray(slideTemplate)) {
          errors.push('speakerResources.slideTemplate: must be an object or null');
        } else {
          for (const key of Object.keys(slideTemplate)) {
            if (!SPEAKER_RESOURCE_LINK_KEYS.includes(key)) {
              errors.push(`speakerResources.slideTemplate.${key}: unknown resource link field`);
            }
          }
          if (!isNonEmptyString(slideTemplate.label)) {
            errors.push('speakerResources.slideTemplate.label: must be a nonempty string');
          } else if (slideTemplate.label.trim().length > MAX_SPEAKER_RESOURCE_LABEL_LENGTH) {
            errors.push(
              `speakerResources.slideTemplate.label: must be at most ${MAX_SPEAKER_RESOURCE_LABEL_LENGTH} characters`,
            );
          }
          if (!safeUrlHref(slideTemplate.url)) {
            errors.push(
              'speakerResources.slideTemplate.url: must be an absolute http:// or https:// link',
            );
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validate a config/theme document.
 *
 * `config/theme` is a whole-document replace: the admin editor always
 * sends the complete document, and the write path stores exactly what it
 * validates. So the validator names every field it will accept and rejects
 * anything else BY NAME, the way `validatePageDoc` does. An authenticated
 * caller must not be able to persist a field nothing reads, or an enum
 * value the generator would silently ignore.
 *
 * Every value under theme.colors must be a hex color (#RGB or #RRGGBB) —
 * hex-only because the values are injected into generated CSS custom
 * properties.
 *
 * @param {object} theme
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateTheme(theme) {
  const errors = [];
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) {
    return { ok: false, errors: ['theme: must be an object'] };
  }

  for (const key of Object.keys(theme)) {
    if (!THEME_DOC_KEYS.includes(key)) {
      errors.push(`theme.${key}: unknown config/theme field`);
    }
  }

  if (theme.colors == null || typeof theme.colors !== 'object' || Array.isArray(theme.colors)) {
    errors.push('theme.colors: must be an object');
  } else {
    for (const [key, value] of Object.entries(theme.colors)) {
      if (!THEME_COLOR_KEYS.includes(canonicalColorKey(key))) {
        errors.push(`theme.colors.${key}: unknown color role`);
        continue;
      }
      if (typeof value !== 'string' || !HEX_COLOR_RE.test(value)) {
        errors.push(`theme.colors.${key}: must be a hex color (#RGB or #RRGGBB), got ${JSON.stringify(value)}`);
      }
    }
  }

  // Font ROLES, and only bundled set ids (ADR 0001, decision 10). A client names a set;
  // a client never supplies a font URL. The retired `accent` role is gone:
  // PR2 removed the `--font-accent` alias (brief §3.2, §7), and Zine's
  // handwritten callout runs on the `--callout-font` component token.
  if (theme.fonts != null) {
    if (typeof theme.fonts !== 'object' || Array.isArray(theme.fonts)) {
      errors.push('theme.fonts: must be an object');
    } else {
      for (const [role, setId] of Object.entries(theme.fonts)) {
        if (!THEME_FONT_ROLES.includes(role)) {
          errors.push(
            `theme.fonts.${role}: unknown font role (expected ${THEME_FONT_ROLES.join(', ')})`,
          );
          continue;
        }
        if (!THEME_FONT_SET_IDS.includes(setId)) {
          errors.push(
            `theme.fonts.${role}: must be a bundled font set id ` +
            `(${THEME_FONT_SET_IDS.join(', ')}), got ${JSON.stringify(setId)}`,
          );
        }
      }
    }
  }

  if (theme.hyphenateWords != null && typeof theme.hyphenateWords !== 'boolean') {
    errors.push('theme.hyphenateWords: must be true or false');
  }
  for (const field of ['nameplateMark', ...Object.keys(THEME_LOOK_SWITCHES)]) {
    if (theme[field] != null && typeof theme[field] !== 'boolean') {
      errors.push(`theme.${field}: must be true or false`);
    }
  }

  // The preset (brief §4). `data-theme` carries this id, and it is the base
  // every other theme field refines.
  if (theme.preset != null && !THEME_PRESET_IDS.includes(theme.preset)) {
    errors.push(
      `theme.preset: must be one of ${THEME_PRESET_IDS.join(', ')}, ` +
      `got ${JSON.stringify(theme.preset)}`,
    );
  }

  // The curated option picks (brief §4, §5.2). A group and a choice id are
  // both rejected by name, so a stale pick fails loudly at the editor rather
  // than degrading silently in the generator.
  if (theme.optionPicks != null) {
    if (typeof theme.optionPicks !== 'object' || Array.isArray(theme.optionPicks)) {
      errors.push('theme.optionPicks: must be an object');
    } else {
      const preset = THEME_PRESET_IDS.includes(theme.preset) ? getPreset(theme.preset) : null;
      for (const [group, choiceId] of Object.entries(theme.optionPicks)) {
        if (!preset) {
          errors.push(`theme.optionPicks.${group}: theme.preset must name a preset first`);
          continue;
        }
        const spec = preset.options?.[group];
        if (!spec) {
          errors.push(
            `theme.optionPicks.${group}: the ${preset.id} preset has no option group ` +
            `by that name (expected ${Object.keys(preset.options || {}).join(', ')})`,
          );
          continue;
        }
        const offered = (spec.choices || []).map((choice) => choice.id);
        if (!offered.includes(choiceId)) {
          errors.push(
            `theme.optionPicks.${group}: must be one of ${offered.join(', ')}, ` +
            `got ${JSON.stringify(choiceId)}`,
          );
        }
      }
    }
  }

  // Per-mode raw token overrides — the advanced path (brief §5.2). Only the
  // two modes, and only tokens the system actually resolves: an operator
  // may name the role (`ink`) or the custom property (`--brand-ink-rgb`),
  // and anything else is rejected by name so a typo never persists as a
  // field nothing reads.
  if (theme.tokens != null) {
    if (typeof theme.tokens !== 'object' || Array.isArray(theme.tokens)) {
      errors.push('theme.tokens: must be an object');
    } else {
      for (const [mode, overrides] of Object.entries(theme.tokens)) {
        if (!THEME_MODES.includes(mode)) {
          errors.push(
            `theme.tokens.${mode}: unknown mode (expected ${THEME_MODES.join(', ')})`,
          );
          continue;
        }
        if (overrides == null) continue;
        if (typeof overrides !== 'object' || Array.isArray(overrides)) {
          errors.push(`theme.tokens.${mode}: must be an object`);
          continue;
        }
        for (const [name, value] of Object.entries(overrides)) {
          if (!overrideTokenKey(name)) {
            errors.push(`theme.tokens.${mode}.${name}: not an overridable color token`);
            continue;
          }
          if (typeof value !== 'string' || !HEX_COLOR_RE.test(value)) {
            errors.push(
              `theme.tokens.${mode}.${name}: must be a hex color (#RGB or #RRGGBB), ` +
              `got ${JSON.stringify(value)}`,
            );
          }
        }
      }
    }
  }

  // The motif set the root element switches to (brief §3.8).
  if (theme.motifSet != null && !THEME_MOTIF_SET_IDS.includes(theme.motifSet)) {
    errors.push(
      `theme.motifSet: must be one of ${THEME_MOTIF_SET_IDS.join(', ')}, ` +
      `got ${JSON.stringify(theme.motifSet)}`,
    );
  }

  // The client's main brand colour (owner review, 2026-08-27). It is the
  // ONE colour decision the normal workflow asks for: the supporting brand
  // steps are derived from it in both modes, contrast-safe by construction
  // (shared/theme deriveBrandSteps), and the admin position marker takes the
  // resolved value with its own legibility floor. There is no separate
  // adminAccent field any more, so a document carrying one is rejected by
  // name like any other unknown field.
  if (theme.brandColor != null
    && (typeof theme.brandColor !== 'string' || !HEX_COLOR_RE.test(theme.brandColor))) {
    errors.push(
      'theme.brandColor: must be a hex color (#RGB or #RRGGBB), ' +
      `got ${JSON.stringify(theme.brandColor)}`,
    );
  }

  const enums = [
    ['texture', THEME_TEXTURES],
    ['radius', THEME_RADIUS_IDS],
    ['density', THEME_DENSITIES],
    ['mode', THEME_MODE_POLICIES],
    // Where the site puts its navigation. Site-level, because a shell that
    // moves between pages stops being a shell (shared/theme
    // THEME_NAV_PLACEMENTS). Optional: a document that says nothing leaves
    // the placement to whatever a page document already stored, and then to
    // the default.
    ['navPlacement', THEME_NAV_PLACEMENTS],
    ['header', THEME_HEADERS],
    // What the header shows: the name, the primary logo, or both (#1167).
    ['headerLogo', THEME_HEADER_LOGOS],
    // Where the home hero shows the logo (#1167).
    ['heroLogo', THEME_HERO_LOGOS],
    // Whether the hero's picture sits beside the copy or behind it.
    ['heroLayout', THEME_HERO_LAYOUTS],
    // The header below 640px (#2055).
    ['phoneHeader', THEME_PHONE_HEADERS],
    // The home page below the hero (#2055).
    ['homeLook', THEME_HOME_LOOKS],
    // The admin's colours: the brand colour, or one house scheme by id.
    // Optional: a document that says nothing follows the brand colour.
    ['adminScheme', ADMIN_SCHEME_IDS],
    // The inverse band and the photo treatment (shared/themeAppearance).
    ['sectionBand', THEME_SECTION_BANDS],
    ['imageTreatment', THEME_IMAGE_TREATMENTS],
    // The stand-in for a person with no photo (#1830).
    ['avatarStyle', THEME_AVATAR_STYLES],
    // The public-site style (#2055).
    ...Object.entries(THEME_SITE_STYLE_FIELDS),
  ];
  for (const [field, allowed] of enums) {
    if (theme[field] == null) continue;
    if (!allowed.includes(theme[field])) {
      errors.push(
        `theme.${field}: must be one of ${allowed.join(', ')}, got ${JSON.stringify(theme[field])}`,
      );
    }
  }

  if (theme.heroFade != null
    && !(Number.isInteger(theme.heroFade) && theme.heroFade >= 0 && theme.heroFade <= 100)) {
    errors.push(`theme.heroFade: must be a whole number from 0 to 100, got ${JSON.stringify(theme.heroFade)}`);
  }

  if (theme.logos != null) {
    if (typeof theme.logos !== 'object' || Array.isArray(theme.logos)) {
      errors.push('theme.logos: must be an object');
    } else {
      for (const [slot, value] of Object.entries(theme.logos)) {
        if (!THEME_LOGO_SLOTS.includes(slot)) {
          errors.push(`theme.logos.${slot}: unknown logo slot`);
          continue;
        }
        if (!isNonEmptyString(value)) {
          errors.push(`theme.logos.${slot}: must be a nonempty storage path`);
        }
      }
    }
  }

  if (theme.motifArt != null) {
    if (typeof theme.motifArt !== 'object' || Array.isArray(theme.motifArt)) {
      errors.push('theme.motifArt: must be an object');
    } else {
      for (const [slot, value] of Object.entries(theme.motifArt)) {
        if (!THEME_MOTIF_ART_SLOTS.includes(slot)) {
          errors.push(`theme.motifArt.${slot}: unknown motif slot`);
        } else if (!isNonEmptyString(value)) {
          errors.push(`theme.motifArt.${slot}: must be a nonempty storage path`);
        }
      }
    }
  }

  // The footer logo switch and the logo's description (#1167). A blank
  // description is stored as '' so it overrides an older snapshot's text;
  // the event name stands in for it.
  if (theme.footerLogo != null && typeof theme.footerLogo !== 'boolean') {
    errors.push(`theme.footerLogo: must be true or false, got ${JSON.stringify(theme.footerLogo)}`);
  }
  // The headline words the handwritten accent marks (#2055). Free text the
  // page matches to the headline; one it no longer holds marks the last
  // word, so only its shape is checked here.
  if (theme.headlineAccentWords != null) {
    if (typeof theme.headlineAccentWords !== 'string' || theme.headlineAccentWords.trim() !== theme.headlineAccentWords) {
      errors.push('theme.headlineAccentWords: must be a string without surrounding spaces');
    } else if (theme.headlineAccentWords.length > THEME_ACCENT_WORDS_MAX) {
      errors.push(`theme.headlineAccentWords: must be at most ${THEME_ACCENT_WORDS_MAX} characters`);
    }
  }

  if (theme.headlineAccentOwnLine != null && typeof theme.headlineAccentOwnLine !== 'boolean') {
    errors.push(`theme.headlineAccentOwnLine: must be true or false, got ${JSON.stringify(theme.headlineAccentOwnLine)}`);
  }

  if (theme.logoAlt != null) {
    if (typeof theme.logoAlt !== 'string' || theme.logoAlt.trim() !== theme.logoAlt) {
      errors.push('theme.logoAlt: must be a string without surrounding spaces');
    } else if (theme.logoAlt.length > THEME_LOGO_ALT_MAX) {
      errors.push(`theme.logoAlt: must be at most ${THEME_LOGO_ALT_MAX} characters`);
    }
  }

  if (theme.placeholderLogos != null) {
    if (!Array.isArray(theme.placeholderLogos)) {
      errors.push('theme.placeholderLogos: must be an array');
    } else {
      for (const [i, slot] of theme.placeholderLogos.entries()) {
        if (!THEME_LOGO_SLOTS.includes(slot)) {
          errors.push(`theme.placeholderLogos[${i}]: unknown logo slot ${JSON.stringify(slot)}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validate a config/badges document:
 * `{ categories: [{ id, label, maxPicks, badges: [{ id, label, ... }] }] }`.
 * Category ids unique, badge ids unique across all categories, maxPicks a
 * positive integer, and the total a user could ever have stored at once
 * bounded by MAX_TOTAL_BADGES.
 * An optional customBadgeBlockList must be an array of strings.
 *
 * The total cap check exists because `firestore.rules` caps a stored `badges`
 * array at MAX_TOTAL_BADGES entries (it cannot read this config to check
 * membership, so it can only bound the array's size) — without this check
 * an operator could configure e.g. one category with maxPicks 41, the
 * picker would let an attendee select all 41, and the save would fail at
 * the rules boundary with a generic error the attendee cannot act on. The
 * bound is the sum, across categories, of `min(maxPicks, badge count)` —
 * the actual maximum number of ids an attendee could ever have selected at
 * once — not the total number of badges configured, since a category can
 * offer far more badges than its maxPicks lets anyone pick.
 *
 * @param {object} badges
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateBadgesConfig(badges) {
  const errors = [];
  if (!badges || typeof badges !== 'object') {
    return { ok: false, errors: ['badges: must be an object'] };
  }
  if (!Array.isArray(badges.categories)) {
    return { ok: false, errors: ['badges.categories: must be an array'] };
  }
  if (badges.customBadgeBlockList !== undefined) {
    if (!Array.isArray(badges.customBadgeBlockList)) {
      errors.push('badges.customBadgeBlockList: must be an array');
    } else {
      badges.customBadgeBlockList.forEach((word, i) => {
        if (typeof word !== 'string') {
          errors.push(`badges.customBadgeBlockList[${i}]: must be a string`);
        }
      });
    }
  }
  // The policy version the block list belongs to (ADR 0011 section 2).
  // Recorded on each staff removal decision.
  if (badges.customBadgePolicyVersion !== undefined && badges.customBadgePolicyVersion !== null) {
    const version = badges.customBadgePolicyVersion;
    if (typeof version !== 'string' || !version.trim() || version.length > 64) {
      errors.push('badges.customBadgePolicyVersion: must be a non-empty string of at most 64 characters');
    }
  }
  const categoryIds = new Set();
  const badgeIds = new Set();
  let maxSelectable = 0;
  badges.categories.forEach((cat, i) => {
    const at = `badges.categories[${i}]`;
    if (!cat || typeof cat !== 'object') {
      errors.push(`${at}: must be an object`);
      return;
    }
    if (!isNonEmptyString(cat.id)) {
      errors.push(`${at}.id: must be a nonempty string`);
    } else if (categoryIds.has(cat.id)) {
      errors.push(`${at}.id: duplicate category id "${cat.id}"`);
    } else {
      categoryIds.add(cat.id);
    }
    if (!Number.isInteger(cat.maxPicks) || cat.maxPicks < 1) {
      errors.push(`${at}.maxPicks: must be a positive integer`);
    }
    if (!Array.isArray(cat.badges)) {
      errors.push(`${at}.badges: must be an array`);
      return;
    }
    cat.badges.forEach((badge, j) => {
      const bat = `${at}.badges[${j}]`;
      if (!badge || typeof badge !== 'object' || !isNonEmptyString(badge.id)) {
        errors.push(`${bat}.id: must be a nonempty string`);
        return;
      }
      if (badgeIds.has(badge.id)) {
        errors.push(`${bat}.id: duplicate badge id "${badge.id}"`);
      } else {
        badgeIds.add(badge.id);
      }
    });
    const cap = Number.isInteger(cat.maxPicks) && cat.maxPicks > 0 ? cat.maxPicks : cat.badges.length;
    maxSelectable += Math.min(cap, cat.badges.length);
  });
  if (maxSelectable > MAX_TOTAL_BADGES) {
    errors.push(
      // No one field holds the total; the badge settings show it under the categories (#2616).
      `badges: An attendee could choose ${maxSelectable} badges across all categories, over the platform limit of ` +
        `${MAX_TOTAL_BADGES}. Lower the max picks of one or more categories.`,
    );
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a config/features document: booleans only, unknown keys
 * rejected. Calendar sync also requires its schedule and export fallback.
 *
 * @param {object} features
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateFeatures(features) {
  const errors = [];
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    return { ok: false, errors: ['features: must be an object'] };
  }
  for (const [key, value] of Object.entries(features)) {
    if (!KNOWN_FEATURE_KEYS.includes(key)) {
      errors.push(`features.${key}: unknown feature key`);
      continue;
    }
    if (typeof value !== 'boolean') {
      errors.push(`features.${key}: must be a boolean, got ${JSON.stringify(value)}`);
    }
  }
  if (features.calendarSync === true) {
    const missing = [
      ['schedule', 'Public schedule'], ['sessionBookmarks', 'Session bookmarks'], ['icsExport', 'Calendar export'],
    ].filter(([key]) => features[key] !== true).map(([, label]) => label);
    if (missing.length) {
      errors.push(`features.calendarSync: enable ${missing.join(', ')} or turn off Calendar sync`);
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  validateEventConfig,
  validateTheme,
  validateBadgesConfig,
  validateFeatures,
  KNOWN_FEATURE_KEYS,
  APPROVAL_FEATURE_KEYS,
  TRACK_LETTER_RE,
  LEGAL_KEYS,
  SOCIAL_KEYS,
  SOCIAL_HANDLE_KEYS,
  MAX_SOCIAL_LABEL_LENGTH,
  SPEAKER_RESOURCE_KEYS,
  SPEAKER_RESOURCE_LINK_KEYS,
  MAX_SPEAKER_RESOURCE_LABEL_LENGTH,
  MILESTONE_KEYS,
  MAX_MILESTONES,
  MAX_MILESTONE_LABEL_LENGTH,
  MAX_REGISTRATION_GOAL,
  isHttpsUrl,
  httpsUrlHref,
  isValidCalendarDate,
};
