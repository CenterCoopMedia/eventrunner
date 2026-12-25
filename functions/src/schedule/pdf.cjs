'use strict';

/**
 * buildSchedulePdf — config-driven schedule PDF (issue #27).
 *
 * The reference implementation (`buildSchedulePdf` /
 * `generateSchedulePDF`, `functions/index.js:13521`) hardcoded the event
 * title, dates, venue text, a fixed two-bucket day structure, and literal
 * colors. This port makes every one of those config-driven:
 *
 *   - header/branding text from `config/event` (name, tagline, venue)
 *   - colors from `config/theme.colors` (the fallback palette and the hex
 *     parsing live in `../pdf/kit.cjs`, which is on the hex
 *     allowlist; a configured theme always wins)
 *   - day grouping from `config/event.days[]`, arbitrary length (not the
 *     fixed two-bucket structure) — an event with 1 day or 7 days groups
 *     the same way
 *   - text wraps inside its own column (`wrapText` in `../pdf/kit.cjs`), and
 *     a row is as tall as its tallest column
 *
 * Layout is one page per configured day (continuation pages when a day's
 * sessions overflow one page), each session printed as time range, room,
 * title, then speaker names when resolved. A session splits across two pages
 * only when it is taller than a page.
 *
 * Library choice: `pdf-lib` — pure JS, no native deps (no libcairo/canvas
 * toolchain to keep working across every client's Cloud Functions runtime),
 * synchronous-enough standard-font metrics (no network fetch), and a
 * document builder that wrapText measures with directly via
 * `PDFFont.widthOfTextAtSize`. No spec line names a library, so this is a
 * new judgment call, not a port of the reference's dependency.
 */

const { speakerDisplayName, isPubliclyVisibleSpeaker } = require('shared/speaker');
const { dayLabel } = require('shared/dayLabel');
const { contentLanguages, resolveContentVariant, selectContentLanguage } = require('shared/contentLanguages');
const { sessionPlainTitle } = require('shared/sessionCancelled');
const { sessionRoom } = require('shared/venue');
const { clock24, compareStartTimes } = require('shared/time');
const { requestedContentLanguage } = require('../core/http.cjs');
const { decideSessionGrant, readGrantContext } = require('../ticketing/resourceAccess.cjs');
// The theme, branding, wrapping and font-safety helpers are shared with the
// invoice PDF (#209), so they live in one module both documents import.
const {
  DEFAULT_COLORS,
  isNonEmptyString,
  hexToRgb01,
  resolveThemeColors,
  resolveBranding,
  canEncode,
  sanitizeForFont,
  wrapText,
} = require('../pdf/kit.cjs');

const PAGE_SIZE = [612, 792]; // US Letter, points (pdf-lib default unit)
const MARGIN = 48;
const HEADER_HEIGHT = 96;
/** The most lines one header text takes, so that every page keeps room for its sessions. */
const HEADER_LINES = 3;
const ROW_MIN_HEIGHT = 26;
// Column widths of a session row, each with its gap to the next column.
const COLUMN_GAP = 10;
const TIME_WIDTH = 106; // "10:00 AM–10:45 AM" on one line
const LOCATION_WIDTH = 120;
const ROW_GAP = 6;

// ------------------------------------------------------------------ pure

/**
 * Group sessions by `config/event.days[]`, in configured day order,
 * arbitrary length (this replaces the reference implementation's fixed
 * two-bucket structure). Sessions naming a `dayId` not present in `days`
 * are dropped — an orphaned session is a data problem the PDF cannot
 * resolve, not something to misfile under a guessed day. Within a day,
 * sessions sort by `startTime` then `order`.
 *
 * @param {Array<object>} sessions
 * @param {Array<{ id: string }>} days
 * @returns {Array<{ day: object, sessions: object[] }>}
 */
function groupSessionsByDay(sessions, days) {
  const safeDays = Array.isArray(days) ? days : [];
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  const byDayId = new Map(safeDays.map((d) => [d.id, []]));
  for (const session of safeSessions) {
    if (!session || !byDayId.has(session.dayId)) continue;
    byDayId.get(session.dayId).push(session);
  }
  return safeDays.map((day) => ({
    day,
    sessions: (byDayId.get(day.id) || []).slice().sort((a, b) => compareStartTimes(a, b) || (a.order ?? 0) - (b.order ?? 0)),
  }));
}

/**
 * Resolve a session's speaker names from a lookup map, best effort. Missing
 * ids (no speaker directory populated yet, or a stale id) are silently
 * dropped rather than printing a placeholder — a schedule PDF with no
 * speaker line for a session is normal; a "[unknown speaker]" line is not.
 *
 * @param {string[] | undefined} speakerIds
 * @param {Record<string, string>} namesById
 * @returns {string}
 */
function resolveSpeakerLine(speakerIds, namesById) {
  if (!Array.isArray(speakerIds)) return '';
  return speakerIds
    .map((id) => namesById[id])
    .filter(isNonEmptyString)
    .join(', ');
}

/**
 * Derive a speaker's public display name from the canonical `speakers/{id}`
 * record (ADR 0001, decision 8).
 *
 * Both halves come from `shared/speaker`, which the speaker tranche (#20)
 * made the single definition of this vocabulary — the local copies this
 * replaced were written against that then-unmerged branch and carried a
 * note to consolidate once both landed. `isPubliclyVisibleSpeaker` owns
 * which statuses publish and `speakerDisplayName` owns the name join, so
 * the printed schedule cannot disagree with the public directory about
 * either.
 *
 * Only a publishable speaker's name is ever resolved; every other status —
 * invited, accepted, and the soft-delete 'removed' tombstone — resolves to
 * '' and is dropped by {@link resolveSpeakerLine}'s isNonEmptyString
 * filter, exactly like an id with no matching document. Never a
 * placeholder.
 *
 * `displayName` is still preferred when a record carries one. The canonical
 * document does not store it — it is derived, and lives only on the
 * `speakers_public` projection — but honouring it costs nothing and keeps
 * this correct if it is ever handed a projection document.
 *
 * @param {{ firstName?: string, lastName?: string, displayName?: string,
 *           status?: string } | null | undefined} record
 * @returns {string}
 */
function deriveApprovedSpeakerName(record) {
  if (!record || typeof record !== 'object') return '';
  if (!isPubliclyVisibleSpeaker(record)) return '';
  if (isNonEmptyString(record.displayName)) return record.displayName.trim();
  return speakerDisplayName(record);
}

/**
 * "All times are Eastern Time." for a reader in another zone (#2224), or
 * null for an event with no usable zone. The long generic name holds on both
 * sides of a clock change. A zone without one, such as UTC, gives its full name.
 */
function eventZoneNote(event, spanish) {
  const day = (Array.isArray(event?.days) ? event.days : []).find((one) => /^\d{4}-\d{2}-\d{2}$/.test(one?.date));
  if (!day || !isNonEmptyString(event.timezone)) return null;
  const nameOf = (timeZoneName) => new Intl.DateTimeFormat(spanish ? 'es-US' : 'en-US', { timeZone: event.timezone, timeZoneName })
    .formatToParts(new Date(`${day.date}T12:00:00Z`)).find((part) => part.type === 'timeZoneName')?.value;
  try {
    const generic = nameOf('longGeneric');
    const zone = !generic || generic.startsWith('GMT') ? nameOf('long') : generic;
    return spanish ? `Las horas corresponden a la zona horaria del evento: ${zone}.` : `All times are ${zone}.`;
  } catch {
    return null; // an unknown zone id, or a date that does not exist
  }
}

/** Any stored clock shape -> "9:30 AM". Malformed input passes through unchanged. */
function formatClock(stored) {
  const hhmm = clock24(stored);
  if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm || '';
  const [h, m] = hhmm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

/** Session time range display, e.g. "9:30–10:00 AM". */
function formatSessionTime(session) {
  const start = formatClock(session?.startTime);
  const end = formatClock(session?.endTime);
  if (!start) return '';
  if (!end) return start;
  return `${start}–${end}`;
}

// -------------------------------------------------------------- pdf build

/**
 * Build the schedule PDF. Pure with respect to the outside world beyond
 * pdf-lib itself — no Firestore, no network — so it is directly unit
 * testable against fixture config/sessions.
 *
 * ONE GENERATOR, TWO DOCUMENTS. The public programme passes no owner; the
 * personal path passes `ownerName` (whose name the header carries) and
 * `onlySessionIds` (the caller's own bookmark filter). An `ownerName` with
 * no `onlySessionIds` would mislabel the public programme as somebody's
 * personal copy, so the pair is enforced here rather than trusted to the
 * callers.
 *
 * @param {{ event: object | null, theme: object | null,
 *           sessions: Array<object>, speakerNamesById?: Record<string, string>,
 *           ownerName?: string | null, onlySessionIds?: string[] | null,
 *           excludedSessionIds?: Set<string>, language?: 'en'|'es' }} args
 * @returns {Promise<Uint8Array>}
 */
async function buildSchedulePdf({
  event,
  theme,
  sessions,
  speakerNamesById = {},
  ownerName = null,
  onlySessionIds = null,
  excludedSessionIds = new Set(),
  language = selectContentLanguage(event),
}) {
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

  if (ownerName && !Array.isArray(onlySessionIds)) {
    throw new Error('buildSchedulePdf: an owner without a bookmark filter would mislabel the public programme.');
  }

  const colors = resolveThemeColors(theme);
  const branding = resolveBranding(event);
  const spanish = language === 'es';
  const days = Array.isArray(event?.days) ? event.days : [];
  // A filter, even an empty one, IS the filter: an attendee with zero
  // bookmarks gets an empty personal programme, never the public one.
  let sourceSessions;
  if (Array.isArray(onlySessionIds)) {
    const wanted = new Set(onlySessionIds);
    sourceSessions = (Array.isArray(sessions) ? sessions : []).filter((session) =>
      wanted.has(session?.id),
    );
  } else {
    sourceSessions = Array.isArray(sessions) ? sessions : [];
  }
  const grouped = groupSessionsByDay(sourceSessions, days);

  const doc = await PDFDocument.create();
  const personalTitle = spanish ? `Programa personal de ${ownerName}` : `${ownerName}'s schedule`;
  doc.setTitle(ownerName ? personalTitle : branding.name);
  doc.setSubject(branding.tagline || (spanish ? 'Programa del evento' : 'Event schedule'));
  if (spanish) doc.setLanguage(language);
  doc.setProducer('EventRunner');
  doc.setCreator('EventRunner');

  const bodyFont = await doc.embedFont(StandardFonts.Helvetica);
  const boldFont = await doc.embedFont(StandardFonts.HelveticaBold);
  const toColor = (c) => rgb(c.r, c.g, c.b);
  const contentWidth = PAGE_SIZE[0] - MARGIN * 2;

  // Every piece of free-text config/session/speaker content is sanitized
  // through its actual drawing font before `drawText`/`wrapText` ever see it
  // (non-WinAnsi text otherwise 500s the whole endpoint — see
  // sanitizeForFont's doc comment in ../pdf/kit.cjs for the tradeoff).
  const safeBody = (text) => sanitizeForFont(bodyFont, text);
  const safeBold = (text) => sanitizeForFont(boldFont, text);

  function headerLines(font, text, size) {
    const lines = wrapText({ font, text, size, maxWidth: contentWidth });
    if (lines.length <= HEADER_LINES) return lines;
    let last = lines[HEADER_LINES - 1];
    while (font.widthOfTextAtSize(`${last}…`, size) > contentWidth) last = last.slice(0, -1);
    return [...lines.slice(0, HEADER_LINES - 1), `${last}…`];
  }

  /**
   * Draw the shared header band; returns the y coordinate to start content at.
   * `HEADER_HEIGHT` holds one line of each text. Every further line makes the
   * band taller and moves what follows down. A text longer than `HEADER_LINES`
   * ends in an ellipsis.
   */
  function drawHeader(page, dayLabel) {
    const [width, height] = [PAGE_SIZE[0], PAGE_SIZE[1]];
    // Whose personal copy this is, on the same line as the venue and the
    // tagline — the slot below carries the day label on every page, and a
    // personal document must keep naming its days too.
    const sub = [
      branding.tagline,
      branding.venueLine,
      isNonEmptyString(ownerName) ? (spanish ? personalTitle : `${ownerName} — personal schedule`) : null,
    ]
      .filter(isNonEmptyString)
      .join(' · ');
    let bandHeight = HEADER_HEIGHT;
    const lines = [
      { text: safeBold(branding.name), top: 40, size: 20, leading: 24, font: boldFont, color: toColor(colors.surface) },
      { text: safeBody(sub), top: 62, size: 10, leading: 13, font: bodyFont, color: toColor(colors.surface) },
      { text: safeBold(dayLabel), top: 82, size: 12, leading: 15, font: boldFont, color: toColor(colors.accent) },
    ].flatMap(({ text, top, leading, ...style }) =>
      headerLines(style.font, text, style.size).map((line, at) => {
        if (at > 0) bandHeight += leading;
        return { line, y: height - top - (bandHeight - HEADER_HEIGHT), ...style };
      }));
    page.drawRectangle({ x: 0, y: height - bandHeight, width, height: bandHeight, color: toColor(colors.primary) });
    for (const { line, ...at } of lines) page.drawText(line, { x: MARGIN, ...at });
    return height - bandHeight - 24;
  }

  const zoneNote = eventZoneNote(event, spanish);

  function newPage(dayLabel) {
    const page = doc.addPage(PAGE_SIZE);
    const y = drawHeader(page, dayLabel);
    // Once, at the top of the first page, over the first times.
    if (!zoneNote || doc.getPageCount() > 1) return { page, y };
    page.drawText(safeBody(zoneNote), { x: MARGIN, y: y - 2, size: 10, font: bodyFont, color: toColor(colors.inkMuted) });
    return { page, y: y - 28 };
  }

  const dayLabelOf = (day) => (isNonEmptyString(day?.label) ? dayLabel(day.label, language) : day?.date || day?.id || '');

  if (grouped.length === 0) {
    // No configured days at all — still emit a valid single-page PDF with
    // just the header/branding rather than a zero-page document.
    newPage(null);
  }

  for (const { day, sessions: daySessions } of grouped) {
    let { page, y } = newPage(dayLabelOf(day));

    if (daySessions.length === 0) {
      page.drawText(spanish ? 'No hay sesiones programadas.' : 'No sessions scheduled.', {
        x: MARGIN,
        y: y - 14,
        size: 11,
        font: bodyFont,
        color: toColor(colors.inkMuted),
      });
      continue;
    }

    const continueDay = () => {
      ({ page, y } = newPage(`${dayLabelOf(day)} (${spanish ? 'continuación' : 'cont.'})`));
    };

    for (const [index, session] of daySessions.entries()) {
      const timeText = safeBody(formatSessionTime(session));
      const locationText = safeBody(sessionRoom(event, session));
      const { value: localized } = resolveContentVariant(session, 'session', language, event);
      const titleText = safeBold(
        sessionPlainTitle(session, {
          title: isNonEmptyString(localized?.title) ? localized.title : (spanish ? 'Sesión sin título' : 'Untitled session'),
          language,
        }),
      );
      const speakerText = safeBody(resolveSpeakerLine(session?.speakerIds, speakerNamesById));
      const excluded = Array.isArray(onlySessionIds) && excludedSessionIds.has(session.id);
      // Each column wraps its own text, and the row is as tall as the tallest
      // column, so no text meets the next column or the page edge (#2315).
      const muted = { font: bodyFont, color: toColor(colors.inkMuted) };
      const columns = [
        { x: MARGIN, width: TIME_WIDTH, blocks: [{ text: timeText, size: 10, leading: 13, ...muted }] },
        { x: MARGIN + TIME_WIDTH, width: LOCATION_WIDTH, blocks: [{ text: locationText, size: 10, leading: 13, ...muted }] },
        {
          x: MARGIN + TIME_WIDTH + LOCATION_WIDTH,
          width: contentWidth - TIME_WIDTH - LOCATION_WIDTH + COLUMN_GAP,
          blocks: [
            { text: titleText, size: 12, leading: 15, font: boldFont, color: toColor(colors.ink) },
            { text: speakerText, size: 9, leading: 13, ...muted },
            {
              text: excluded ? (spanish ? 'No incluida con tu entrada' : 'Not included with your ticket') : '',
              size: 9, leading: 13, ...muted,
            },
          ],
        },
      ].map(({ x, width, blocks }) => {
        // The first line sits on the row's own baseline, at depth 0.
        let depth = 0;
        return blocks
          .flatMap(({ text, ...style }) => (text
            ? wrapText({ font: style.font, text, size: style.size, maxWidth: width - COLUMN_GAP }).map((line) => ({ x, line, ...style }))
            : []))
          .map((line, at) => ({ ...line, depth: at === 0 ? 0 : (depth += line.leading) }));
      });
      const drop = Math.max(...columns.flat().map((line) => line.depth));
      if (index > 0 && y - drop < MARGIN + ROW_MIN_HEIGHT) continueDay();
      // Only a session taller than a whole page takes more than one pass.
      let from = 0;
      for (;;) {
        const end = from + y - MARGIN;
        for (const { x, line, size, font, color, depth } of columns.flat()) {
          if (depth >= from && depth <= end) page.drawText(line, { x, y: y - (depth - from), size, font, color });
        }
        const rest = columns.flat().map((line) => line.depth).filter((depth) => depth > end);
        if (rest.length === 0) break;
        from = Math.min(...rest);
        continueDay();
      }

      y -= ROW_MIN_HEIGHT + drop - from + ROW_GAP;
    }
  }

  return doc.save();
}

// -------------------------------------------------------------------- http

const { methodNotAllowed, notFound, sendError, internal } = require('../core/errors.cjs');
const { requireAttendeeAccess } = require('../core/auth.cjs');

// Public generation has one cache slot and one in-flight build per container.
// The deployment keeps this handler alive between requests and caps instances.
const PUBLIC_PDF_TTL_MS = 60 * 1000;
const MAX_PUBLIC_SESSIONS = 1000;
const MAX_PUBLIC_SPEAKERS = 2000;
const PUBLIC_PDF_OPTIONS = Object.freeze({
  maxInstances: 1,
  concurrency: 20,
  cpu: 1,
  memory: '256MiB',
  timeoutSeconds: 60,
});
const PERSONAL_PDF_READ_BATCH = 100;
const PERSONAL_PDF_OPTIONS = Object.freeze({
  // Caps total spend when many accounts ask for their PDF at once.
  maxInstances: 10,
  concurrency: 20,
  memory: '256MiB',
  timeoutSeconds: 60,
});

/** Read only referenced speakers, with bounded parallelism and total reads. */
async function publicSpeakerNames(db, sessions) {
  const ids = [...new Set(sessions.flatMap((s) =>
    Array.isArray(s.speakerIds) ? s.speakerIds : [],
  ).filter((id) => typeof id === 'string' && id.length > 0 && !id.includes('/')))];
  if (ids.length > MAX_PUBLIC_SPEAKERS) throw new Error('Public PDF speaker budget exceeded.');
  const names = Object.create(null);
  for (let offset = 0; offset < ids.length; offset += 50) {
    const docs = await Promise.all(ids.slice(offset, offset + 50).map((id) =>
      db.collection('speakers').doc(id).get(),
    ));
    for (const doc of docs) {
      const name = doc.exists ? deriveApprovedSpeakerName(doc.data()) : '';
      if (name) names[doc.id] = name;
    }
  }
  return names;
}

/**
 * Read the caller's bookmark ids and only those cmsSchedule documents. A
 * hidden or deleted session is left out, as the visible-only query did.
 */
async function readPersonalSchedule(db, uid) {
  const membersSnap = await db.collection(`users/${uid}/bookmarks`).get();
  const onlySessionIds = membersSnap.docs.map((doc) => doc.id);
  const sessions = [];
  for (let offset = 0; offset < onlySessionIds.length; offset += PERSONAL_PDF_READ_BATCH) {
    const refs = onlySessionIds.slice(offset, offset + PERSONAL_PDF_READ_BATCH)
      .map((id) => db.collection('cmsSchedule').doc(id));
    for (const doc of await db.getAll(...refs)) {
      // The document id wins over a stale id stored in the body.
      if (doc.exists && doc.data()?.visible === true) sessions.push({ ...doc.data(), id: doc.id });
    }
  }
  return { onlySessionIds, sessions };
}

/**
 * One refresh reads the schedule and speakers once, then builds the configured
 * language variants in sequence. A request selects bytes from that refresh by
 * validated language. Config edits and failed builds share the same cooldown.
 *
 * @param {{ db: FirebaseFirestore.Firestore, getConfig: () => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createBuildSchedulePdfHandler({ db, getConfig, now = Date.now, log = console }) {
  let cached = null;
  let inFlight = null;
  let retryAt = 0;

  return async function handler(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

    try {
      const config = await getConfig();
      if (config?.features?.schedulePdf !== true) {
        return notFound(res, 'The schedule PDF is not enabled for this event.');
      }
      const language = selectContentLanguage(config.event, requestedContentLanguage(req));
      const key = JSON.stringify([config.event, config.theme]);
      let artifact = cached?.key === key && now() < cached.expiresAt ? cached : null;
      if (!artifact) {
        if ((inFlight && inFlight.key !== key) || (!inFlight && now() < retryAt)) {
          res.set('Retry-After', String(Math.max(1, Math.ceil((retryAt - now()) / 1000))));
          return sendError(res, 429, 'resource-exhausted', 'The schedule PDF is refreshing. Try again shortly.');
        }
        if (!inFlight) {
          retryAt = now() + PUBLIC_PDF_TTL_MS;
          const promise = (async () => {
            const snap = await db.collection('cmsSchedule').where('visible', '==', true)
              .limit(MAX_PUBLIC_SESSIONS + 1).get();
            if (snap.docs.length > MAX_PUBLIC_SESSIONS) throw new Error('Public PDF session budget exceeded.');
            const sessions = snap.docs.map((doc) => doc.data());
            const speakerNamesById = await publicSpeakerNames(db, sessions);
            const bytesByLanguage = new Map();
            for (const variantLanguage of contentLanguages(config.event).available) {
              const bytes = await buildSchedulePdf({
                event: config.event, theme: config.theme, sessions, speakerNamesById, language: variantLanguage,
              });
              bytesByLanguage.set(variantLanguage, Buffer.from(bytes));
            }
            cached = { key, bytesByLanguage, expiresAt: now() + PUBLIC_PDF_TTL_MS };
            return cached;
          })().finally(() => { inFlight = null; });
          inFlight = { key, promise };
        }
        artifact = await inFlight.promise;
      }

      res.status(200);
      const seconds = Math.max(0, Math.floor((artifact.expiresAt - now()) / 1000));
      res.set('Cache-Control', `public, max-age=0, s-maxage=${seconds}, must-revalidate`);
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Language', language);
      res.set('Content-Disposition', 'inline; filename="schedule.pdf"');
      res.send(artifact.bytesByLanguage.get(language));
    } catch (err) {
      log.error('buildSchedulePdf failed', err);
      internal(res, 'The schedule PDF could not be generated.');
    }
  };
}

/** Deployable export: buildMySchedulePdf (owner POST). */
function createBuildMySchedulePdfHandler({ db, auth, getConfig, log = console }) {
  return async function handler(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    // The same flag gates the personal document and the public one: a
    // client that has turned the PDF off serves neither.
    const config = await getConfig();
    if (config?.features?.schedulePdf !== true) {
      return notFound(res, 'The schedule PDF is not enabled for this event.');
    }

    // THE CALLER IS THE ONLY SUBJECT. The uid comes from the verified ID
    // token and from nowhere else — the handler reads that caller's own
    // users/{uid}/bookmarks and nobody else's. A body that names a uid
    // names a different account: refused, never substituted, because a
    // personal programme is not public and a "read another person's
    // schedule" switch would make this endpoint the leak #172's projection
    // exists to prevent.
    const gate = await requireAttendeeAccess({ auth, db, getConfig }, req);
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const requestedUid = (req.body ?? {}).uid;
    if (typeof requestedUid === 'string' && requestedUid && requestedUid !== gate.uid) {
      return sendError(res, 403, 'forbidden', 'A personal schedule is only issued to its owner.');
    }

    try {
      const language = selectContentLanguage(config.event, req.body?.lang);
      const [{ onlySessionIds, sessions }, userSnap] = await Promise.all([
        readPersonalSchedule(db, gate.uid),
        db
          .collection('users')
          .doc(gate.uid)
          .get()
          .catch(() => null),
      ]);

      const storedName = userSnap?.exists ? userSnap.data()?.displayName : null;
      const ownerName =
        typeof storedName === 'string' && storedName.trim() ? storedName.trim() : null;

      // Only the bookmarked sessions are drawn, so only their speakers are
      // read. A failed speaker read still gives a PDF without names.
      const [speakerNamesById, access] = await Promise.all([
        publicSpeakerNames(db, sessions).catch(() => ({})),
        db.runTransaction((tx) => readGrantContext({ db, tx, uid: gate.uid,
          bootstrapEmail: gate.viaAccount ? null : gate.email }), { readOnly: true }),
      ]);
      const excludedSessionIds = new Set(sessions.filter((session) =>
        decideSessionGrant({ ...access, session, sessionId: session.id }).code === 'ticket-resource',
      ).map((session) => session.id));

      const bytes = await buildSchedulePdf({
        event: config.event,
        theme: config.theme,
        sessions,
        speakerNamesById,
        ownerName,
        onlySessionIds,
        excludedSessionIds,
        language,
      });

      res.status(200);
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Language', language);
      res.set('Content-Disposition', 'inline; filename="my-schedule.pdf"');
      res.send(Buffer.from(bytes));
    } catch (err) {
      log.error('buildMySchedulePdf failed', err);
      internal(res, 'The schedule PDF could not be generated.');
    }
  };
}

/** Deployable exports: buildSchedulePdf (public GET), buildMySchedulePdf (owner POST). */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  const { withEventCors } = require('../core/http.cjs');

  let publicHandler;
  return {
    buildSchedulePdf: onRequest({ region, ...PUBLIC_PDF_OPTIONS }, withEventCors(async (req, res) => {
      publicHandler ||= createBuildSchedulePdfHandler(buildDeps());
      await publicHandler(req, res);
    }, ['GET'])),
    buildMySchedulePdf: onRequest({ region, ...PERSONAL_PDF_OPTIONS }, withEventCors(async (req, res) => {
      await createBuildMySchedulePdfHandler(buildDeps())(req, res);
    }, ['POST'])),
  };
}

module.exports = {
  buildSchedulePdf,
  createBuildSchedulePdfHandler,
  createBuildMySchedulePdfHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    PUBLIC_PDF_TTL_MS,
    MAX_PUBLIC_SESSIONS,
    MAX_PUBLIC_SPEAKERS,
    PUBLIC_PDF_OPTIONS,
    DEFAULT_COLORS,
    hexToRgb01,
    resolveThemeColors,
    resolveBranding,
    groupSessionsByDay,
    resolveSpeakerLine,
    deriveApprovedSpeakerName,
    formatClock,
    formatSessionTime,
    canEncode,
    sanitizeForFont,
  },
};
