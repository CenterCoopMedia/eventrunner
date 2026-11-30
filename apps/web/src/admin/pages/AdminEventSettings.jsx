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
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { senderDomainVerified } from 'shared/readiness';
import { getEventPhase } from 'shared/config';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { applySettingsChanges, settingsChanges } from '../settingsChanges.js';
import { useSavedMessage } from '../useSavedMessage.js';
import {
  FieldError,
  Panel,
  SaveStatus,
  ServerErrorSummary,
  TextField,
  primaryButtonClass,
} from '../components/formControls.jsx';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import {
  describeEventDateTime,
  isKnownTimeZone,
  resolveEventDateTime,
  splitEventDateTime,
  toStoredInstant,
} from '../../lib/eventDateTime.js';
import AdminPageHeader, { StatusBadge } from '../components/adminChrome.jsx';
import { subscribeAdminCollection } from '../adminSource.js';
import { focusFirstError } from '../../lib/focusFirstError.js';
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
import BusyLabel from '../../components/BusyLabel.jsx';

/** Shared empty result, so a render with no errors is not a new Map. */
const NO_ERRORS = new Map();

/** Each phase getEventPhase returns, in the words this page shows. */
const PHASE_WORDS = {
  draft: 'Draft. The site is not announced yet.',
  announced: 'Announced. Registration is not open yet.',
  registration_open: 'Registration is open.',
  registration_closed: 'Registration is closed. The event has not started.',
  in_progress: 'The event is happening now.',
  ended: 'The event has ended.',
  archived: 'Archived.',
};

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
  return {
    name: c.name ?? '',
    shortName: c.shortName ?? '',
    announcedAt: typeof c.announcedAt === 'string' ? c.announcedAt : '',
    archivedAt: typeof c.archivedAt === 'string' ? c.archivedAt : '',
    tagline: c.tagline ?? '',
    timezone: c.timezone ?? '',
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
      externalUrl: registration.externalUrl ?? '',
      actionLabel: registration.actionLabel ?? '',
      goal: registration.goal == null ? '' : String(registration.goal),
    },
    milestones: normalizeMilestones(c.milestones),
    legal: {
      operatorName: legal.operatorName ?? '',
      supportEmail: legal.supportEmail ?? '',
      conductEmail: legal.conductEmail ?? '',
    },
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
      externalUrl: orNull(form.registration.externalUrl),
      actionLabel: orNull(form.registration.actionLabel),
      goal: goalPayload(form.registration.goal),
    },
    milestones: milestonesPayload(form.milestones),
    legal: {
      operatorName: orNull(form.legal.operatorName),
      supportEmail: orNull(form.legal.supportEmail),
      conductEmail: orNull(form.legal.conductEmail),
    },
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
  const { eventConfig, liveEventConfig, sources } = useEventConfig();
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
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [status, setStatus] = useSavedMessage(toPayload(form, payloadOptions));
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
  // Adopt the first event document. Later listener values can arrive while
  // the operator is editing, so the transaction checks against this baseline.
  const adoptedRef = useRef(sources.event === 'live');
  const baseline = useRef({ form, stored: liveEventConfig ?? eventConfig });

  useEffect(() => {
    if (adoptedRef.current || sources.event !== 'live') return;
    adoptedRef.current = true;
    if (JSON.stringify(toPayload(form)) !== JSON.stringify(toPayload(baseline.current.form))) return;
    const adopted = toForm(eventConfig);
    baseline.current = { form: adopted, stored: liveEventConfig ?? eventConfig };
    setForm(adopted);
  }, [sources.event, eventConfig, liveEventConfig, form]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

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
  const localVenueErrors = useMemo(
    () => validateVenueReferences(form.venue),
    [form.venue],
  );
  // THE MAP IS CHECKED AT SUBMIT, NOT WHILE TYPING (issue #219). The places
  // and movements above mark their fields as they are typed; the map's
  // fields say nothing until a save is attempted, because until then there
  // is no map to be wrong about. Neither set disables the save control — a
  // dead button is a form telling somebody "no" without telling them which
  // field said it — so both are refused in submit instead. They clear
  // themselves as the fields are fixed, so nobody is arguing with a stale
  // message.
  const [mapChecked, setMapChecked] = useState(false);
  const mapErrors = useMemo(
    () => (mapChecked ? validateVenueMap(form.venue) : NO_ERRORS),
    [mapChecked, form.venue],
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
  const [stampProblems, setStampProblems] = useState({});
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
  const errorFor = (field) =>
    localVenueErrors.get(field)
    ?? mapErrors.get(field)
    ?? socialErrors.get(field)
    ?? milestoneErrors.get(field)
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
    //
    // BOTH validators refuse here, for one reason each. The places and the
    // movements are checked as they are typed, so their fields are already
    // marked — but the save control stays live (interface guidelines: a
    // submit control is never disabled for a validation state), and without
    // this the marked form was still sent and the refusal came back from the
    // server a round trip later. The map is checked only from here, because
    // its fields say nothing until a save is attempted.
    setMapChecked(true);
    setSocialChecked(true);
    setMilestonesChecked(true);
    const stampsHeld = canEditLifecycle && Object.values(stampProblems).some(Boolean);
    setShowStampErrors(stampsHeld);
    if (
      localVenueErrors.size > 0
      || validateVenueMap(form.venue).size > 0
      || validateSocialHandles(form.social.handles).size > 0
      || validateMilestoneRows(form.milestones).size > 0
      || stampsHeld
    ) {
      setStatus('');
      // A rejection from the SERVER, if one is still standing, goes now.
      // Nothing is being sent, so its summary is stating a problem that may
      // already be fixed — and the focus move below lands on the first
      // marked field in the form, which would be one of that old
      // rejection's rather than the venue field doing the refusing.
      setError(null);
      // After the render that marks the fields, not before it.
      window.setTimeout(() => focusFirstError(formRef.current), 0);
      return;
    }
    if (!beginSave(true)) return;
    setError(null);
    setStatus('');
    // What this save sends, so the rows can be marked saved with these
    // values afterwards, not with anything typed while the save runs.
    const sentLetters = submittedTrackLetters(form.tracks);
    const sentPlaceIds = new Set(form.venue.places.map((place) => String(place.id ?? '').trim()));
    const loaded = baseline.current;
    const next = toPayload(form, payloadOptions);
    // A different map picture drops the old caption and credit unless they
    // were changed (imageReplacement.js); null resets a map field.
    const storedMap = loaded.stored?.venue?.map;
    const replaced = next.venue.map && replacedImageText(storedMap, next.venue.map, { imageKey: 'image', reset: null });
    if (replaced) next.venue = { ...next.venue, map: { ...next.venue.map, ...replaced } };
    // The form shows what the save leaves: a reset caption or credit is blank.
    const mapText = replaced ? Object.fromEntries(Object.entries(replaced).map(([key, value]) => [key, value ?? ''])) : null;
    const sentForm = mapText ? { ...form, venue: { ...form.venue, map: { ...form.venue.map, ...mapText } } } : form;
    const edit = settingsChanges(toPayload(loaded.form, payloadOptions), next, loaded.stored);
    try {
      await call('updateEventConfig', { event: edit });
      if (baseline.current === loaded) {
        baseline.current = { form: sentForm, stored: applySettingsChanges(loaded.stored, edit.changes) };
      }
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
      setSocialChecked(false);
      setMilestonesChecked(false);
      setStatus('Saved. The site picks the change up live.');
      // The line above is the record and it announces; the bar repeats it.
      showToast('Event settings saved.', { announce: false });
    } catch (err) {
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  const verified = senderDomainVerified(eventConfig?.sender);
  // The phase the site is in now, from the saved config: what visitors see.
  const phase = getEventPhase(eventConfig);
  const stampWords = (key) => {
    const instant = stampToInstant(form[key], form.timezone);
    if (instant) return `${describeEventDateTime(new Date(instant), stampZone(form.timezone))}.`;
    return form[key] || 'Not set.';
  };

  return (
    // noValidate: the form answers for its own fields (issue #219). Left to
    // the browser, a url or email field it calls invalid stops the submit
    // with a bubble, so this form's check never runs and nothing is marked.
    // The fields keep their types for the keyboard each one brings up.
    <form ref={formRef} className="flex flex-col gap-md" onSubmit={submit} noValidate>
      <AdminPageHeader help="Name, dates, venue, milestones, social accounts, and the addresses the site and its email use."
        title="Event"
        description="Name, dates, venue, milestones, social accounts, and the addresses the site and its email use."
        actions={
          <button
            type="submit"
            className={primaryButtonClass}
            aria-disabled={saving || unconfirmedSave || undefined}
            aria-busy={saving || undefined}
          >
            <BusyLabel busy={saving} pending="Saving event settings…">Save event settings</BusyLabel>
          </button>
        }
      />

      <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
      <ServerErrorSummary error={error} errorRef={errorRef} />
      {status ? <SaveStatus message={status} /> : null}

      <div className="admin-settings-groups">
        <div role="group" aria-labelledby="event-settings-essentials">
          <div className="admin-section-intro">
            <p id="event-settings-essentials" className="admin-settings-group-title">Event essentials</p>
            <p>The name, event days, and session tracks that shape the schedule.</p>
          </div>
          <div className="admin-settings-grid admin-settings-grid--essentials">
            <Panel help="Set the event name and the local clock used across the site." className="admin-settings-card" title="Identity" description="The event name and time zone used on the site and in email.">
              <div className="admin-settings-fields">
                <TextField help="Use the full name attendees should see on the site and in event emails."
                  label="Event name"
                  value={form.name}
                  onChange={(value) => setForm((c) => ({ ...c, name: value }))}
                  error={errorFor('name')}
                />
                <TextField help="Used in the header and in email subjects."
                  label="Short name"
                  value={form.shortName}
                  onChange={(value) => setForm((c) => ({ ...c, shortName: value }))}
                  error={errorFor('shortName')}
                  
                />
                <div className="admin-settings-field--wide">
                  <TextField help="Write a short phrase that explains the event beside its name."
                    label="Tagline"
                    value={form.tagline}
                    onChange={(value) => setForm((c) => ({ ...c, tagline: value }))}
                    error={errorFor('tagline')}
                  />
                </div>
                <div className="admin-settings-field--wide">
                  <TimeZoneField help="Choose the city or region whose local clock the event follows. Event dates and send times use this zone."
                    value={form.timezone}
                    onChange={(value) => setForm((c) => ({ ...c, timezone: value }))}
                    error={errorFor('timezone')}
                    days={form.days}
                  />
                </div>
              </div>
            </Panel>
            <EventDaysEditor
              days={form.days}
              onChange={(days) => setForm((c) => ({ ...c, days }))}
              errorFor={errorFor}
              dayUsage={dayUsage}
              usageReady={liveReady && draftsReady}
            />
            <EventTracksEditor
              tracks={form.tracks}
              onChange={(tracks) => setForm((c) => ({ ...c, tracks }))}
              errorFor={errorFor}
              trackUsage={trackUsage}
              usageReady={liveReady && draftsReady}
            />
          </div>
        </div>
        <div role="group" aria-labelledby="event-settings-venue">
          <div className="admin-section-intro">
            <p id="event-settings-venue" className="admin-settings-group-title">Venue and wayfinding</p>
            <p>Address, rooms, walking routes, and the venue map.</p>
          </div>
          <div className="admin-settings-grid">
            <Panel help="Set the main event location and its mailing address." className="admin-settings-card" title="Venue" description="The main event location and its street address.">
              <div className="admin-settings-fields">
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Venue name"
                  value={form.venue.name}
                  onChange={(value) => setGroup('venue', { name: value })}
                  error={errorFor('venue.name')}
                />
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Address line 1"
                  value={form.venue.addressLine1}
                  onChange={(value) => setGroup('venue', { addressLine1: value })}
                />
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Address line 2"
                  value={form.venue.addressLine2}
                  onChange={(value) => setGroup('venue', { addressLine2: value })}
                />
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="City"
                  value={form.venue.city}
                  onChange={(value) => setGroup('venue', { city: value })}
                />
                <TextField help="Enter the state, province or region for the venue address."
                  label="Region"
                  value={form.venue.region}
                  onChange={(value) => setGroup('venue', { region: value })}
                />
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Postal code"
                  value={form.venue.postalCode}
                  onChange={(value) => setGroup('venue', { postalCode: value })}
                />
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Country"
                  value={form.venue.country}
                  onChange={(value) => setGroup('venue', { country: value })}
                />
                <TextField help="Link to directions or a map for the main venue. A Map block that uses the event venue uses this link."
                  label="Map URL"
                  value={form.venue.mapUrl}
                  onChange={(value) => setGroup('venue', { mapUrl: value })}
                />
              </div>
            </Panel>
            <VenueReferenceEditor
              venue={form.venue}
              onChange={(patch) => setGroup('venue', patch)}
              errorFor={errorFor}
              placeUsage={placeUsage}
              storedMapImage={baseline.current.stored?.venue?.map?.image ?? ''}
            />
          </div>
        </div>
        <div role="group" aria-labelledby="event-settings-registration">
          <div className="admin-section-intro">
            <p id="event-settings-registration" className="admin-settings-group-title">Registration and deadlines</p>
            <p>Registration links, goals, and the dates your team is working toward.</p>
          </div>
          <div className="admin-settings-grid">
            <Panel help="Set when registration is open and where attendees go to register. Dates and times use the event’s local clock." className="admin-settings-card"
              title="Registration"
              description="Dates and times use the event’s local clock. The link and label below set the registration button on the site."
            >
              <div className="admin-settings-fields">
                <TextField help="Choose when registration starts, using the event’s local date and time."
                  label="Registration opens"
                  type="datetime-local"
                  value={form.registration.opensAt}
                  onChange={(value) => setGroup('registration', { opensAt: value })}
                  error={errorFor('registration.opensAt') ?? errorFor('registration')}
                />
                <TextField help="Choose when registration ends, using the event’s local date and time."
                  label="Registration closes"
                  type="datetime-local"
                  value={form.registration.closesAt}
                  onChange={(value) => setGroup('registration', { closesAt: value })}
                  error={errorFor('registration.closesAt')}
                />
                {/* The registration action (M7 issue 8). One destination, used
                    both by the control the site draws and by the registration
                    email the manual ticket provider sends, so the two can never
                    point at different places. Leaving the URL empty is a real
                    answer: no control is drawn anywhere. */}
                <div className="admin-settings-field--wide">
                  <TextField hint="Must start with https://. Leave it empty and no register control is shown." help="Must start with https://. Leave it empty and no register control is shown."
                    label="External registration URL"
                    value={form.registration.externalUrl}
                    onChange={(value) => setGroup('registration', { externalUrl: value })}
                    error={errorFor('registration.externalUrl')}
                    
                  />
                </div>
                <div className="admin-settings-field--wide">
                  <TextField help="What the register control says. Empty means it says Register."
                    label="Register button label"
                    value={form.registration.actionLabel}
                    onChange={(value) => setGroup('registration', { actionLabel: value })}
                    error={errorFor('registration.actionLabel')}
                    
                  />
                </div>
                {/* The goal (issue #180): the overview sets the approved count
                    against it. A text field with a numeric keyboard rather than
                    type="number", because a number field reads an entry it cannot
                    parse as empty, and an empty goal is sent as null, which would
                    clear the stored goal instead of refusing the entry. */}
                <TextField help="Set the number of approved attendees you hope to reach. Leave empty for no goal."
                  label="Registration goal"
                  inputMode="numeric"
                  value={form.registration.goal}
                  onChange={(value) => setGroup('registration', { goal: value })}
                  error={errorFor('registration.goal')}
                  hint="The number of approved attendees you are aiming for. Anyone can read it. The overview compares the approved count with it. Leave it empty for no goal."
                  className="font-admin-data"
                />
              </div>
            </Panel>
            {/* The lifecycle dates (ADR 0001 §2.5, audit 07 #1). Nothing else
                sets them, and without an announce date the site stays in
                draft for good. */}
            <Panel help="Check when the site becomes public and when it changes to an archived event." className="admin-settings-card"
              title="Announce and archive"
              description="These dates move the site from draft to public, and from public to archived."
            >
              <div className="admin-settings-fields">
                <p className="admin-settings-field--wide text-admin-sm text-admin-ink">
                  <span className="font-semibold">Phase now:</span> {PHASE_WORDS[phase] ?? phase}
                </p>
                {canEditLifecycle ? (
                  <>
                    <div className="admin-settings-field--wide">
                      <EventDateTimeField
                        label="Announced"
                        value={stampFieldValue('announcedAt')}
                        timeZone={form.timezone}
                        onChange={setStamp('announcedAt')}
                        onProblemChange={stampProblem('announcedAt')}
                        showError={showStampErrors || Boolean(errorFor('announcedAt'))}
                        hint="Before this date the site is in draft: no countdown, and registration answers stay open to change."
                        summaryPrefix="Announced"
                        emptySummary="Not set. The site stays in draft."
                        clearable
                      />
                      <FieldError message={errorFor('announcedAt')} />
                    </div>
                    <div className="admin-settings-field--wide">
                      <EventDateTimeField
                        label="Archived"
                        value={stampFieldValue('archivedAt')}
                        timeZone={form.timezone}
                        onChange={setStamp('archivedAt')}
                        onProblemChange={stampProblem('archivedAt')}
                        showError={showStampErrors || Boolean(errorFor('archivedAt'))}
                        hint="From this date the event reads as archived. Set the announce date first."
                        summaryPrefix="Archived"
                        emptySummary="Not set. The event is not archived."
                        clearable
                      />
                      <FieldError message={errorFor('archivedAt')} />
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
          </div>
        </div>
        <div role="group" aria-labelledby="event-settings-communications">
          <div className="admin-section-intro">
            <p id="event-settings-communications" className="admin-settings-group-title">Email and organizer</p>
            <p>The sender details and contact addresses used across the event.</p>
          </div>
          <div className="admin-settings-grid">
            <Panel help="Check the sender details used for event email. An operator manages these settings." className="admin-settings-card"
              title="Sender"
              description="The sender details used for your event emails."
            >
              <div className="admin-settings-fields">
                <div>
                  <p className="text-admin-sm font-semibold text-admin-ink">From address</p>
                  <p className="break-all text-admin-base text-admin-ink">{eventConfig?.sender?.email || 'Not set'}</p>
                  <p className="text-admin-sm text-admin-ink-secondary">To send from a different address, contact us.</p>
                </div>
                <TextField
                  label="Sender name"
                  help="The name recipients see beside the event’s email address. An operator can change it."
                  value={form.sender.name}
                  onChange={(value) => setGroup('sender', { name: value })}
                  error={errorFor('sender.name')}
                  readOnly={!canEditSender}
                />
                <TextField
                  label="Reply-to"
                  help="Replies to event emails go to this address. An operator can change it."
                  type="email"
                  value={form.sender.replyTo}
                  onChange={(value) => setGroup('sender', { replyTo: value })}
                  error={errorFor('sender.replyTo')}
                  readOnly={!canEditSender}
                />
                <p className="self-center text-admin-sm text-admin-ink-secondary">
                  Sender domain:{' '}
                  <StatusBadge tone={verified ? 'ok' : 'caution'}>
                    {verified ? 'verified' : 'not verified'}
                  </StatusBadge>
                  . Our team manages email setup.
                </p>
              </div>
            </Panel>
            <Panel help="Set who runs the event and where attendees can ask for help." className="admin-settings-card" title="Operator contacts" description="Who runs the event and where attendees can ask for help.">
              <div className="admin-settings-fields">
                <TextField help="Name the organization responsible for running the event."
                  label="Operator name"
                  value={form.legal.operatorName}
                  onChange={(value) => setGroup('legal', { operatorName: value })}
                  error={errorFor('legal.operatorName')}
                />
                <TextField help="Attendees use this address for event questions and help."
                  label="Support email"
                  type="email"
                  value={form.legal.supportEmail}
                  onChange={(value) => setGroup('legal', { supportEmail: value })}
                  error={errorFor('legal.supportEmail')}
                />
                <TextField help="Use the address attendees should contact about safety or conduct concerns."
                  label="Conduct email"
                  type="email"
                  value={form.legal.conductEmail}
                  onChange={(value) => setGroup('legal', { conductEmail: value })}
                  error={errorFor('legal.conductEmail')}
                />
              </div>
            </Panel>
          </div>
        </div>
        <div role="group" aria-labelledby="event-settings-resources">
          <div className="admin-section-intro">
            <p id="event-settings-resources" className="admin-settings-group-title">Public links and resources</p>
            <p>Search details, speaker materials, and the event’s social accounts.</p>
          </div>
          <div className="admin-settings-grid admin-settings-grid--essentials">
            <Panel help="Describe the event and its organizer for search results." className="admin-settings-card" title="Search presence" description="The event description and organizer links used by search engines.">
              <div className="admin-settings-fields">
                <div className="admin-settings-field--wide">
                  <TextField help="Summarize the event in a short sentence for search results."
                    label="Search description"
                    value={form.seo.description}
                    onChange={(value) => setGroup('seo', { description: value })}
                  />
                </div>
                <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
                  label="Organizer name"
                  value={form.seo.organizerName}
                  onChange={(value) => setGroup('seo', { organizerName: value })}
                />
                <TextField help="Link to the event organizer’s website."
                  label="Organizer URL"
                  value={form.seo.organizerUrl}
                  onChange={(value) => setGroup('seo', { organizerUrl: value })}
                />
              </div>
            </Panel>
            <Panel help="Share the slide template speakers should use for this event." className="admin-settings-card"
              title="Speaker resources"
              description="Set the external slide template link shown on the speaker dashboard. Leave both fields empty to omit it."
            >
              <div className="admin-settings-fields">
                <TextField help="Name the slide template link speakers see on their dashboard."
                  label="Slide template label"
                  value={form.speakerResources.slideTemplate.label}
                  onChange={(value) => setSlideTemplate({ label: value })}
                  error={errorFor('speakerResources.slideTemplate.label')}
                />
                <TextField help="Use an absolute http:// or https:// link."
                  label="Slide template URL"
                  type="url"
                  value={form.speakerResources.slideTemplate.url}
                  onChange={(value) => setSlideTemplate({ url: value })}
                  error={errorFor('speakerResources.slideTemplate.url')}
                  
                />
              </div>
            </Panel>
            <SocialHandlesEditor
              social={form.social}
              onChange={(patch) => setGroup('social', patch)}
              errorFor={errorFor}
            />
          </div>
        </div>
      </div>
    </form>
  );
}
