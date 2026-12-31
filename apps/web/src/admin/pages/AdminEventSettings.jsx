// Event settings (issue #14): the config/event fields an admin owns, wired to
// updateEventConfig.
//
// Contract notes that shape this form (functions/src/admin/config.cjs):
//   • config/event is MERGE-then-validate, so this form may send only the
//     keys it edits — untouched keys (legal.postalAddressHtml, seo, …) are
//     preserved by the server's deep merge.
//   • Tier A deploy mirrors (slug, project id, region, providers, …) are
//     read-only and rejected BY NAME, so they are not fields here.
//   • sender.domainVerified, domainVerifiedAt, and domainVerifiedDomain belong
//     to the sender-domain job. The badge uses the same check as launch
//     readiness. The form shows that state read-only and never sends it.
//   • sender.email is set during setup. Every role sees it as text, and
//     the form never sends it. Only operators edit the name and reply-to.
//   • announcedAt and archivedAt move the site through its lifecycle
//     (shared getEventPhase). Only operators edit them; staff read them as
//     text and the form never sends them for staff.
//   • Current values come from EventConfigContext, whose onSnapshot listener
//     also delivers the saved result back — no reload, nothing optimistic.
import { replacedImageText } from '../imageReplacement.js';
import AdminPendingSave, { mayBeStored, useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { contentLanguages } from 'shared/contentLanguages';
import { ticketing } from '@generated/eventConfig.js';
import { senderDomainVerified } from 'shared/readiness';
import { getEventPhase } from 'shared/config';
import { onSiteHost } from 'shared/siteMail';
import { eventDaysInDateOrder } from 'shared/config/dayOrder';
import { VENUE_MAP_RESETTABLE_KEYS } from 'shared/venue';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { withFieldNames } from '../contentError.js';
import { useSnapshotOrder } from '../adminWriteClock.js';
import { applySettingsChanges, settingsChanges, withLostSettings } from '../settingsChanges.js';
import { useSavedMessage } from '../useSavedMessage.js';
import {
  CheckboxField,
  FieldError,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  linkButtonClass,
} from '../components/formControls.jsx';
import SaveBar from '../components/SaveBar.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import SettingsLayout, { SettingsSection, saveBarCount } from '../components/SettingsLayout.jsx';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import SiteMailRecipients from '../components/SiteMailRecipients.jsx';
import EventCoOrganizerFields from '../components/EventCoOrganizerFields.jsx';
import { coOrganizerRows, coOrganizersPayload } from '../coOrganizerRows.js';
import {
  describeEventDateTime,
  isKnownTimeZone,
  resolveEventDateTime,
  splitEventDateTime,
  toStoredInstant,
} from '../../lib/eventDateTime.js';
import AdminPageHeader, { StatusBadge } from '../components/adminChrome.jsx';
import { subscribeAdminCollection } from '../adminSource.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import VenueReferenceEditor, {
  normalizeVenueReferences,
  validateVenueMap,
  validateVenueReferences,
  venueReferencesPayload,
} from '../components/VenueReferenceEditor.jsx';
import SocialHandlesEditor, {
  normalizeSocialHandles,
  socialHandlesPayload,
  validateSocialHandles,
} from '../components/SocialHandlesEditor.jsx';
import MilestonesEditor, {
  milestonesPayload,
  normalizeMilestones,
  validateMilestoneRows,
} from '../components/MilestonesEditor.jsx';
import TimeZoneField from '../components/TimeZoneField.jsx';
import EventDaysEditor, { daysPayload, normalizeDays } from '../components/EventDaysEditor.jsx';
import EventTracksEditor, {
  markTracksSaved,
  normalizeTracks,
  submittedTrackLetters,
  tracksPayload,
} from '../components/EventTracksEditor.jsx';
import { EditHold } from '../editHold.jsx';
import { timeRangeError } from '../timeRangeError.js';

// The ids are REGISTER_PLACES (shared/registration).
const REGISTER_PLACE_OPTIONS = [
  { value: 'site', label: 'On this site' },
  { value: 'link', label: 'On another site' },
  { value: 'none', label: 'No button' },
];
const REGISTER_PLACE_HINTS = {
  site: 'The button goes to the sign-in page. Each new account is a request to attend, and you approve it under Attendees. The button shows until registration closes or the event starts.',
  link: 'The button opens the link below. It shows until registration closes or the event ends.',
  none: 'The site shows no register button.',
};

/** The form's id, so the save bar's Save changes submits it and its checks run. */
const FORM_ID = 'admin-event-settings';

/** The section index, in page order. */
const SECTIONS = [
  { id: 'basics', label: 'Basics' },
  { id: 'languages', label: 'Languages' },
  { id: 'dates', label: 'Days and tracks' },
  { id: 'venue', label: 'Venue and rooms' },
  { id: 'registration', label: 'Registration' },
  { id: 'going-public', label: 'Going public' },
  { id: 'home-page', label: 'Home page' },
  { id: 'contacts', label: 'Email and contacts' },
  { id: 'sharing', label: 'Search and sharing' },
  { id: 'speaker-resources', label: 'Speaker resources' },
];

/** The sections of a site that runs only small events. */
const ORGANIZATION_SECTIONS = new Set(['basics', 'languages', 'contacts', 'sharing']);

/** The section that holds each key of the save payload. */
const SECTION_OF_KEY = {
  name: 'basics',
  shortName: 'basics',
  tagline: 'basics',
  timezone: 'basics',
  contentLanguages: 'languages',
  days: 'dates',
  tracks: 'dates',
  venue: 'venue',
  registration: 'registration',
  announcedAt: 'going-public',
  archivedAt: 'going-public',
  milestones: 'going-public',
  homePage: 'home-page',
  deadlineAt: 'home-page',
  sender: 'contacts',
  legal: 'contacts',
  coOrganizers: 'contacts',
  seo: 'sharing',
  social: 'sharing',
  speakerResources: 'speaker-resources',
};

/** Each edited field counts once; an edited list counts once. */
function countChanges(changes) {
  let count = 0;
  for (const value of Object.values(changes)) {
    count += value !== null && typeof value === 'object' && !Array.isArray(value) ? countChanges(value) : 1;
  }
  return count;
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A newer live form merged into the one being edited, field by field (a
 * list is one field). An untouched field, equal to its baseline, takes the
 * live value, and so does its baseline. An edited field keeps the person's
 * value, and its baseline keeps the value that was live when the edit
 * began, so the save's conflict check still catches a teammate's change.
 */
/** A value without the form-only row keys (`key`) days and tracks carry. */
function withoutRowKeys(value) {
  if (Array.isArray(value)) return value.map(withoutRowKeys);
  if (!isPlain(value)) return value;
  const { key: _rowKey, ...rest } = value;
  return Object.fromEntries(Object.entries(rest).map(([name, entry]) => [name, withoutRowKeys(entry)]));
}

/** Fields whose parts depend on each other: the merge keeps or takes them whole. */
const MERGE_UNITS = new Set(['venue.map', 'contentLanguages']);

function mergeLiveForm(current, base, live, path = '') {
  if (!MERGE_UNITS.has(path) && isPlain(current) && isPlain(base) && isPlain(live)) {
    const form = {};
    const baseForm = {};
    for (const key of new Set([...Object.keys(live), ...Object.keys(current)])) {
      const merged = mergeLiveForm(current[key], base[key], live[key], path ? `${path}.${key}` : key);
      form[key] = merged.form;
      baseForm[key] = merged.base;
    }
    return { form, base: baseForm };
  }
  if (!same(current, base)) return { form: current, base };
  // An unchanged row list keeps its rows, so a focused field stays mounted.
  if (same(withoutRowKeys(live), withoutRowKeys(base))) return { form: current, base };
  return { form: live, base: live };
}

/** Each form field that differs from its baseline, shaped as a save's changes. */
function editedFields(current, base, path = '') {
  if (!MERGE_UNITS.has(path) && isPlain(current) && isPlain(base)) {
    const out = {};
    for (const key of Object.keys(current)) {
      const nested = editedFields(current[key], base[key], path ? `${path}.${key}` : key);
      if (nested !== undefined) out[key] = nested;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return same(current, base) ? undefined : current;
}

/**
 * Two change shapes as one: every path either names. A whole-value change
 * on either side (a cleared map is null) covers its path whole, so the
 * conflict check keeps the whole stored value there.
 */
export function unionChanges(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (!isPlain(a)) return a;
  if (!isPlain(b)) return b;
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) out[key] = key in out ? unionChanges(out[key], value) : value;
  return out;
}

/**
 * The stored document the next conflict check compares against: the live
 * one, except at each edited path (`edited`, shaped as the save's changes),
 * which keeps the value stored when the edit began.
 */
export function keepEditedStored(liveStored, oldStored, edited, path = '') {
  const next = { ...(liveStored ?? {}) };
  for (const [key, value] of Object.entries(edited)) {
    const at = path ? `${path}.${key}` : key;
    // A merge unit (the venue map) keeps its whole stored value, keys the
    // form never had included.
    if (!MERGE_UNITS.has(at) && isPlain(value) && isPlain(oldStored?.[key])) next[key] = keepEditedStored(liveStored?.[key], oldStored[key], value, at);
    else if (oldStored && key in oldStored) next[key] = oldStored[key];
    else delete next[key];
  }
  return next;
}

/** The baseline form after a save: each field the save sent takes its sent value. */
function overlaySent(base, loaded, sent) {
  if (same(sent, loaded)) return base;
  if (isPlain(base) && isPlain(loaded) && isPlain(sent)) {
    const next = { ...base };
    for (const key of Object.keys(sent)) next[key] = overlaySent(base[key], loaded[key], sent[key]);
    return next;
  }
  return sent;
}

/** Shared empty result, so a render with no errors is not a new Map. */
const NO_ERRORS = new Map();

/** Each phase getEventPhase returns, in the words this page shows. */
const PHASE_WORDS = {
  draft: 'Not announced. The home page has no countdown yet.',
  announced: 'Announced. Registration is not open yet.',
  registration_open: 'Registration is open.',
  registration_closed: 'Registration is closed. The event has not started.',
  in_progress: 'The event is happening now.',
  ended: 'The event has ended.',
  archived: 'Archived.',
};

/** The home page's countdown and phases need an announce date, so say so where they are filled in. */
const DraftNote = ({ canEdit }) => (
  <p className="mb-sm text-admin-sm font-medium text-admin-ink">
    The event is not announced, so the home page does not show this.{' '}
    {canEdit
      ? <a href="#announced-date" className={linkButtonClass}>Set the Announced date</a>
      : 'Ask an operator to set the Announced date.'}
  </p>
);

/** The date fields that stop a save. Staff see only the deadline's. */
const heldStamps = (problems, canEditLifecycle) => Object.keys(problems)
  .filter((key) => problems[key] && (canEditLifecycle || key === 'deadlineAt'));

/** The zone the date fields use: the event's, or UTC as the field itself falls back. */
const stampZone = (timeZone) => (isKnownTimeZone(timeZone) ? timeZone : 'UTC');

/**
 * A stored stamp ("YYYY-MM-DDTHH:MM", event-local) as the instant the date
 * field takes, or null. A wall clock the clocks pass twice reads as the
 * first: the stamp is compared as a wall clock, so both name the same
 * moment for the lifecycle. A wall clock the clocks skip has no instant.
 */
function stampToInstant(stamp, timeZone) {
  if (typeof stamp !== 'string' || stamp.length < 16) return null;
  const state = resolveEventDateTime(stamp.slice(0, 10), stamp.slice(11, 16), stampZone(timeZone));
  if (state.status === 'ok') return toStoredInstant(state.instant);
  if (state.status === 'overlap') return toStoredInstant(state.candidates[0].instant);
  return null;
}

/** The instant a date field sent, as the event-local stamp the server stores, or ''. */
function instantToStamp(instant, timeZone) {
  const split = splitEventDateTime(instant, stampZone(timeZone));
  return split ? `${split.date}T${split.time.slice(0, 5)}` : '';
}

/** Editable slice of config/event, normalized for controlled inputs. */
function toForm(eventConfig) {
  const c = eventConfig ?? {};
  const venue = c.venue ?? {};
  const sender = c.sender ?? {};
  const registration = c.registration ?? {};
  const legal = c.legal ?? {};
  const seo = c.seo ?? {};
  const social = c.social ?? {};
  const slideTemplate = c.speakerResources?.slideTemplate ?? {};
  const homePage = c.homePage ?? {};
  return {
    name: c.name ?? '',
    shortName: c.shortName ?? '',
    announcedAt: typeof c.announcedAt === 'string' ? c.announcedAt : '',
    archivedAt: typeof c.archivedAt === 'string' ? c.archivedAt : '',
    tagline: c.tagline ?? '',
    timezone: c.timezone ?? '',
    contentLanguages: contentLanguages(c),
    days: normalizeDays(c.days),
    tracks: normalizeTracks(c.tracks),
    venue: {
      name: venue.name ?? '',
      addressLine1: venue.addressLine1 ?? '',
      addressLine2: venue.addressLine2 ?? '',
      city: venue.city ?? '',
      region: venue.region ?? '',
      postalCode: venue.postalCode ?? '',
      country: venue.country ?? '',
      mapUrl: venue.mapUrl ?? '',
      ...normalizeVenueReferences(venue),
    },
    sender: {
      name: sender.name ?? '',
      replyTo: sender.replyTo ?? '',
    },
    registration: {
      opensAt: registration.opensAt ?? '',
      closesAt: registration.closesAt ?? '',
      // A site from before the choice shows the place that its link gives.
      registerAt: registration.registerAt ?? (registration.externalUrl ? 'link' : 'none'),
      requestEmails: registration.requestEmails === true,
      externalUrl: registration.externalUrl ?? '',
      actionLabel: registration.actionLabel ?? '',
      goal: registration.goal == null ? '' : String(registration.goal),
    },
    milestones: normalizeMilestones(c.milestones),
    homePage: {
      liveUrl: homePage.liveUrl ?? '',
      recapUrl: homePage.recapUrl ?? '',
      recapLabel: homePage.recapLabel ?? '',
      recapLabelEs: homePage.recapLabelEs ?? '',
      nextDates: homePage.nextDates ?? '',
      nextDatesEs: homePage.nextDatesEs ?? '',
      deadlineLabel: homePage.deadline?.label ?? '',
      deadlineLabelEs: homePage.deadline?.labelEs ?? '',
    },
    // Beside the other date fields' stamps, which are top-level form keys.
    deadlineAt: homePage.deadline?.at ?? '',
    legal: {
      operatorName: legal.operatorName ?? '',
      supportEmail: legal.supportEmail ?? '',
      conductEmail: legal.conductEmail ?? '',
      contactEmail: legal.contactEmail ?? '',
    },
    coOrganizers: coOrganizerRows(c.coOrganizers),
    seo: {
      description: seo.description ?? '',
      organizerName: seo.organizerName ?? '',
      organizerUrl: seo.organizerUrl ?? '',
    },
    social: { hashtag: social.hashtag ?? '', handles: normalizeSocialHandles(social) },
    speakerResources: {
      slideTemplate: {
        label: slideTemplate.label ?? '',
        url: slideTemplate.url ?? '',
      },
    },
  };
}

/**
 * Session titles grouped by one reference a session carries (its day id,
 * its track letter), each title once.
 *
 * @param {object[]} sessions
 * @param {(session: object) => unknown} referenceOf
 * @returns {Map<string, string[]>}
 */
function sessionUsage(sessions, referenceOf) {
  const usage = new Map();
  for (const session of sessions) {
    const reference = referenceOf(session);
    if (typeof reference !== 'string' || !reference) continue;
    const rows = usage.get(reference) ?? [];
    const label = session.title || session.id;
    if (!rows.includes(label)) rows.push(label);
    usage.set(reference, rows);
  }
  return usage;
}

/** Blank optional strings are sent as null — the server's "clear this" form. */
const orNull = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : value;
  return trimmed === '' || trimmed === undefined ? null : trimmed;
};

/**
 * The registration goal as the server stores it: a number, or null when
 * the field is blank. Anything that is not a finite number goes as typed,
 * so the server refuses it by name and the field is marked. It is never
 * sent as NaN: JSON writes NaN as null, and null clears the goal.
 */
function goalPayload(value) {
  const typed = orNull(value);
  if (typed === null) return null;
  const number = Number(typed);
  return Number.isFinite(number) ? number : typed;
}

/**
 * The editable slice, shaped for updateEventConfig. `includeSender` is
 * false for a staff caller: the sender block is the operator's to change
 * (functions/src/admin/config.cjs), so staff neither edit it nor send it —
 * a save that carried it unchanged would go through, but a save that never
 * carries it cannot be refused for it either. `includeLifecycle` is false
 * for staff for the same reason: the announce and archive dates are the
 * operator's.
 */
function toPayload(form, { includeSender = true, includeLifecycle = true } = {}) {
  return {
    ...(includeLifecycle
      ? { announcedAt: orNull(form.announcedAt), archivedAt: orNull(form.archivedAt) }
      : {}),
    name: form.name,
    shortName: form.shortName,
    tagline: orNull(form.tagline),
    timezone: form.timezone,
    contentLanguages: form.contentLanguages,
    days: daysPayload(form.days),
    tracks: tracksPayload(form.tracks),
    venue: {
      name: orNull(form.venue.name),
      addressLine1: orNull(form.venue.addressLine1),
      addressLine2: orNull(form.venue.addressLine2),
      city: orNull(form.venue.city),
      region: orNull(form.venue.region),
      postalCode: orNull(form.venue.postalCode),
      country: orNull(form.venue.country),
      mapUrl: orNull(form.venue.mapUrl),
      ...venueReferencesPayload(form.venue),
    },
    ...(includeSender
      ? {
        sender: {
          name: orNull(form.sender.name),
          replyTo: orNull(form.sender.replyTo),
        },
      }
      : {}),
    registration: {
      opensAt: orNull(form.registration.opensAt),
      closesAt: orNull(form.registration.closesAt),
      registerAt: form.registration.registerAt,
      requestEmails: form.registration.requestEmails,
      externalUrl: orNull(form.registration.externalUrl),
      actionLabel: orNull(form.registration.actionLabel),
      goal: goalPayload(form.registration.goal),
    },
    milestones: milestonesPayload(form.milestones),
    homePage: {
      liveUrl: orNull(form.homePage.liveUrl),
      recapUrl: orNull(form.homePage.recapUrl),
      recapLabel: orNull(form.homePage.recapLabel),
      recapLabelEs: orNull(form.homePage.recapLabelEs),
      nextDates: orNull(form.homePage.nextDates),
      nextDatesEs: orNull(form.homePage.nextDatesEs),
      deadline: [form.homePage.deadlineLabel, form.homePage.deadlineLabelEs, form.deadlineAt].every((value) => orNull(value) === null)
        ? null
        : { label: orNull(form.homePage.deadlineLabel), labelEs: orNull(form.homePage.deadlineLabelEs), at: orNull(form.deadlineAt) },
    },
    legal: {
      operatorName: orNull(form.legal.operatorName),
      supportEmail: orNull(form.legal.supportEmail),
      conductEmail: orNull(form.legal.conductEmail),
      contactEmail: orNull(form.legal.contactEmail),
    },
    coOrganizers: coOrganizersPayload(form.coOrganizers),
    seo: {
      description: orNull(form.seo.description),
      organizerName: orNull(form.seo.organizerName),
      organizerUrl: orNull(form.seo.organizerUrl),
    },
    social: {
      hashtag: orNull(form.social.hashtag),
      handles: socialHandlesPayload(form.social.handles),
    },
    speakerResources: {
      slideTemplate:
        orNull(form.speakerResources.slideTemplate.label) === null
        && orNull(form.speakerResources.slideTemplate.url) === null
          ? null
          : {
            label: orNull(form.speakerResources.slideTemplate.label),
            url: orNull(form.speakerResources.slideTemplate.url),
          },
    },
  };
}

export default function AdminEventSettings() {
  const { eventConfig, features, liveEventConfig, sources } = useEventConfig();
  // On a site that runs only small events (ADR 0012) this document holds the
  // site's settings. Its name and search text come from the organizer profile.
  const organization = features.events === true;
  const call = useAdminApi();
  const { showToast } = useToast();
  // The sender block is the operator's (issue #186): staff read it here and
  // never send it, so their save is never refused for a field they cannot
  // change. The server compares a sent sender against the stored one and
  // refuses only a CHANGE from staff; this is the client's half.
  const { adminTier } = useAuth();
  const canEditSender = adminTier === 'operator';
  // The announce and archive dates are the operator's too, the same way.
  const canEditLifecycle = adminTier === 'operator';
  const payloadOptions = { includeSender: canEditSender, includeLifecycle: canEditLifecycle };

  const [form, setForm] = useState(() => toForm(eventConfig));
  const [error, setError] = useState(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, dismiss, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [status, setStatus] = useSavedMessage(toPayload(form, payloadOptions));
  // Each day whose date this visit saved, with the date it had first (#2454).
  const [savedMoves, setSavedMoves] = useState(() => new Map());
  const [liveSessions, setLiveSessions] = useState([]);
  const [draftSessions, setDraftSessions] = useState([]);
  // Whether each session list has delivered a snapshot and is listening.
  // Both start false and drop back to false on a listener error, because
  // the retry may come back with rows the last list did not have. A new day
  // id and a removal warning are judged against both lists (issue #475).
  const [liveReady, setLiveReady] = useState(false);
  const [draftsReady, setDraftsReady] = useState(false);
  const errorRef = useRef(null);
  // Submit reaches into the form to find the first field it marked invalid.
  const formRef = useRef(null);
  // What this form last loaded or saved: the save bar's count, Discard's
  // target, and the values the save's conflict check expects.
  const baseline = useRef({ form, stored: liveEventConfig ?? eventConfig });
  // The changes of saves whose answer was lost: the site may have them.
  const lost = useRef(null);
  // Apply a live document when it arrives and revisit fields a partial date held.
  const mergedLive = useRef({
    document: sources.event === 'live' ? (liveEventConfig ?? eventConfig) : null,
    partial: [],
  });
  // What Discard shows: the latest live settings, with the fields a
  // confirmed save sent until the listener brings the saved document.
  const discardTarget = useRef(baseline.current);
  const acceptSnapshot = useSnapshotOrder();
  const formNow = useRef(form);
  const [stampProblems, setStampProblems] = useState({});
  useLayoutEffect(() => {
    formNow.current = form;
  });

  useLayoutEffect(() => {
    if (sources.event !== 'live') return;
    const liveStored = liveEventConfig ?? eventConfig;
    const partial = heldStamps(stampProblems, canEditLifecycle);
    if (liveStored === mergedLive.current.document
      && !mergedLive.current.partial.some((key) => !partial.includes(key))) return;
    if (!acceptSnapshot(liveStored?.updatedAt)) return;
    mergedLive.current = { document: liveStored, partial };
    const current = formNow.current;
    const loaded = baseline.current;
    // A field counts as edited when its saved value or its typed value
    // differs ("A " for "A"), so its conflict expectation always stays.
    let edited = unionChanges(
      settingsChanges(toPayload(loaded.form, payloadOptions), toPayload(current, payloadOptions), {}).changes,
      editedFields(current, loaded.form) ?? {},
    );
    const liveForm = toForm(eventConfig);
    const merged = mergeLiveForm(current, loaded.form, liveForm);
    // A date typed without its time lives in its field, not in the form:
    // it counts as an edit, so the live value does not replace it, and nor
    // does a live time zone, which would reset the field.
    for (const key of partial.length ? [...partial, 'timezone'] : []) {
      merged.form[key] = current[key];
      merged.base[key] = loaded.form[key];
      // The deadline is stored inside homePage; the other dates are not.
      edited = unionChanges(edited, key === 'deadlineAt' ? { homePage: { deadline: { at: '' } } } : { [key]: current[key] });
    }
    baseline.current = { form: merged.base, stored: keepEditedStored(liveStored, loaded.stored, edited) };
    discardTarget.current = { form: liveForm, stored: liveStored };
    if (!same(merged.form, current)) setForm(merged.form);
    // payloadOptions follows adminTier, which is settled before the page shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources.event, eventConfig, liveEventConfig, stampProblems, canEditLifecycle]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // When a save's answer is lost, the focus goes to the notice that says
  // what to do.
  const pendingRef = useRef(null);
  useEffect(() => {
    if (unconfirmedSave) pendingRef.current?.focus();
  }, [unconfirmedSave]);

  useEffect(() => {
    const unsubscribeLive = subscribeAdminCollection(
      'cmsSchedule',
      (rows) => { setLiveSessions(rows); setLiveReady(true); },
      () => setLiveReady(false),
    );
    const unsubscribeDrafts = subscribeAdminCollection(
      'cmsSchedule_drafts',
      (rows) => { setDraftSessions(rows); setDraftsReady(true); },
      () => setDraftsReady(false),
    );
    return () => {
      unsubscribeLive?.();
      unsubscribeDrafts?.();
    };
  }, []);

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  // THE VENUE IS CHECKED AT SUBMIT, NOT WHILE TYPING (issues #219, #1594): a
  // place, a route or a map just added has nothing to be wrong about until a
  // save is attempted. No check disables the save control — a dead button is a
  // form telling somebody "no" without telling them which field said it — so
  // submit refuses instead. The marks clear themselves as the fields are fixed.
  const [venueChecked, setVenueChecked] = useState(false);
  // Counts saves refused for a marked field. The linked summary at the top
  // shows from the first one, and each takes the focus there again.
  const [refusedSave, setRefusedSave] = useState(0);
  // Discard mounts the fields again, so none keeps a part-typed value.
  const [generation, setGeneration] = useState(0);
  const venueErrors = useMemo(
    () => (venueChecked ? new Map([...validateVenueReferences(form.venue), ...validateVenueMap(form.venue)]) : NO_ERRORS),
    [venueChecked, form.venue],
  );
  // The social accounts are checked at submit too, for the same reason: a
  // blank row just added has nothing to be wrong about until a save is
  // attempted. After a save lands the check is off again, so the next new
  // row starts quiet.
  const [socialChecked, setSocialChecked] = useState(false);
  const socialErrors = useMemo(
    () => (socialChecked ? validateSocialHandles(form.social.handles) : NO_ERRORS),
    [socialChecked, form.social.handles],
  );
  // The milestones are checked at submit as well (issue #180): a row just
  // added says nothing until a save is attempted.
  const [milestonesChecked, setMilestonesChecked] = useState(false);
  // A date field with a part missing, or a time the clocks skip or pass
  // twice, stops the save. Each field reports its own problem; the problem
  // is shown once a save is attempted.
  const [showStampErrors, setShowStampErrors] = useState(false);
  const stampProblem = (key) => (problem) => setStampProblems((previous) => (
    (previous[key] ?? null) === problem ? previous : { ...previous, [key]: problem }
  ));
  // The instant each date field last sent. A wall clock the clocks pass
  // twice maps back to the first instant, so the field gets back the one it
  // sent while its stamp is unchanged, and the choice it shows stays put.
  const sentInstants = useRef({});
  const stampFieldValue = (key) => {
    const sent = sentInstants.current[key];
    return sent && instantToStamp(sent, form.timezone) === form[key]
      ? sent
      : stampToInstant(form[key], form.timezone);
  };
  const setStamp = (key) => (instant) => {
    sentInstants.current[key] = instant;
    setForm((current) => ({ ...current, [key]: instant ? instantToStamp(instant, current.timezone) : '' }));
  };
  const milestoneErrors = useMemo(
    () => (milestonesChecked ? validateMilestoneRows(form.milestones) : NO_ERRORS),
    [milestonesChecked, form.milestones],
  );
  const scheduleErrors = new Map();
  const registrationEndError = timeRangeError(form.registration.opensAt, form.registration.closesAt);
  if (registrationEndError) scheduleErrors.set('registration.closesAt', registrationEndError);
  form.days.forEach(({ startTime, endTime }, index) => {
    const message = timeRangeError(startTime, endTime);
    if (message) scheduleErrors.set(`days[${index}].endTime`, message);
  });
  const errorFor = (field) =>
    venueErrors.get(field)
    ?? socialErrors.get(field)
    ?? milestoneErrors.get(field)
    ?? (refusedSave > 0 ? scheduleErrors.get(field) : undefined)
    ?? fieldErrors.get(field);
  const placeUsage = useMemo(
    () => sessionUsage([...liveSessions, ...draftSessions], (session) => session.placeId),
    [liveSessions, draftSessions],
  );
  // The sessions on each day and in each track, live and draft, so a
  // removal can say what it does to them (issue #475).
  const dayUsage = useMemo(
    () => sessionUsage([...liveSessions, ...draftSessions], (session) => session.dayId),
    [liveSessions, draftSessions],
  );
  const trackUsage = useMemo(
    () => sessionUsage([...liveSessions, ...draftSessions], (session) => (
      typeof session.track === 'string' ? session.track.trim().toUpperCase() : ''
    )),
    [liveSessions, draftSessions],
  );

  // What differs from the settings this form last loaded or saved: the
  // save bar's count and the sections the index marks "Unsaved".
  // A date field left part way (a date with no time) changes no value yet,
  // but it is an edit: it counts, so Save changes is there to say what is
  // missing.
  const unsaved = useMemo(() => {
    const { changes } = settingsChanges(toPayload(baseline.current.form, payloadOptions), toPayload(form, payloadOptions), {});
    const partial = heldStamps(stampProblems, canEditLifecycle).filter((key) => (
      key === 'deadlineAt' ? changes.homePage?.deadline === undefined : !(key in changes)
    ));
    for (const key of partial) changes[key] = form[key];
    return { changes, count: countChanges(changes) };
    // baseline.current moves only together with a new form value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, stampProblems, canEditSender, canEditLifecycle]);
  const [mailUnsaved, setMailUnsaved] = useState(false);
  const leaveGuard = useUnsavedNavigation(unsaved.count > 0 || saving || mailUnsaved, { blocked: saving });

  const setGroup = (group, patch) =>
    setForm((current) => ({ ...current, [group]: { ...current[group], ...patch } }));
  const setSlideTemplate = (patch) =>
    setForm((current) => ({
      ...current,
      speakerResources: {
        ...current.speakerResources,
        slideTemplate: { ...current.speakerResources.slideTemplate, ...patch },
      },
    }));

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    // Nothing is sent while the venue is wrong, and the person is put in
    // front of the field that is wrong rather than left to hunt for it.
    setVenueChecked(true);
    setSocialChecked(true);
    setMilestonesChecked(true);
    const stampsHeld = heldStamps(stampProblems, canEditLifecycle).length > 0;
    setShowStampErrors(stampsHeld);
    if (
      validateVenueReferences(form.venue).size > 0
      || validateVenueMap(form.venue).size > 0
      || validateSocialHandles(form.social.handles).size > 0
      || validateMilestoneRows(form.milestones).size > 0
      || scheduleErrors.size > 0
      || stampsHeld
    ) {
      setStatus('');
      // A rejection from the SERVER, if one is still standing, goes now.
      // Nothing is being sent, so its summary is stating a problem that may
      // already be fixed — and the focus move below lands on the first
      // marked field in the form, which would be one of that old
      // rejection's rather than the venue field doing the refusing.
      setError(null);
      // The summary lists the marked fields and takes the focus.
      setRefusedSave((count) => count + 1);
      return;
    }
    if (!beginSave(true)) return;
    setError(null);
    setRefusedSave(0);
    setStatus('');
    // What this save sends, so the rows can be marked saved with these
    // values afterwards, not with anything typed while the save runs.
    const sentLetters = submittedTrackLetters(form.tracks);
    const sentPlaceIds = new Set(form.venue.places.map((place) => String(place.id ?? '').trim()));
    const loaded = { ...baseline.current, stored: withLostSettings(baseline.current.stored, lost.current, liveEventConfig ?? eventConfig) };
    baseline.current = loaded;
    // The days go in date order, as the server stores them (#2481), so the
    // saved rows, an error's row number and the next save's check all agree.
    // The rows take that order when the save starts, so an error for a row
    // lands on the row it names, also when the save is refused.
    const sentDays = eventDaysInDateOrder(form.days);
    const dated = sentDays === form.days ? form : { ...form, days: sentDays };
    if (dated !== form) setForm((current) => (current.days === form.days ? { ...current, days: sentDays } : current));
    const next = toPayload(dated, payloadOptions);
    // A different map picture drops the old caption and credit unless they
    // were changed (imageReplacement.js); null resets a map field.
    const storedMap = loaded.stored?.venue?.map;
    const replaced = next.venue.map && replacedImageText(storedMap, next.venue.map, { imageKey: 'image', reset: null });
    if (replaced) next.venue = { ...next.venue, map: { ...next.venue.map, ...replaced } };
    // The form shows what the save leaves: a reset caption or credit is blank.
    const mapText = replaced ? Object.fromEntries(Object.entries(replaced).map(([key, value]) => [key, value ?? ''])) : null;
    const sentForm = mapText ? { ...dated, venue: { ...dated.venue, map: { ...dated.venue.map, ...mapText } } } : dated;
    const edit = settingsChanges(toPayload(loaded.form, payloadOptions), next, loaded.stored, lost.current);
    // A map edit goes whole, with the whole stored map expected, so text or
    // markers written for one picture never land on another a teammate
    // put there meanwhile: the server then refuses the save.
    // The server compares only the keys a save sends, so every map key goes:
    // the ones the form has, the ones stored, and every key a picture change
    // resets (caption, credit and their display), as null when absent.
    if (isPlain(edit.changes.venue?.map) && isPlain(next.venue?.map) && isPlain(storedMap)) {
      const keys = [...new Set([...Object.keys(next.venue.map), ...Object.keys(storedMap), ...VENUE_MAP_RESETTABLE_KEYS])];
      edit.changes.venue.map = Object.fromEntries(keys.map((key) => [key, next.venue.map[key] ?? null]));
      edit.expected.venue.map = {
        ...Object.fromEntries(keys.map((key) => [key, storedMap[key] ?? null])),
        $present: true,
      };
    }
    // The two parts of the language setting are valid only together, and a site
    // with no setting has neither part stored, so an edit sends both.
    if (edit.changes.contentLanguages) {
      const stored = loaded.stored?.contentLanguages;
      edit.changes.contentLanguages = next.contentLanguages;
      edit.expected.contentLanguages = isPlain(stored)
        ? { default: stored.default ?? null, available: stored.available ?? null, $present: true }
        : null;
    }
    try {
      const response = await call('updateEventConfig', { event: edit }, { alreadyDone: 'unconfirmed' });
      lost.current = null;
      {
        // The saved fields carry the same saved marks the rows get below,
        // so Discard can return to them. A live document merged while the
        // save ran keeps its fields.
        const savedForm = {
          ...sentForm,
          venue: {
            ...sentForm.venue,
            places: sentForm.venue.places.map((place) => (
              place.persisted || sentPlaceIds.has(String(place.id ?? '').trim()) ? { ...place, persisted: true } : place
            )),
          },
          tracks: markTracksSaved(sentForm.tracks, sentLetters),
        };
        baseline.current = {
          form: overlaySent(baseline.current.form, loaded.form, savedForm),
          stored: applySettingsChanges(baseline.current.stored, edit.changes),
        };
        if (acceptSnapshot(response?.updatedAt)) {
          discardTarget.current = {
            form: overlaySent(discardTarget.current.form, loaded.form, savedForm),
            stored: applySettingsChanges(discardTarget.current.stored, edit.changes),
          };
        }
      }
      setSavedMoves((moves) => {
        const now = new Map(moves);
        for (const day of sentForm.days) {
          const before = loaded.form.days.find((other) => other.id === day.id)?.date;
          if (!before || before === day.date) continue;
          const from = moves.get(day.id)?.from ?? before;
          if (from === day.date) now.delete(day.id);
          else now.set(day.id, { dayId: day.id, from, to: day.date, saved: true });
        }
        return now;
      });
      setForm((current) => ({
        ...current,
        venue: {
          ...current.venue,
          // Not over text typed while the save ran.
          ...(mapText && current.venue.map ? {
            map: { ...current.venue.map, ...Object.fromEntries(Object.entries(mapText).filter(([key]) => current.venue.map[key] === form.venue.map[key])) },
          } : {}),
          // A place is saved once its id went out in this save. A place
          // added, or an id changed, while the save ran is not saved yet.
          places: current.venue.places.map((place) => (
            place.persisted || sentPlaceIds.has(String(place.id ?? '').trim())
              ? { ...place, persisted: true }
              : place
          )),
        },
        // The sent letters are now the ones sessions can point at.
        tracks: markTracksSaved(current.tracks, sentLetters),
      }));
      setVenueChecked(false);
      setSocialChecked(false);
      setMilestonesChecked(false);
      setStatus('Saved. The site picks the change up live.');
      // The line above is the record and it announces; the bar repeats it.
      showToast(organization ? 'Site settings saved.' : 'Event settings saved.', { announce: false });
    } catch (err) {
      if (mayBeStored(err)) lost.current = applySettingsChanges(lost.current, edit.changes);
      if (captureUnconfirmed(err)) return;
      // The server's path ends in "default", which no organizer can find on this page.
      setError(withFieldNames(err, { 'contentLanguages.default': 'Language for a new visitor' }));
    } finally {
      setSaving(false);
    }
  }


  // Show the live settings. The fields mount again, so a date typed without
  // its time goes too.
  function discard() {
    baseline.current = discardTarget.current;
    sentInstants.current = {};
    setForm(discardTarget.current.form);
    dismiss();
    setStampProblems({});
    setGeneration((count) => count + 1);
    setError(null);
    setStatus('');
    setRefusedSave(0);
    setVenueChecked(false);
    setSocialChecked(false);
    setMilestonesChecked(false);
    setShowStampErrors(false);
    showToast('Changes discarded.');
  }

  const verified = senderDomainVerified(eventConfig?.sender);
  // The days whose date differs from the saved one, then the ones this visit moved.
  const dayMoves = new Map(ticketing?.provider === 'stripe' ? savedMoves : []);
  if (ticketing?.provider === 'stripe') {
    for (const day of form.days) {
      const from = baseline.current.form.days.find((other) => other.id === day.id)?.date;
      // A date field takes a year of up to six digits; the save refuses it.
      if (from && /^\d{4}-\d\d-\d\d$/.test(day.date) && day.date !== from) dayMoves.set(day.id, { dayId: day.id, from, to: day.date, saved: false });
    }
  }

  // The phase the site is in now, from the saved config: what visitors see.
  const phase = getEventPhase(eventConfig);
  const stampWords = (key) => {
    const instant = stampToInstant(form[key], form.timezone);
    if (instant) return `${describeEventDateTime(new Date(instant), stampZone(form.timezone))}.`;
    return form[key] || 'Not set.';
  };
  const zoneWords = isKnownTimeZone(form.timezone) ? `On the event’s clock (${form.timezone}).` : 'On the event’s clock.';
  const changedSections = new Set(Object.keys(unsaved.changes).map((key) => SECTION_OF_KEY[key]));
  const sections = SECTIONS.filter((section) => !organization || ORGANIZATION_SECTIONS.has(section.id)).map((section) => ({ ...section, changed: changedSections.has(section.id) }));
  const firstLanguageError = errorFor('contentLanguages.default');
  // That field leaves with Spanish, so its error moves to the checkbox.
  const languagesError = errorFor('contentLanguages') ?? errorFor('contentLanguages.available')
    ?? (form.contentLanguages.available.includes('es') ? null : firstLanguageError);
  const descriptionLength = form.seo.description.trim().length;

  return (
    // noValidate: the form answers for its own fields (issue #219). Left to
    // the browser, a url or email field it calls invalid stops the submit
    // with a bubble, so this form's check never runs and nothing is marked.
    // The fields keep their types for the keyboard each one brings up.
    <EditHold holdKey="config/event">
    <form id={FORM_ID} ref={formRef} className="flex flex-col gap-md" onSubmit={submit} noValidate>
      <AdminPageHeader
        title={organization ? 'Site' : 'Event'}
        description={organization
          ? 'The time zone, contacts and social accounts that your site and emails use.'
          : 'The name, dates, place and contacts that appear across your site and emails.'}
      />

      <SettingsLayout key={generation} label="Event settings sections" sections={sections}>
        {/* One sentence from the first frame: the result of the last save,
            or what saving does, so a result never moves the cards. */}
        <p className="admin-settings-status" role="status">
          {status || 'Changes show on the site as soon as you save them.'}
        </p>
        {/* Takes the focus when a save's answer is lost. */}
        <div ref={pendingRef} tabIndex={-1} className="admin-settings-pending">
          <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
        </div>
        <ServerErrorSummary error={error} errorRef={errorRef} formRef={formRef} />
        <FormErrorSummary formRef={formRef} attempt={refusedSave} active={refusedSave > 0} />

        <SettingsSection id="basics" label="Basics">
          <Panel
            title="Basics"
            description={organization ? 'Your organizer profile holds the name, the description and the website.' : 'Shown in the site header, the browser tab and every email.'}
            actions={organization ? <Link to="/admin/events/organizer/profile" className={linkButtonClass}>Edit organizer profile</Link> : undefined}
          >
            <div className="admin-settings-fields">
              {organization ? null : (
                <TextField
                  label="Event name"
                  autoCapitalize="words"
                  value={form.name}
                  onChange={(value) => setForm((c) => ({ ...c, name: value }))}
                  error={errorFor('name')}
                />
              )}
              <TextField
                label="Short name"
                autoCapitalize="words"
                hint="Used in the site header and in email subjects."
                value={form.shortName}
                onChange={(value) => setForm((c) => ({ ...c, shortName: value }))}
                error={errorFor('shortName')}
              />
              {organization ? null : (
                <div className="admin-settings-field--wide">
                  <TextField
                    label="One-line description"
                    optional
                    hint="A short phrase shown beside the event name."
                    value={form.tagline}
                    onChange={(value) => setForm((c) => ({ ...c, tagline: value }))}
                    error={errorFor('tagline')}
                  />
                </div>
              )}
              <div className="admin-settings-field--wide">
                <TimeZoneField
                  hint="Every date and send time on the site and in emails uses this zone."
                  value={form.timezone}
                  onChange={(value) => setForm((c) => ({ ...c, timezone: value }))}
                  error={errorFor('timezone')}
                  days={form.days}
                />
              </div>
            </div>
          </Panel>
        </SettingsSection>

        <SettingsSection id="languages" label="Languages">
          <Panel title="Languages" description="The site is in English. You can offer it in Spanish too.">
            <div className="admin-settings-fields">
              <div className="admin-settings-field--wide">
                <CheckboxField
                  label="Offer the site in Spanish too"
                  hint="Visitors can choose Spanish on the site. Menus and buttons change to Spanish, and each text you wrote stays in English until you add its Spanish. If you turn this off, your Spanish texts stay saved."
                  checked={form.contentLanguages.available.includes('es')}
                  onChange={(on) => setGroup('contentLanguages', on ? { available: ['en', 'es'] } : { default: 'en', available: ['en'] })}
                  aria-invalid={languagesError ? 'true' : undefined}
                  aria-describedby={languagesError ? 'site-languages-error' : undefined}
                />
                <FieldError id="site-languages-error" message={languagesError} />
              </div>
              {form.contentLanguages.available.includes('es') ? (
                <SelectField
                  label="Language for a new visitor"
                  hint="For a visitor whose browser is set to a language other than English or Spanish. Emails use it too when we do not know the person’s language."
                  value={form.contentLanguages.default}
                  onChange={(value) => setGroup('contentLanguages', { default: value })}
                  options={[{ value: 'en', label: 'English' }, { value: 'es', label: 'Spanish' }]}
                  error={firstLanguageError}
                />
              ) : null}
            </div>
          </Panel>
        </SettingsSection>

        {organization ? null : (
          <>
            <SettingsSection id="dates" label="Days and tracks">
              <EventDaysEditor
                days={form.days}
                onChange={(days) => setForm((c) => ({ ...c, days }))}
                errorFor={errorFor}
                dayUsage={dayUsage}
                usageReady={liveReady && draftsReady}
                moves={dayMoves}
              />
              <EventTracksEditor
                tracks={form.tracks}
                onChange={(tracks) => setForm((c) => ({ ...c, tracks }))}
                errorFor={errorFor}
                trackUsage={trackUsage}
                usageReady={liveReady && draftsReady}
              />
            </SettingsSection>

            <SettingsSection id="venue" label="Venue and rooms">
              <Panel title="Venue" description="Where people go. The site shows this address.">
                <div className="admin-settings-fields">
                  <div className="admin-settings-field--wide">
                    <TextField
                      label="Venue name"
                      autoCapitalize="words"
                      width="lg"
                      value={form.venue.name}
                      onChange={(value) => setGroup('venue', { name: value })}
                      error={errorFor('venue.name')}
                    />
                  </div>
                  <TextField
                    label="Street address"
                    autoCapitalize="words"
                    value={form.venue.addressLine1}
                    onChange={(value) => setGroup('venue', { addressLine1: value })}
                  />
                  <TextField
                    label="Building, floor or suite"
                    optional
                    value={form.venue.addressLine2}
                    onChange={(value) => setGroup('venue', { addressLine2: value })}
                  />
                  <TextField
                    label="City"
                    autoCapitalize="words"
                    value={form.venue.city}
                    onChange={(value) => setGroup('venue', { city: value })}
                  />
                  <TextField
                    label="State or region"
                    autoCapitalize="words"
                    value={form.venue.region}
                    onChange={(value) => setGroup('venue', { region: value })}
                  />
                  <TextField
                    label="ZIP or postal code"
                    width="sm"
                    value={form.venue.postalCode}
                    onChange={(value) => setGroup('venue', { postalCode: value })}
                  />
                  <TextField
                    label="Country"
                    value={form.venue.country}
                    onChange={(value) => setGroup('venue', { country: value })}
                  />
                  <div className="admin-settings-field--wide">
                    <TextField
                      label="Directions link"
                      optional
                      width="lg"
                      hint="A link to directions or a map. A Map block that uses the event venue links here."
                      value={form.venue.mapUrl}
                      onChange={(value) => setGroup('venue', { mapUrl: value })}
                    />
                  </div>
                </div>
              </Panel>
              <VenueReferenceEditor
                venue={form.venue}
                onChange={(patch) => setGroup('venue', patch)}
                errorFor={errorFor}
                placeUsage={placeUsage}
                storedMapImage={baseline.current.stored?.venue?.map?.image ?? ''}
              />
            </SettingsSection>

            <SettingsSection id="registration" label="Registration">
              <Panel title="Registration" description={`When people can sign up and where the register button goes. ${zoneWords}`}>
                <div className="admin-settings-fields">
                  <TextField
                    label="Registration opens"
                    type="datetime-local"
                    value={form.registration.opensAt}
                    onChange={(value) => setGroup('registration', { opensAt: value })}
                    error={errorFor('registration.opensAt') ?? errorFor('registration')}
                  />
                  <TextField
                    label="Registration closes"
                    type="datetime-local"
                    hint={ticketing?.provider === 'stripe' ? 'Public ticket sales also stop at this date. An operator can still issue complimentary tickets.' : undefined}
                    value={form.registration.closesAt}
                    onChange={(value) => setGroup('registration', { closesAt: value })}
                    error={errorFor('registration.closesAt')}
                  />
                  {/* The registration action (M7 issue 8). One destination, used
                      both by the control the site draws and by the registration
                      email the manual ticket provider sends, so the two can never
                      point at different places. Leaving the URL empty is a real
                      answer: no control is drawn anywhere. */}
                  {ticketing?.provider === 'stripe' ? null : (
                    <SelectField
                      label="Where people register"
                      width="md"
                      hint={REGISTER_PLACE_HINTS[form.registration.registerAt]}
                      value={form.registration.registerAt}
                      onChange={(value) => setGroup('registration', { registerAt: value })}
                      options={REGISTER_PLACE_OPTIONS}
                      error={errorFor('registration.registerAt')}
                    />
                  )}
                  {ticketing?.provider !== 'stripe' && form.registration.registerAt === 'site' ? (
                    <div className="admin-settings-field--wide">
                      <CheckboxField
                        label="Email the Owners about new requests"
                        hint="At most one email a day, to each Owner, when people asked to attend. None after the event ends."
                        checked={form.registration.requestEmails}
                        onChange={(value) => setGroup('registration', { requestEmails: value })}
                      />
                    </div>
                  ) : null}
                  {ticketing?.provider === 'stripe' || form.registration.registerAt === 'link' ? (
                    <div className="admin-settings-field--wide">
                      <TextField
                        label="Register button link"
                        optional={ticketing?.provider === 'stripe'}
                        width="lg"
                        type="url"
                        hint={ticketing?.provider === 'stripe' ? 'Starts with https://. The site shows this button until you publish tickets. Leave it empty for no button.' : 'Starts with https://.'}
                        value={form.registration.registerAt === 'link' ? form.registration.externalUrl : ''}
                        onChange={(value) => setGroup('registration', {
                          externalUrl: value,
                          // A Stripe site has no place to choose, so the link is the choice.
                          ...(ticketing?.provider === 'stripe' ? { registerAt: value.trim() ? 'link' : 'none' } : {}),
                        })}
                        error={errorFor('registration.externalUrl')}
                      />
                    </div>
                  ) : null}
                  {ticketing?.provider !== 'stripe' && form.registration.registerAt === 'none' ? null : (
                    <TextField
                      label="Register button says"
                      optional
                      hint="Leave it empty for “Register”."
                      value={form.registration.actionLabel}
                      onChange={(value) => setGroup('registration', { actionLabel: value })}
                      error={errorFor('registration.actionLabel')}
                    />
                  )}
                  {/* The goal (issue #180): the overview sets the approved count
                      against it. A text field with a numeric keyboard rather than
                      type="number", because a number field reads an entry it cannot
                      parse as empty, and an empty goal is sent as null, which would
                      clear the stored goal instead of refusing the entry. */}
                  <TextField
                    label="Registration goal"
                    width="xs"
                    inputMode="numeric"
                    hint="The overview compares approved attendees with this number. Anyone can read it. Leave it empty for no goal."
                    value={form.registration.goal}
                    onChange={(value) => setGroup('registration', { goal: value })}
                    error={errorFor('registration.goal')}
                    className="tabular-nums"
                  />
                </div>
              </Panel>
            </SettingsSection>

            <SettingsSection id="going-public" label="Going public">
              {/* The lifecycle dates (audit 07 #1). Nothing else sets them, and
                  without an announce date the site stays in draft for good. */}
              <Panel title="Announce and archive" description="These dates start the countdown and archive the event. They do not open or close the site. Use Unpublished changes for that.">
                <div className="admin-settings-fields">
                  <p className="admin-settings-field--wide text-admin-sm text-admin-ink">
                    <span className="font-semibold">Phase now:</span> {PHASE_WORDS[phase] ?? phase}
                  </p>
                  {canEditLifecycle ? (
                    <>
                      <div id="announced-date" tabIndex={-1} className="admin-settings-field--wide">
                        <EventDateTimeField
                          label="Announced"
                          value={stampFieldValue('announcedAt')}
                          timeZone={form.timezone}
                          onChange={setStamp('announcedAt')}
                          onProblemChange={stampProblem('announcedAt')}
                          showError={showStampErrors || Boolean(errorFor('announcedAt'))}
                          error={errorFor('announcedAt')}
                          hint="Before this date the home page has no countdown, and registration answers stay open to change."
                          summaryPrefix="Announced"
                          emptySummary="Not set. The home page has no countdown."
                          clearable
                        />
                      </div>
                      <div className="admin-settings-field--wide">
                        <EventDateTimeField
                          label="Archived"
                          value={stampFieldValue('archivedAt')}
                          timeZone={form.timezone}
                          onChange={setStamp('archivedAt')}
                          onProblemChange={stampProblem('archivedAt')}
                          showError={showStampErrors || Boolean(errorFor('archivedAt'))}
                          error={errorFor('archivedAt')}
                          hint="From this date the event reads as archived. Set the announce date first."
                          summaryPrefix="Archived"
                          emptySummary="Not set. The event is not archived."
                          clearable
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <p className="text-admin-sm font-semibold text-admin-ink">Announced</p>
                        <p className="text-admin-base text-admin-ink">{stampWords('announcedAt')}</p>
                      </div>
                      <div>
                        <p className="text-admin-sm font-semibold text-admin-ink">Archived</p>
                        <p className="text-admin-base text-admin-ink">{stampWords('archivedAt')}</p>
                      </div>
                      <p className="admin-settings-field--wide text-admin-sm text-admin-ink-secondary">
                        Our team sets these dates. To change them, contact us.
                      </p>
                    </>
                  )}
                </div>
              </Panel>
              <MilestonesEditor
                milestones={form.milestones}
                onChange={(milestones) => setForm((current) => ({ ...current, milestones }))}
                errorFor={errorFor}
              />
            </SettingsSection>
          </>
        )}

        {organization ? null : (
          <SettingsSection id="home-page" label="Home page">
            <Panel title="Countdown deadline" description="Before the event, the home page counts down to its start. Point the countdown at a real deadline instead, such as the end of an early-bird price. Once it passes, the page counts down to the event again.">
              {form.announcedAt ? null : <DraftNote canEdit={canEditLifecycle} />}
              <div className="admin-settings-fields">
                <TextField
                  label="Deadline name"
                  hint="The heading over the countdown. For example: Early-bird price ends."
                  value={form.homePage.deadlineLabel}
                  onChange={(value) => setGroup('homePage', { deadlineLabel: value })}
                  error={errorFor('homePage.deadline.label')}
                />
                {/* A stored Spanish name stays in reach after the site drops Spanish. */}
                {form.contentLanguages.available.includes('es') || form.homePage.deadlineLabelEs ? (
                  <TextField
                    label="Deadline name in Spanish"
                    optional
                    lang="es"
                    hint="Leave it empty to show the name above on the Spanish page too."
                    value={form.homePage.deadlineLabelEs}
                    onChange={(value) => setGroup('homePage', { deadlineLabelEs: value })}
                    error={errorFor('homePage.deadline.labelEs')}
                  />
                ) : null}
                <div className="admin-settings-field--wide">
                  <EventDateTimeField
                    label="Deadline"
                    value={form.deadlineAt}
                    timeZone={form.timezone}
                    onChange={(instant) => setForm((current) => ({ ...current, deadlineAt: instant ?? '' }))}
                    onProblemChange={stampProblem('deadlineAt')}
                    showError={showStampErrors || Boolean(errorFor('homePage.deadline.at'))}
                    error={errorFor('homePage.deadline.at')}
                    hint="Use the same moment as the ticket sales end or registration close it names."
                    summaryPrefix={form.announcedAt ? 'Counts down to' : 'Set for'}
                    emptySummary={form.announcedAt ? 'Not set. The page counts down to the event.' : 'Not set.'}
                    clearable
                  />
                </div>
              </div>
            </Panel>
            <Panel title="During and after the event" description="What the top of the home page adds once the event starts and once it ends. It follows your event dates. Leave a field empty and it adds nothing.">
              {form.announcedAt ? null : <DraftNote canEdit={canEditLifecycle} />}
              <div className="admin-settings-fields">
                <TextField
                  label="Watch live link"
                  hint="From the first day’s start to the last day’s end, the home page says “Happening now” and shows a Watch live button. Use a page on this site, such as /live, or an https:// link."
                  inputMode="url"
                  value={form.homePage.liveUrl}
                  onChange={(value) => setGroup('homePage', { liveUrl: value })}
                  error={errorFor('homePage.liveUrl')}
                />
                <TextField
                  label="Recap or recordings link"
                  hint="After the event, a thank-you and this link take the place of the register button. Use a page on this site, such as /recap, or an https:// link."
                  inputMode="url"
                  value={form.homePage.recapUrl}
                  onChange={(value) => setGroup('homePage', { recapUrl: value })}
                  error={errorFor('homePage.recapUrl')}
                />
                <TextField
                  label="Recap button text"
                  hint="Leave it empty for “See the recap”."
                  value={form.homePage.recapLabel}
                  onChange={(value) => setGroup('homePage', { recapLabel: value })}
                  error={errorFor('homePage.recapLabel')}
                />
                {form.contentLanguages.available.includes('es') || form.homePage.recapLabelEs ? (
                  <TextField
                    label="Recap button text in Spanish"
                    optional
                    lang="es"
                    hint="Leave it empty to show the text above on the Spanish page too."
                    value={form.homePage.recapLabelEs}
                    onChange={(value) => setGroup('homePage', { recapLabelEs: value })}
                    error={errorFor('homePage.recapLabelEs')}
                  />
                ) : null}
                <TextField
                  label="Next event dates"
                  hint="Shown with the thank-you after the event, as you write it. For example: October 14–16, 2027."
                  value={form.homePage.nextDates}
                  onChange={(value) => setGroup('homePage', { nextDates: value })}
                  error={errorFor('homePage.nextDates')}
                />
                {form.contentLanguages.available.includes('es') || form.homePage.nextDatesEs ? (
                  <TextField
                    label="Next event dates in Spanish"
                    optional
                    lang="es"
                    hint="Leave it empty to show the dates above on the Spanish page too. For example: 14–16 de octubre de 2027."
                    value={form.homePage.nextDatesEs}
                    onChange={(value) => setGroup('homePage', { nextDatesEs: value })}
                    error={errorFor('homePage.nextDatesEs')}
                  />
                ) : null}
              </div>
            </Panel>
          </SettingsSection>
        )}

        <SettingsSection id="contacts" label="Email and contacts">
          <Panel title="Email" description={organization ? 'How your emails are signed and where replies go.' : 'How your event emails are signed and where replies go.'}>
            <div className="admin-settings-fields">
              <div className="admin-settings-field--wide admin-settings-readonly">
                <span>
                  Emails come from <b>{eventConfig?.sender?.email || 'no address yet'}</b>.{' '}
                  <StatusBadge tone={verified ? 'ok' : 'caution'}>
                    {verified ? 'Sender domain verified' : 'Sender domain not verified'}
                  </StatusBadge>
                </span>
                <span className="text-admin-ink-secondary">Our team manages email setup. To send from a different address, contact us.</span>
              </div>
              <TextField
                label="Sender name"
                autoCapitalize="words"
                hint={canEditSender ? 'What people see in their inbox.' : 'What people see in their inbox. Our team can change it.'}
                value={form.sender.name}
                onChange={(value) => setGroup('sender', { name: value })}
                error={errorFor('sender.name')}
                readOnly={!canEditSender}
              />
              <TextField
                label="Replies go to"
                hint={canEditSender ? undefined : 'Our team can change it.'}
                type="email"
                value={form.sender.replyTo}
                onChange={(value) => setGroup('sender', { replyTo: value })}
                error={errorFor('sender.replyTo')}
                readOnly={!canEditSender}
              />
              {onSiteHost(eventConfig?.sender?.email) ? (
                <SiteMailRecipients address={eventConfig.sender.email} onUnsaved={setMailUnsaved} />
              ) : null}
            </div>
          </Panel>
          <Panel title="Contacts" description={organization ? 'Who runs the site and where people can ask for help.' : 'Who runs the event and where attendees can ask for help.'}>
            <div className="admin-settings-fields">
              <TextField
                label={organization ? 'Organization that runs the site' : 'Organization running the event'}
                autoCapitalize="words"
                value={form.legal.operatorName}
                onChange={(value) => setGroup('legal', { operatorName: value })}
                error={errorFor('legal.operatorName')}
              />
              <TextField
                label="Help email"
                hint={organization ? 'People write here with questions.' : 'Attendees write here with questions.'}
                type="email"
                value={form.legal.supportEmail}
                onChange={(value) => setGroup('legal', { supportEmail: value })}
                error={errorFor('legal.supportEmail')}
              />
              <TextField
                label="Code of conduct reports"
                hint={organization ? 'People write here about safety or conduct concerns.' : 'Attendees write here about safety or conduct concerns.'}
                type="email"
                value={form.legal.conductEmail}
                onChange={(value) => setGroup('legal', { conductEmail: value })}
                error={errorFor('legal.conductEmail')}
              />
              <TextField
                label="Contact form inbox"
                hint="Messages from the site's Contact page arrive here. Leave empty for no contact form."
                type="email"
                value={form.legal.contactEmail}
                onChange={(value) => setGroup('legal', { contactEmail: value })}
                error={errorFor('legal.contactEmail')}
              />
            </div>
            {organization ? null : (
              <EventCoOrganizerFields
                coOrganizers={form.coOrganizers}
                onChange={(coOrganizers) => setForm((current) => ({ ...current, coOrganizers }))}
                errorFor={errorFor}
                hint="Other organizations that run the event with you. The site footer and the emails name them after the organization running the event, so add only the others. Sponsors stay on their own page."
              />
            )}
          </Panel>
        </SettingsSection>

        <SettingsSection id="sharing" label="Search and sharing">
          {organization ? null : <Panel title="Search" description="How the event and its organizer show in search results.">
            <div className="admin-settings-fields">
              <div className="admin-settings-field--wide">
                <TextAreaField
                  label="Search description"
                  rows={2}
                  hint={`${descriptionLength} ${descriptionLength === 1 ? 'character' : 'characters'}. Search results show about the first 160.`}
                  value={form.seo.description}
                  onChange={(value) => setGroup('seo', { description: value })}
                />
              </div>
              <TextField
                label="Organizer name"
                autoCapitalize="words"
                value={form.seo.organizerName}
                onChange={(value) => setGroup('seo', { organizerName: value })}
              />
              <TextField
                label="Organizer website"
                type="url"
                value={form.seo.organizerUrl}
                onChange={(value) => setGroup('seo', { organizerUrl: value })}
              />
            </div>
          </Panel>}
          <SocialHandlesEditor
            organization={organization}
            social={form.social}
            onChange={(patch) => setGroup('social', patch)}
            errorFor={errorFor}
          />
        </SettingsSection>

        {organization ? null : <SettingsSection id="speaker-resources" label="Speaker resources">
          <Panel title="Speaker resources" description="A slide template link on each speaker’s dashboard. Leave both fields empty to show none.">
            <div className="admin-settings-fields">
              <TextField
                label="Link text"
                value={form.speakerResources.slideTemplate.label}
                onChange={(value) => setSlideTemplate({ label: value })}
                error={errorFor('speakerResources.slideTemplate.label')}
              />
              <TextField
                label="Slide template link"
                hint="Starts with http:// or https://."
                type="url"
                value={form.speakerResources.slideTemplate.url}
                onChange={(value) => setSlideTemplate({ url: value })}
                error={errorFor('speakerResources.slideTemplate.url')}
              />
            </div>
          </Panel>
        </SettingsSection>}
      </SettingsLayout>

      <SaveBar
        count={saveBarCount(unsaved.count, { saving, unconfirmed: unconfirmedSave })}
        where={organization ? 'in site settings' : 'in event settings'}
        form={FORM_ID}
        onDiscard={discard}
        busy={saving}
      />
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </form>
    </EditHold>
  );
}
