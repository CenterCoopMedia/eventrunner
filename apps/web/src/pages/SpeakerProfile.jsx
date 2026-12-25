// Speaker self-service profile wizard (ADR 0001, decision 8;
// issue #22) — /speaker/profile.
//
// Five steps (ADR 0008 §3): About you → Bio and photo → Links → Logistics
// → Review, at /speaker/profile/:stepSlug. Each Next saves that step, so a
// speaker who stops halfway keeps what they wrote. Logistics answers go to
// a staff-only record through saveOwnSpeakerLogistics; Review submits once
// through submitOwnSpeakerProfile, which sends speaker.profile_received.
// The fields live in components/speaker/SpeakerProfileFields.jsx.
// Text typed since the last Next stays in this tab (lib/stepperDraft.js), so a
// reload or a discarded tab brings it back for the same account and speaker.
//
// The linked account (`users/{uid}.speakerId`) says WHICH speaker record is
// "mine"; the canonical values come from getOwnSpeakerProfile, because the
// client has no other read path to `speakers/{id}` (firestore.rules keeps
// it admin-only even for its own owner — see profile.cjs's module doc: the
// pipeline fields this endpoint deliberately omits, email/inviteToken/
// approvedAt, are exactly why a direct rule was not the fix here).
//
// Editorial base restyle (design brief §2.1, §2.4): inputs and buttons carry
// the hairline-rule tokens SignInPanel established, and the status notes sit
// in flat-tint blocks rather than a rounded card. Every visible `<label>`
// stays a control label above its own input — the eyebrow ban's one named
// exception (§2.4).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { SELF_EDITABLE_SPEAKER_FIELDS } from 'shared/speaker';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import { StepHeading, StepList, StepPager, resolveStep, useStepHeadingFocus } from '../components/forms/Stepper.jsx';
import SpeakerProfileFields, { SPEAKER_STEPS } from '../components/speaker/SpeakerProfileFields.jsx';
import {
  deleteSpeakerPhoto,
  loadOwnSpeakerProfile,
  saveOwnSpeakerLogistics,
  submitOwnSpeakerProfile,
  updateOwnSpeakerProfile,
} from '../lib/speakerProfileApi.js';
import { speakerRefusalWords } from '../lib/speakerSpanish.js';
import { useOwnSpeaker } from '../lib/useOwnSpeaker.js';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { applyDraft, draftEntries, readStepperDraft, writeStepperDraft } from '../lib/stepperDraft.js';
import { useFocusFirstError } from '../lib/focusFirstError.js';
import { useMediaQuery, WIDE_VIEWPORT } from '../lib/viewport.js';
import BusyLabel from '../components/BusyLabel.jsx';
import { useRouteResult } from '../lib/routeResult.js';

const hrefFor = (step) => `/speaker/profile/${step.slug}`;
const STEP_SAVES = Object.freeze(['about', 'bio', 'links', 'logistics']);
const BLANK_LOGISTICS = Object.freeze({ travel: '', accessNeeds: '', avNeeds: '' });

// The text each step saves. The photo is not drafted: an upload that was
// never saved is not restored.
const STEP_DRAFT_KEYS = Object.freeze({
  about: ['firstName', 'lastName', 'pronouns', 'organization', 'jobTitle'],
  bio: ['bio'],
  links: ['socialRows'],
  logistics: ['logistics'],
});
const draftFlowFor = (speakerId) => `speaker-profile:${speakerId}`;
const isText = (value) => typeof value === 'string';
function acceptsDraft(key, value) {
  if (key === 'socialRows') return Array.isArray(value) && value.length > 0 && value.every((row) => isText(row?.label) && isText(row?.handle));
  if (key === 'logistics') return Boolean(value) && Object.keys(BLANK_LOGISTICS).every((field) => isText(value[field]));
  return isText(value);
}
/**
 * A drafted value without what a reader cannot see as typed: outer spaces
 * and blank link rows. A link row with only a platform or a handle counts.
 */
function comparable(key, value) {
  if (key === 'socialRows') {
    return value.map((row) => ({ label: row.label.trim(), handle: row.handle.trim() })).filter((row) => row.label || row.handle);
  }
  if (key === 'logistics') return Object.fromEntries(Object.entries(value).map(([field, text]) => [field, text.trim()]));
  return value.trim();
}
/** A drafted value as a save and reload would return it, compared as above. */
const asSaved = (key, value) => comparable(key, key === 'socialRows' ? handlesToRows(rowsToHandles(value)) : value);
/** The drafted values of a form and its logistics, keyed as the draft keys them. */
function draftValues(form, logistics, slugs = STEP_SAVES) {
  const values = {};
  for (const slug of slugs) {
    for (const key of STEP_DRAFT_KEYS[slug]) values[key] = key === 'logistics' ? logistics : form[key];
  }
  return values;
}
/** The same values as the server holds them: the baseline a draft is compared with. */
const savedValues = (form, logistics, slugs) => Object.fromEntries(
  Object.entries(draftValues(form, logistics, slugs)).map(([key, value]) => [key, asSaved(key, value)]),
);

const STATUS_COPY = {
  draft: null,
  invited: null,
  accepted: {
    tone: 'status',
    text: ['An organizer reviews your profile before it appears on the public programme.', 'El equipo del evento revisa tu perfil antes de que aparezca en el programa público.'],
  },
  approved: {
    tone: 'status',
    text: ['Your profile is live on the public programme. Changes here are reviewed by an organizer before they replace it.', 'Tu perfil ya aparece en el programa público. El equipo del evento revisa los cambios que hagas aquí antes de que lo reemplacen.'],
  },
  removed: {
    tone: 'status',
    text: ['This speaker record has been removed and is not on the public programme.', 'Este registro de ponente se quitó y no aparece en el programa público.'],
  },
};

// Staged edits (ADR 0001, decision 8; issue #22 review finding P1-1): once a speaker
// is `approved`, a self-service save is queued in `pendingEdits` rather
// than written onto the live fields, so speakers_public is untouched until
// an organizer applies it (functions/src/speakers/profile.cjs). This is a
// SEPARATE note from STATUS_COPY.approved above — the status note is about
// the whole record's publish state, this one is about a specific edit still
// in flight.
const PENDING_EDITS_NOTE = [
  'You have changes awaiting organizer review. The form below shows those changes; the public page still shows what was last approved until an organizer applies them.',
  'Tienes cambios en espera de revisión. El formulario de abajo los muestra. La página pública sigue como se aprobó la última vez hasta que el equipo del evento los aplique.',
];

// What a save did. One save can hold several steps and shows one note: the
// first of these that applies.
const SAVED_NOTES = Object.freeze({
  review: ['Saved for review. An organizer reviews changes before they replace your public profile.', 'Guardado para revisión. El equipo del evento revisa los cambios antes de que reemplacen tu perfil público.'],
  profile: ['Saved.', 'Guardado.'],
  organizers: ['Saved. Only the organizers see these answers.', 'Guardado. Solo el equipo del evento ve estas respuestas.'],
});

/** One `label: handle` pair per row, matching Object.entries(socialHandles). */
function handlesToRows(handles) {
  const source = handles && typeof handles === 'object' ? handles : {};
  const rows = Object.entries(source).map(([label, handle]) => ({ label, handle }));
  return rows.length > 0 ? rows : [{ label: '', handle: '' }];
}

function rowsToHandles(rows) {
  const out = {};
  for (const row of rows) {
    const label = row.label.trim();
    const handle = row.handle.trim();
    if (label && handle) out[label] = handle;
  }
  return out;
}

/** The first link row that cannot be saved as it is, with the field to fix, or null. Links are saved by platform. */
function linkProblem(rows) {
  const labels = rows.map((row) => row.label.trim());
  for (const [index, label] of labels.entries()) {
    const handle = rows[index].handle.trim();
    if (label && !handle) return { index, field: 'handle', words: ['Enter a handle or full address for this link, or remove it.', 'Escribe el usuario o la dirección completa de este enlace, o quítalo.'] };
    if (handle && !label) return { index, field: 'label', words: ['Enter the platform for this link, or remove it.', 'Escribe la plataforma de este enlace, o quítalo.'] };
    if (label && labels.indexOf(label) < index) return { index, field: 'label', words: ['Another link has the same platform. Enter a different platform name, or remove this link.', 'Otro enlace tiene la misma plataforma. Escribe otro nombre de plataforma, o quita este enlace.'] };
  }
  return null;
}

/** Logistics as the server stores them: trimmed, with empty answers as null. */
function logisticsPayload(logistics) {
  const out = {};
  for (const [key, value] of Object.entries(logistics)) out[key] = value.trim() || null;
  return out;
}

/** What a step would send, as text, to tell a changed step from an unchanged one. */
function stepPayloadKey(slug, form, logistics) {
  return JSON.stringify(slug === 'logistics' ? logisticsPayload(logistics) : fieldsFor(slug, form));
}

/** The fields one step saves through updateOwnSpeakerProfile. */
function fieldsFor(slug, form) {
  let fields = {};
  if (slug === 'about') {
    fields = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      pronouns: form.pronouns.trim(),
      organization: form.organization.trim(),
      jobTitle: form.jobTitle.trim(),
    };
  } else if (slug === 'bio') {
    fields = { bio: form.bio.trim(), headshotPath: form.headshotPath ? form.headshotPath : null };
  } else if (slug === 'links') {
    fields = { socialHandles: rowsToHandles(form.socialRows) };
  }
  // A static guard against this page drifting from the server's allowlist:
  // every key above is already on SELF_EDITABLE_SPEAKER_FIELDS.
  for (const key of Object.keys(fields)) {
    if (!SELF_EDITABLE_SPEAKER_FIELDS.includes(key)) delete fields[key];
  }
  return fields;
}

export default function SpeakerProfile() {
  const { text, language } = usePublicLanguage();
  const { user } = useAuth();
  const { status: accountStatus } = useProfile();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { stepSlug } = useParams();
  const wide = useMediaQuery(WIDE_VIEWPORT);
  const headingRef = useStepHeadingFocus(stepSlug);
  const { speakerId, pending: linkPending } = useOwnSpeaker();

  const [load, setLoad] = useState({ status: 'loading', speaker: null, error: null });
  const [form, setForm] = useState(null);
  const [logistics, setLogisticsState] = useState(BLANK_LOGISTICS);
  const [saved, setSaved] = useState([]);
  const [savedNote, setSavedNote] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const [nameError, setNameError] = useState(null);
  const [linkError, setLinkError] = useState(null);
  const [saving, setSaving] = useState(false);
  // The drafted values as the server last had them (lib/stepperDraft.js),
  // with the account and speaker they were loaded for.
  const [draftBaseline, setDraftBaseline] = useState(null);
  const draftFlow = draftFlowFor(speakerId);
  const draftOwner = user ? `${user.uid}:${draftFlow}` : null;
  const nameRef = useRef(null);
  const formRef = useRef(null);
  useFocusFirstError(formRef, linkError);
  // What each step last saved (or loaded with). Next on an unchanged step
  // moves on without a save, so an approved speaker walking through the
  // steps queues no empty edit for staff to review.
  const savedPayloadsRef = useRef({});

  // Guards against a stale response landing after the identity it was
  // fetched for has changed (issue #22 review finding P2-9) — a signed-in
  // speaker signing out and a different one signing in inside the same
  // mounted page, or the linked speakerId changing under it. Each call to
  // loadProfile (mount, retry) claims the next id; a response only applies
  // if it is still the most recent claim when it resolves.
  const requestIdRef = useRef(0);

  // Photo cleanup bookkeeping (issue #22 review findings P1-2 / P2-3).
  // Every upload lands at a FRESH path (SpeakerPhotoField / speakerPhotoApi
  // .uploadSpeakerPhoto), so choosing a file never touches the live public
  // object — but that means a superseded upload needs an explicit deferred
  // delete once a save no longer points at it, the same rule
  // ProfilePhotoField follows for attendee photos. Two refs:
  //   • livePhotoPathRef  — speakers.headshotPath as currently PUBLISHED
  //     (or about-to-publish, pre-approval). NEVER deleted from here — an
  //     approved speaker's queued edit does not touch this object until an
  //     organizer applies it (functions/src/speakers/profile.cjs deletes
  //     the superseded live object itself, once it actually stops being
  //     live).
  //   • photoBaselineRef  — the EFFECTIVE path the form last saved (a
  //     queued pendingEdits.headshotPath if one exists, else the live
  //     value). Safe to delete once superseded, UNLESS it equals the live
  //     path AND the save result says the edit is staged. That flag comes
  //     from the server, not from the status read at load.
  const livePhotoPathRef = useRef(null);
  const photoBaselineRef = useRef(null);

  const loadProfile = useCallback(() => {
    if (!user || !speakerId) return;
    const requestId = ++requestIdRef.current;
    setLoad({ status: 'loading', speaker: null, error: null });
    loadOwnSpeakerProfile({ user, speakerId })
      .then(({ speaker, logistics: stored }) => {
        if (requestIdRef.current !== requestId) return; // superseded by a newer request
        const effective = { ...speaker, ...(speaker.pendingEdits ?? {}) };
        setLoad({ status: 'ready', speaker, error: null });
        const loadedForm = {
          firstName: effective.firstName ?? '',
          lastName: effective.lastName ?? '',
          pronouns: effective.pronouns ?? '',
          bio: effective.bio ?? '',
          organization: effective.organization ?? '',
          jobTitle: effective.jobTitle ?? '',
          headshotPath: effective.headshotPath ?? '',
          socialRows: handlesToRows(effective.socialHandles),
        };
        const loadedLogistics = {
          travel: stored?.travel ?? '',
          accessNeeds: stored?.accessNeeds ?? '',
          avNeeds: stored?.avNeeds ?? '',
        };
        const baseline = savedValues(loadedForm, loadedLogistics);
        const restored = applyDraft(baseline, readStepperDraft(draftFlowFor(speakerId), user.uid), acceptsDraft);
        const { logistics: restoredLogistics = loadedLogistics, ...restoredForm } = Object.fromEntries(
          Object.entries(restored).filter(([key, value]) => value !== baseline[key]),
        );
        setForm({ ...loadedForm, ...restoredForm });
        setLogisticsState(restoredLogistics);
        setDraftBaseline({ owner: `${user.uid}:${draftFlowFor(speakerId)}`, values: baseline });
        savedPayloadsRef.current = Object.fromEntries(
          STEP_SAVES.map((slug) => [slug, stepPayloadKey(slug, loadedForm, loadedLogistics)]),
        );
        setSubmitted(speaker.profileSubmittedAt ?? null);
        livePhotoPathRef.current = speaker.headshotPath ?? null;
        photoBaselineRef.current = effective.headshotPath ?? null;
      })
      .catch((err) => {
        if (requestIdRef.current !== requestId) return; // superseded by a newer request
        setLoad({ status: 'error', speaker: null, error: speakerRefusalWords(err, 'Your profile could not be loaded.', 'No se pudo cargar tu perfil. Inténtalo de nuevo en un momento.') });
      });
  }, [user, speakerId]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    // The form on screen belongs to the identity it was loaded for; while
    // another account or speaker loads, it must not write that one's draft.
    if (!user || !speakerId || !form || draftBaseline?.owner !== draftOwner) return;
    writeStepperDraft(draftFlow, user.uid, draftEntries(draftValues(form, logistics), draftBaseline.values, comparable));
  }, [user, speakerId, draftFlow, draftOwner, form, logistics, draftBaseline]);

  useRouteResult(Boolean(user) && accountStatus !== 'pending-account' && Boolean(speakerId) && load.status === 'ready' && form != null);

  if (!user) {
    // SignInPanel mounts INLINE rather than navigating to /signin (issue
    // #22 review finding P2-11): AuthContext's `user` flips truthy the
    // moment sign-in completes, which re-renders this same component past
    // this branch — no redirect, no return-path state to lose.
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Sign in to continue', 'Inicia sesión para continuar')}</h1>
        <p className="mt-xs text-body text-text-secondary text-pretty">
          {text('Your speaker profile is part of your account, so it lives behind sign-in. Sign in below to pick up right where you left off.', 'Tu perfil de ponente es parte de tu cuenta. Inicia sesión aquí abajo para continuar donde lo dejaste.')}
        </p>
        <div className="mt-lg">
          <SignInPanel />
        </div>
      </article>
    );
  }

  if (accountStatus === 'pending-account' || (!speakerId && linkPending)) {
    return (
      <PageWait label={text('Setting up your account…', 'Preparando tu cuenta…')} />
    );
  }

  if (!speakerId) {
    return (
      <EmptyState
        page
        title={text('This account is not linked to a speaker', 'Esta cuenta no está vinculada a un ponente')}
        description={text(
          'Sign in with the email address the organizers have for you. If they sent you an invitation, accept it first. Ask the organizers if you are not sure which address they use.',
          'Inicia sesión con el correo que tiene de ti el equipo del evento. Si te envió una invitación, acéptala primero. Pregúntale si no sabes qué correo usa.',
        )}
        action={
          <Link to="/profile" className={primaryActionClass}>
            {text('Go to your account', 'Ir a tu cuenta')}
          </Link>
        }
      />
    );
  }

  if (load.status === 'error') {
    return (
      <EmptyState
        page
        title={text('Your speaker profile could not be loaded', 'No se pudo cargar tu perfil de ponente')}
        description={text(...load.error)}
        action={
          <button type="button" onClick={loadProfile} className={primaryActionClass}>
            {text('Try again', 'Inténtalo de nuevo')}
          </button>
        }
      />
    );
  }

  if (load.status === 'loading' || form == null) {
    return (
      <PageWait label={text('Loading your speaker profile…', 'Cargando tu perfil de ponente…')} />
    );
  }

  const { index: current, unknown } = resolveStep(SPEAKER_STEPS, stepSlug, 0);
  if (unknown) return <Navigate to="/speaker/profile" replace />;
  const step = SPEAKER_STEPS[current];
  const review = step.slug === 'review';
  // Steps with an edit the server does not have: Back and the step list leave a step without saving it.
  const unsaved = STEP_SAVES.filter((slug) => savedPayloadsRef.current[slug] !== stepPayloadKey(slug, form, logistics)
    || (slug === 'links' && linkProblem(form.socialRows)));
  const behind = review && Boolean(submitted) && unsaved.length > 0;
  const steps = SPEAKER_STEPS.map((item) => ({
    ...item,
    title: text(item.title, item.titleEs),
    state: item.slug !== 'review' && (saved.includes(item.slug) || submitted) && !unsaved.includes(item.slug) ? 'done' : 'todo',
  }));

  const statusNote = STATUS_COPY[load.speaker.status] ?? null;
  const hasPendingEdits = Boolean(load.speaker.pendingEdits);

  const setField = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const setLogistics = (key, value) => setLogisticsState((previous) => ({ ...previous, [key]: value }));
  const setSocialRow = (index, key, value) => {
    setLinkError(null);
    setForm((previous) => ({
      ...previous,
      socialRows: previous.socialRows.map((row, i) => (i === index ? { ...row, [key]: value } : row)),
    }));
  };
  const addSocialRow = () =>
    setForm((previous) => ({ ...previous, socialRows: [...previous.socialRows, { label: '', handle: '' }] }));
  const removeSocialRow = (index) => {
    setLinkError(null);
    setForm((previous) => ({
      ...previous,
      socialRows: previous.socialRows.length > 1
        ? previous.socialRows.filter((_, i) => i !== index)
        : [{ label: '', handle: '' }],
    }));
  };

  function nameMissing() {
    const missing = form.firstName.trim().length === 0 || form.lastName.trim().length === 0;
    setNameError(missing ? ['Enter the name you want printed on the programme.', 'Escribe el nombre que quieres que aparezca en el programa.'] : null);
    if (missing) nameRef.current?.focus();
    return missing;
  }

  /** True when a step cannot be saved as it is. It then shows the error on the field. */
  function needsFix(slug) {
    if (slug === 'about') return nameMissing();
    if (slug !== 'links') return false;
    const problem = linkProblem(form.socialRows);
    setLinkError(problem);
    return Boolean(problem);
  }

  /**
   * Save one step's answers when they changed. An unchanged step is not
   * sent. @returns {Promise<string|null>} its key in SAVED_NOTES, or null when nothing was sent
   */
  async function saveSlug(slug) {
    const key = stepPayloadKey(slug, form, logistics);
    const markSaved = () => setDraftBaseline((previous) => ({
      ...previous, values: { ...previous.values, ...savedValues(form, logistics, [slug]) },
    }));
    if (savedPayloadsRef.current[slug] === key) { markSaved(); return null; }
    if (slug === 'logistics') {
      await saveOwnSpeakerLogistics({ user, speakerId, logistics });
      savedPayloadsRef.current.logistics = key;
      markSaved();
      return 'organizers';
    }
    const fields = fieldsFor(slug, form);
    const result = await updateOwnSpeakerProfile({ user, speakerId, fields });
    savedPayloadsRef.current[slug] = key;
    markSaved();
    const staged = result?.staged === true;
    if (slug === 'bio') {
      // Deferred photo cleanup (issue #22 review findings P1-2 / P2-3): the
      // upload already landed at a fresh path, so the only object left to
      // remove is the one this save just SUPERSEDED — and only when it is
      // safe to. The server says whether this save is queued; the status
      // from load can be stale, and a stale "not approved" would delete the
      // live photo.
      const previousPath = photoBaselineRef.current;
      const newPath = fields.headshotPath;
      const safeToDelete = previousPath !== newPath && previousPath && (!staged || previousPath !== livePhotoPathRef.current);
      if (safeToDelete) {
        try {
          await deleteSpeakerPhoto({ user, speakerId, path: previousPath });
        } catch {
          // Best-effort: an orphaned object costs a little storage, not a broken profile.
        }
      }
      photoBaselineRef.current = newPath;
      if (!staged) livePhotoPathRef.current = newPath;
    }
    return staged ? 'review' : 'profile';
  }

  /**
   * Save the changed steps among `slugs`, with one note once all are saved.
   * @returns {Promise<string|null>} the step that needs a fix first, which stops the save
   */
  async function saveSteps(slugs) {
    setSavedNote(null);
    const saves = [];
    for (const slug of slugs) {
      if (needsFix(slug)) return slug;
      saves.push(await saveSlug(slug));
    }
    const note = Object.keys(SAVED_NOTES).find((key) => saves.includes(key));
    if (note) setSavedNote(SAVED_NOTES[note]);
    return null;
  }

  async function goNext() {
    // Checked before the form is disabled for the save: a disabled field loses the focus.
    if (saving || needsFix(step.slug)) return;
    setSaving(true);
    try {
      await saveSteps([step.slug]);
      setSaved((previous) => (previous.includes(step.slug) ? previous : [...previous, step.slug]));
      navigate(hrefFor(SPEAKER_STEPS[current + 1]));
    } catch (err) {
      showToast(text(...speakerRefusalWords(err, 'This step could not be saved. Your answers are still here.', 'No se pudo guardar este paso. Tus respuestas siguen aquí.')), { tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  /** Save every changed step. @returns {Promise<boolean>} false when it opened a step that needs a fix first */
  async function saveChangedSteps() {
    const stopped = await saveSteps(STEP_SAVES);
    if (stopped) navigate(hrefFor(SPEAKER_STEPS.find((item) => item.slug === stopped)));
    return !stopped;
  }

  async function saveChanges() {
    if (saving) return;
    setSaving(true);
    try {
      await saveChangedSteps();
    } catch (err) {
      showToast(text(...speakerRefusalWords(err, 'Your changes could not be saved. Your answers are still here.', 'No se pudieron guardar los cambios. Tus respuestas siguen aquí.')), { tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function submit() {
    if (saving) return;
    setSaving(true);
    try {
      // A step left by Back or the step list keeps its edits only on this
      // page, and Review shows them. Save every changed step first, so what
      // is submitted is what Review showed.
      if (!(await saveChangedSteps())) return;
      const result = await submitOwnSpeakerProfile({ user, speakerId, lang: language });
      // Submitting finishes the profile: no unsaved copy outlives it.
      writeStepperDraft(draftFlow, user.uid, {});
      setSubmitted(new Date().toISOString());
      setSavedNote(result?.emailed
        ? ['Profile submitted. We emailed you a note that we have it.', 'Perfil enviado. Te mandamos un correo para confirmar que lo tenemos.']
        : ['Profile submitted.', 'Perfil enviado.']);
    } catch (err) {
      showToast(text(...speakerRefusalWords(err, 'Your profile could not be submitted. Your answers are saved.', 'No se pudo enviar tu perfil. Inténtalo de nuevo.')), { tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  let submitControl;
  if (!submitted) {
    submitControl = (
      <button type="button" className={primaryActionClass} onClick={submit} disabled={saving} aria-busy={saving || undefined}>
        <BusyLabel busy={saving} pending={text('Submitting your profile…', 'Enviando tu perfil…')}>{text('Submit profile', 'Enviar el perfil')}</BusyLabel>
      </button>
    );
  } else if (unsaved.length) {
    submitControl = (
      <button type="button" className={primaryActionClass} onClick={saveChanges} disabled={saving} aria-busy={saving || undefined}>
        <BusyLabel busy={saving} pending={text('Saving your changes…', 'Guardando los cambios…')}>{text('Save changes', 'Guardar los cambios')}</BusyLabel>
      </button>
    );
  } else {
    submitControl = (
      <p role="status" className="font-data text-caption text-text-secondary">
        {text('Submitted. Changes you save are kept; you do not need to submit again.', 'Enviado. Los cambios que guardes se conservan. No necesitas enviarlo de nuevo.')}
      </p>
    );
  }

  return (
    <article className="w-full space-y-lg">
      <header className="space-y-xs">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Your speaker profile', 'Tu perfil de ponente')}</h1>
        <p className="text-body text-text-secondary">
          {text('This is what appears on the public programme once an organizer approves it. Each step saves when you select Next.', 'Esto es lo que aparece en el programa público cuando el equipo del evento lo aprueba. Cada paso se guarda cuando eliges Siguiente.')}
        </p>
        {statusNote ? (
          <p role="status" className="border-hairline border-rule-hairline bg-surface-alt px-sm py-xs font-data text-caption text-text-primary">
            {text(...statusNote.text)}
          </p>
        ) : null}
        {hasPendingEdits ? (
          <p role="status" className="border-hairline border-warning/40 bg-warning/10 px-sm py-xs font-data text-caption text-warning">
            {text(...PENDING_EDITS_NOTE)}
          </p>
        ) : null}
      </header>
      <div className="grid items-start gap-lg lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
        <StepList steps={steps} current={current} hrefFor={hrefFor} wide={wide} text={text} label={text('Speaker profile steps', 'Pasos del perfil de ponente')} />
        <section className="min-w-0 space-y-md border-hairline border-rule-hairline bg-surface-alt p-md sm:p-lg" aria-labelledby="speaker-step-heading">
          <StepHeading index={current} total={SPEAKER_STEPS.length} title={steps[current].title} text={text} headingRef={headingRef} headingId="speaker-step-heading" />
          {savedNote && !behind ? <p role="status" className="font-data text-caption text-text-secondary">{text(...savedNote)}</p> : null}
          {behind ? (
            <p role="status" className="border-hairline border-warning/40 bg-warning/10 px-sm py-xs font-data text-caption text-warning">
              {text('The organizers do not have your latest changes yet. Select “Save changes” to send them.', 'El equipo del evento todavía no tiene tus últimos cambios. Elige “Guardar los cambios” para enviarlos.')}
            </p>
          ) : null}
          <form ref={formRef} noValidate className="space-y-lg" onSubmit={(e) => { e.preventDefault(); if (!review) goNext(); else if (submitted) saveChanges(); else submit(); }}>
            <fieldset disabled={saving} className="min-w-0 space-y-lg">
              <SpeakerProfileFields
                slug={step.slug}
                form={form}
                setField={setField}
                nameError={nameError}
                nameRef={nameRef}
                linkError={linkError}
                user={user}
                speakerId={speakerId}
                setSocialRow={setSocialRow}
                addSocialRow={addSocialRow}
                removeSocialRow={removeSocialRow}
                logistics={logistics}
                setLogistics={setLogistics}
                socialHandles={rowsToHandles(form.socialRows)}
              />
            </fieldset>
          </form>
          <StepPager
            text={text}
            previous={steps[current - 1]}
            next={review ? null : steps[current + 1]}
            hrefFor={hrefFor}
            backClass={secondaryActionClass}
            nextClass={primaryActionClass}
            onNext={goNext}
            last={review ? submitControl : null}
          />
        </section>
      </div>
    </article>
  );
}
