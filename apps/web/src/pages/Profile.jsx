// Profile setup and edit (issue #17).
//
// One form serves both jobs: the first sign-in lands here to complete a
// profile, and every later visit edits the same fields. Nothing about the
// account itself is editable here — registrationStatus and speakerId are
// server-owned and the rules deny them, so they are not on the form at all
// (ProfileSidebar shows the account owner their status read-only).
//
// Interface guidelines applied: real labels, no placeholder-as-label, the
// submit button stays enabled until the request starts, validation on submit
// with aria-invalid plus focus moved to the first error, and the save result
// announced through the toast region.
//
// Editorial base restyle (design brief §2.1, §2.4): inputs and buttons carry
// the hairline-rule tokens SignInPanel established rather than a raw border
// color, and the "Badges" subsection opens with the SectionHead device
// instead of a bare heading. Every visible `<label>` here stays a control
// label above its own input — the eyebrow ban's one named exception (§2.4).
//
// The visibility choices and the badge picks are the shared drawn controls
// (components/forms/Choice.jsx). They were native inputs, which the
// operating system paints: a client's palette and dark mode both stopped at
// their edge, so this page held the two controls on the site that no preset
// could reach (expansion record §3.3).
import { useEffect, useRef, useState } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { PROFILE_VISIBILITIES, PROFILE_TEXT_LIMITS, validateProfileBounds } from 'shared/profile';
import {
  MAX_CUSTOM_BADGE_LENGTH,
  MAX_CUSTOM_BADGES,
  MAX_TOTAL_BADGES,
  checkCustomBadgeLabel,
  foldCustomBadgeLabel,
} from 'shared/badges';
import { reviewCustomBadgeChange } from 'shared/customBadgeSave';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { completesRegistration, saveRegistrationProfile } from '../lib/profileRegistration.js';
import { confirmOwnProfileSave } from '../lib/profileSource.js';
import { BADGES_OFF, badgeProblemWords, badgeSaveWords } from '../lib/profileSpanish.js';
import { isUnconfirmedError, isUnconfirmedFirestoreError, noConnection } from '../lib/authedWrite.js';
import { REQUEST_LIMIT_MS } from '../lib/timeLimit.js';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import ProfilePhotoField from '../components/media/ProfilePhotoField.jsx';

import SectionHead from '../components/editorial/SectionHead.jsx';
import { inputClass, primaryActionClass } from '../components/controlClasses.js';
import { Checkbox, Radio } from '../components/forms/Choice.jsx';
import BusyLabel from '../components/BusyLabel.jsx';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';

// Words kept outside the component are [English, Spanish].
const UNCONFIRMED_PROFILE_TOAST = [
  'Your profile could not be confirmed. Reload the page to check it before you save again. Your changes are still on this form.',
  'No pudimos confirmar tu perfil. Recarga la página para comprobarlo antes de guardar de nuevo. Tus cambios siguen en este formulario.',
];

const VISIBILITY_COPY = {
  public: {
    label: ['Anyone', 'Cualquier persona'],
    description: [
      'Your profile appears in the directory and is readable by anyone, signed in or not.',
      'Tu perfil aparece en el directorio y cualquier persona puede leerlo, con o sin sesión iniciada.',
    ],
    whileOff: [
      'Public profiles are turned off for this event, so only approved attendees and speakers can see your profile.',
      'Los perfiles públicos están desactivados para este evento, así que solo asistentes y ponentes con aprobación pueden ver tu perfil.',
    ],
  },
  attendees_only: {
    label: ['Attendees only', 'Solo asistentes'],
    description: [
      'Only approved attendees and speakers can see your profile.',
      'Solo asistentes y ponentes con aprobación pueden ver tu perfil.',
    ],
  },
  private: {
    label: ['Nobody', 'Nadie'],
    description: ['You are left out of the directory entirely.', 'No apareces en el directorio.'],
  },
};

// An organization site has no attendee directory, but other approved accounts
// can still read a profile there, so it asks the same question in its own words.
const ORGANIZATION_VISIBILITY_COPY = {
  public: {
    label: ['Anyone', 'Cualquier persona'],
    description: ['Anyone can read your profile, signed in or not.', 'Cualquier persona puede leer tu perfil, con o sin sesión iniciada.'],
    whileOff: [
      'Public profiles are turned off on this site, so only people whose account is approved can read your profile.',
      'Los perfiles públicos están desactivados en este sitio, así que solo las personas con una cuenta aprobada pueden leer tu perfil.',
    ],
  },
  attendees_only: {
    label: ['People with an approved account', 'Personas con una cuenta aprobada'],
    description: [
      'Only people whose account on this site is approved can read your profile.',
      'Solo las personas con una cuenta aprobada en este sitio pueden leer tu perfil.',
    ],
  },
  private: {
    label: ['Nobody', 'Nadie'],
    description: ['Only you and the people who run this site can read your profile.', 'Solo tú y el equipo de este sitio pueden leer tu perfil.'],
  },
};

/**
 * config/badges as the form needs it: one group per category, carrying the
 * category's maxPicks. The cap is enforced here as well as in the
 * projection, because a projection-only cap is invisible — the person sees
 * everything they ticked while everyone else sees the first N (§4.5).
 */
function readBadgeCategories(badgesConfig) {
  const categories = Array.isArray(badgesConfig?.categories) ? badgesConfig.categories : [];
  return categories
    .filter((category) => category && typeof category.id === 'string')
    .map((category) => ({
      id: category.id,
      label:
        typeof category.label === 'string' && category.label ? category.label : category.id,
      maxPicks:
        Number.isInteger(category.maxPicks) && category.maxPicks > 0 ? category.maxPicks : null,
      badges: (Array.isArray(category.badges) ? category.badges : [])
        .filter((badge) => badge && typeof badge.id === 'string')
        .map((badge) => ({
          id: badge.id,
          label: typeof badge.label === 'string' && badge.label ? badge.label : badge.id,
        })),
    }))
    .filter((category) => category.badges.length > 0);
}

// How close a config's total is allowed to get to MAX_TOTAL_BADGES before
// the picker says anything: the operator-side validator (validateBadgesConfig,
// packages/shared/src/config/schema.cjs) already refuses a config that
// crosses the limit, so this is advance notice for whoever is filling out
// categories close to it, not a correctness check the picker performs.
const APPROACHING_LIMIT_MARGIN = 5;

/**
 * The most badges an attendee could ever have selected at once across these
 * categories — sum of each category's maxPicks, bounded by how many badges
 * it actually offers. Mirrors the bound validateBadgesConfig enforces
 * against MAX_TOTAL_BADGES, so the picker can warn using the same number.
 */
function totalSelectable(categories) {
  return categories.reduce(
    (sum, category) =>
      sum + Math.min(category.maxPicks ?? category.badges.length, category.badges.length),
    0,
  );
}

export default function Profile() {
  const { user } = useAuth();
  const { eventConfig, features, badges: badgesConfig } = useEventConfig();
  const { language, text } = usePublicLanguage();
  const { profile, status, needsProfileSetup, saveProfile } = useProfile();
  const { showToast, dismiss } = useToast();

  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  // True while a crop or an upload is open. The form still holds the saved
  // path until the upload reports the new one, so a save in that window
  // would publish the old photo and orphan the replacement.
  const [photoPending, setPhotoPending] = useState(false);
  const photoRef = useRef(null);
  const [nameError, setNameError] = useState(false);
  const [customBadgeError, setCustomBadgeError] = useState(null);
  const nameRef = useRef(null);
  const customBadgeRefs = useRef([]);
  const savedCustomBadgesRef = useRef([]);
  const remoteCustomBadgesRef = useRef([]);

  // Seed the form from the account document the first time it arrives. Later
  // snapshots (e.g. the profileComplete trigger writing back) must not
  // clobber what the person is currently typing, so this seeds once.
  useEffect(() => {
    if (form != null || profile == null) return;
    savedCustomBadgesRef.current = Array.isArray(profile.customBadges) ? profile.customBadges : [];
    remoteCustomBadgesRef.current = savedCustomBadgesRef.current;
    setForm({
      displayName: profile.displayName ?? '',
      pronouns: profile.pronouns ?? '',
      jobTitle: profile.jobTitle ?? '',
      organization: profile.organization ?? '',
      bio: profile.bio ?? '',
      profileVisibility: profile.profileVisibility ?? 'attendees_only',
      badges: Array.isArray(profile.badges) ? profile.badges : [],
      customBadges: Array.from({ length: MAX_CUSTOM_BADGES }, (_, index) =>
        typeof profile.customBadges?.[index] === 'string' ? profile.customBadges[index] : '',
      ),
      photoPath: typeof profile.photoPath === 'string' ? profile.photoPath : '',
    });
  }, [profile, form]);

  // Preserve local text, but never restore a badge removed by moderation
  // through a later save of an unrelated field. Labels match by their folded
  // form, the key staff removal uses (ADR 0011).
  useEffect(() => {
    if (!profile) return;
    const key = (badge) => foldCustomBadgeLabel(badge) ?? '';
    const latest = Array.isArray(profile.customBadges) ? profile.customBadges : [];
    const remaining = new Set(latest.map(key));
    const removed = new Set(remoteCustomBadgesRef.current.map(key).filter((badge) => !remaining.has(badge)));
    remoteCustomBadgesRef.current = latest;
    if (!removed.size) return;
    savedCustomBadgesRef.current = savedCustomBadgesRef.current.filter((badge) => !removed.has(key(badge)));
    setForm((current) => current ? {
      ...current,
      customBadges: current.customBadges.map((badge) => removed.has(key(badge)) ? '' : badge),
    } : current);
  }, [profile]);

  // Account setup holds the page (its LoadingState); the result is the form.
  useRouteResult(Boolean(user) && status !== 'pending-account' && form != null);
  useRouteSignIn(!user, text('Sign in to set up your profile.', 'Inicia sesión para completar tu perfil.'));

  if (!user) {
    return (
      <EmptyState
        page
        title={text('Sign in to set up your profile', 'Inicia sesión para completar tu perfil')}
        description={text('Your profile is part of your account, so it lives behind sign-in.', 'Tu perfil es parte de tu cuenta, así que necesitas iniciar sesión para verlo.')}
        action={
          <Link to="/signin" className={primaryActionClass}>
            {text('Go to sign in', 'Ir a iniciar sesión')}
          </Link>
        }
      />
    );
  }

  if (status === 'pending-account' || form == null) {
    return (
      <PageWait label={text('Setting up your account…', 'Preparando tu cuenta…')} />
    );
  }

  // `public` is only offered when the event runs public attendee profiles;
  // an event with the flag off can still hold profiles stored as `public`
  // from a previous setting or a registration answer, so the current value is
  // never hidden from the person who chose it.
  const visibilityOptions = PROFILE_VISIBILITIES.filter(
    (value) =>
      value !== 'public' || features.publicAttendeeProfiles || form.profileVisibility === 'public',
  );
  const visibilityCopy = features.events === true ? ORGANIZATION_VISIBILITY_COPY : VISIBILITY_COPY;
  const visibilityDescription = (value) => (value === 'public' && !features.publicAttendeeProfiles
    ? visibilityCopy.public.whileOff : visibilityCopy[value].description);
  const badgeCategories = features.badges ? readBadgeCategories(badgesConfig) : [];
  const nearBadgeLimit =
    MAX_TOTAL_BADGES - totalSelectable(badgeCategories) <= APPROACHING_LIMIT_MARGIN;

  const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const toggleBadge = (badgeId) =>
    setForm((current) => ({
      ...current,
      badges: current.badges.includes(badgeId)
        ? current.badges.filter((id) => id !== badgeId)
        : [...current.badges, badgeId],
    }));

  const setCustomBadge = (index, value) => {
    setForm((current) => ({
      ...current,
      customBadges: current.customBadges.map((badge, badgeIndex) =>
        badgeIndex === index ? value : badge,
      ),
    }));
    setCustomBadgeError(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (photoPending || saving) return;
    if (form.displayName.trim().length === 0) {
      setNameError(true);
      nameRef.current?.focus();
      return;
    }
    setNameError(false);
    const customBadgesOn = features.customBadges === true;
    // The form slot of each entered badge, so a refusal for the n-th entered
    // badge marks the right field.
    const enteredSlots = form.customBadges
      .map((badge, index) => (typeof badge === 'string' && badge.trim() ? index : -1))
      .filter((index) => index >= 0);
    const enteredBadges = enteredSlots.map((index) => form.customBadges[index]);
    const savedBadges = savedCustomBadgesRef.current.filter(
      (badge) => typeof badge === 'string' && badge.trim().length > 0,
    );
    const customBadgesChanged = JSON.stringify(enteredBadges) !== JSON.stringify(savedBadges);
    // The browser's check is advice; the server decides (ADR 0011). A
    // removal is never refused. With the feature off, the form offers only
    // removal.
    const review = customBadgesChanged
      ? reviewCustomBadgeChange({
        stored: savedBadges,
        requested: enteredBadges,
        blockList: badgesConfig?.customBadgeBlockList,
      })
      : null;
    const showBadgeError = (index, message) => {
      setCustomBadgeError({ index, message });
      if (index != null) customBadgeRefs.current[index]?.focus();
    };
    if (review && !review.ok) {
      const slot = enteredSlots[review.index] ?? null;
      showBadgeError(slot, badgeProblemWords(review.reason, slot ?? review.index));
      return;
    }
    if (review && !review.removalOnly && !customBadgesOn) {
      showBadgeError(null, BADGES_OFF);
      return;
    }
    const badgeOptions = { user, previousCustomBadges: savedBadges };
    // The profile text is built and checked before the first write, so text the
    // bounds refuse (a legacy oversized bio) writes nothing, badges included.
    const profileText = {
      displayName: form.displayName.trim(),
      pronouns: form.pronouns.trim(),
      jobTitle: form.jobTitle.trim(),
      organization: form.organization.trim(),
      bio: form.bio.trim(),
    };
    try {
      validateProfileBounds(profileText);
    } catch {
      showToast(text('Your profile could not be saved. Try again.', 'No se pudo guardar tu perfil. Inténtalo de nuevo.'), { tone: 'error' });
      return;
    }
    if (navigator.onLine === false) {
      showToast(text(...noConnection({ code: 'offline' })), { tone: 'error' });
      return;
    }
    if (review && !review.removalOnly) {
      // Added or changed labels go to the server before anything else is
      // written or uploaded. A refusal writes nothing and leaves every
      // unsaved edit on the form.
      // The selected visibility commits with the badges when it narrows or
      // keeps the stored one, so new text is never published under a
      // visibility the attendee is leaving, even if a later step fails. A
      // wider choice waits for the profile write below, after the badges.
      const VISIBILITY_RANK = { private: 0, attendees_only: 1, public: 2 };
      const storedVisibility = profile?.profileVisibility ?? 'attendees_only';
      const narrows = (VISIBILITY_RANK[form.profileVisibility] ?? 2) <= (VISIBILITY_RANK[storedVisibility] ?? 0);
      setSaving(true);
      let badgeError = null;
      try {
        await saveProfile({
          customBadges: review.customBadges,
          ...(narrows ? { profileVisibility: form.profileVisibility } : {}),
        }, badgeOptions);
      } catch (error) {
        badgeError = error;
      }
      if (badgeError) {
        // A lost answer may have stored the badges (#1525): read them back
        // rather than call them not saved.
        const confirmed = isUnconfirmedError(badgeError)
          ? await confirmOwnProfileSave(user.uid, {
            customBadges: review.customBadges,
            ...(narrows ? { profileVisibility: form.profileVisibility } : {}),
          })
          : 'not-stored';
        if (confirmed === 'unknown') {
          showBadgeError(null, badgeSaveWords(badgeError));
          showToast(text(...UNCONFIRMED_PROFILE_TOAST), { tone: 'error' });
          setSaving(false);
          return;
        }
        if (confirmed === 'not-stored') {
          const reason = typeof badgeError.code === 'string' && badgeError.code.startsWith('custom-badge-')
            ? badgeError.code.slice('custom-badge-'.length)
            : null;
          const slot = reason && Number.isInteger(badgeError.index) ? enteredSlots[badgeError.index] ?? null : null;
          showBadgeError(slot, slot != null ? badgeProblemWords(reason, slot) : badgeSaveWords(badgeError));
          showToast(text('Your profile was not saved. Your changes are still on this form.', 'Tu perfil no se guardó. Tus cambios siguen en este formulario.'), { tone: 'error' });
          setSaving(false);
          return;
        }
      }
      savedCustomBadgesRef.current = review.customBadges;
    }
    const removal = review?.removalOnly ? review.customBadges : null;
    setCustomBadgeError(null);
    setSaving(true);
    let uploadedPath = null;
    let fields = null;
    let answerTimer;
    let answerNotice;
    try {
      let photoPath = form.photoPath ? form.photoPath : null;
      if (photoRef.current?.hasPending()) {
        try {
          uploadedPath = await photoRef.current.commit();
        } catch {
          showToast(text('Your photo could not be uploaded. Try again.', 'No se pudo subir tu foto. Inténtalo de nuevo.'), { tone: 'error' });
          return;
        }
        photoPath = uploadedPath;
      }
      fields = {
        ...profileText,
        profileVisibility: form.profileVisibility,
        badges: form.badges,
        ...(removal ? { customBadges: removal } : {}),
        // Empty string means "no photo". The rules accept a string or null
        // for photoPath (firestore.rules validSelfProfileTypes), and the
        // projection coerces either to nothing rendered.
        photoPath,
      };
      // Firestore keeps a write that has no answer and sends it when the signal
      // is back. Save stays off until then: a second write could land first and
      // be overwritten by this one. The notice stays as long as the wait does.
      answerTimer = setTimeout(() => {
        answerNotice = showToast(text('There is no answer yet. Keep this page open: your profile is saved when the signal is back.', 'Todavía no hay respuesta. Deja esta página abierta: tu perfil se guardará cuando vuelva la señal.'), { tone: 'error', duration: 0 });
      }, REQUEST_LIMIT_MS);
      if (needsProfileSetup && !profile?.registrationLanguage && await completesRegistration(eventConfig?.id)) {
        await saveRegistrationProfile(user.uid, fields, language);
      } else {
        await saveProfile(fields, badgeOptions);
      }
      photoRef.current?.release();
      if (removal) savedCustomBadgesRef.current = removal;
      // The old photo object stays until syncUserPublic has published the
      // new path. Deleting it here would race that write and break the
      // directory image.
      showToast(text('Profile saved.', 'Perfil guardado.'));
    } catch (error) {
      clearTimeout(answerTimer);
      // A lost answer may have stored the profile (#1525): read it back.
      const confirmed = fields && (isUnconfirmedError(error) || isUnconfirmedFirestoreError(error))
        ? await confirmOwnProfileSave(user.uid, fields)
        : 'not-stored';
      if (confirmed === 'stored') {
        photoRef.current?.release();
        if (removal) savedCustomBadgesRef.current = removal;
        showToast(text('Profile saved.', 'Perfil guardado.'));
        return;
      }
      if (confirmed === 'unknown') {
        // The stored profile may name the new photo, so it stays, and no
        // later photo change may delete it.
        photoRef.current?.protect();
        showToast(text(...UNCONFIRMED_PROFILE_TOAST), { tone: 'error' });
        return;
      }
      // The new object is public and no profile names it. Delete it. The
      // previous object stays for the directory. A failed delete keeps the
      // same object so the next save does not upload a second public file.
      let stillPublic = false;
      if (uploadedPath && uploadedPath !== profile?.photoPath) {
        try {
          await photoRef.current?.discard();
          setField('photoPath', profile?.photoPath ? profile.photoPath : '');
        } catch {
          stillPublic = true;
        }
      }
      // The rules reject anything outside the self-editable allowlist, and
      // an offline write never lands: say so plainly rather than pretending
      // the save worked.
      showToast(
        stillPublic
          ? text('Your profile could not be saved. The new photo is still public. Try again.', 'No se pudo guardar tu perfil. La foto nueva sigue siendo pública. Inténtalo de nuevo.')
          : text('Your profile could not be saved. Try again.', 'No se pudo guardar tu perfil. Inténtalo de nuevo.'),
        { tone: 'error' },
      );
    } finally {
      clearTimeout(answerTimer);
      if (answerNotice !== undefined) dismiss(answerNotice);
      setSaving(false);
    }
  };

  return (
    <article className="w-full">
      <h1 className="font-heading text-h1 font-semibold text-text-primary">
        {needsProfileSetup ? text('Complete your profile', 'Completa tu perfil') : text('Your profile', 'Tu perfil')}
      </h1>
      <p className="mt-xs text-body text-text-secondary">
        {features.events === true ? '' : text('This is what other attendees see about you. ', 'Esto es lo que otros asistentes ven de ti. ')}{text('Everything except your name is optional.', 'Todo es opcional, excepto tu nombre.')}
      </p>

      <form className="mt-xl space-y-lg" onSubmit={handleSubmit} noValidate>
        {/* The one required field opens the form, before the photo (issue 2745). */}
        <div>
          <label htmlFor="displayName" className="block font-semibold text-text-primary">
            {text('Name', 'Nombre')}
          </label>
          <input
            id="displayName"
            maxLength={PROFILE_TEXT_LIMITS.displayName}
            ref={nameRef}
            className={`mt-2xs ${inputClass}`}
            value={form.displayName}
            onChange={(e) => setField('displayName', e.target.value)}
            aria-invalid={nameError ? 'true' : undefined}
            aria-describedby={nameError ? 'displayName-error' : undefined}
            autoComplete="name"
            autoCapitalize="words"
          />
          {nameError ? (
            <p id="displayName-error" role="alert" className="mt-2xs font-data text-caption text-danger">
              {text('Enter the name you want other attendees to see.', 'Escribe el nombre que quieres que vean otros asistentes.')}
            </p>
          ) : null}
        </div>

        <ProfilePhotoField
          ref={photoRef}
          uid={user.uid}
          value={form.photoPath}
          onChange={(path) => setField('photoPath', path)}
          onPendingChange={setPhotoPending}
        />

        <div className="grid gap-lg sm:grid-cols-2">
          <div>
            <label htmlFor="pronouns" className="block font-semibold text-text-primary">
              {text('Pronouns', 'Pronombres')}
            </label>
            <input
              id="pronouns"
              maxLength={PROFILE_TEXT_LIMITS.pronouns}
              className={`mt-2xs ${inputClass}`}
              value={form.pronouns}
              onChange={(e) => setField('pronouns', e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="jobTitle" className="block font-semibold text-text-primary">
              {text('Role', 'Cargo')}
            </label>
            <input
              id="jobTitle"
              maxLength={PROFILE_TEXT_LIMITS.jobTitle}
              className={`mt-2xs ${inputClass}`}
              value={form.jobTitle}
              onChange={(e) => setField('jobTitle', e.target.value)}
              autoComplete="organization-title"
              autoCapitalize="words"
            />
          </div>
        </div>

        <div>
          <label htmlFor="organization" className="block font-semibold text-text-primary">
            {text('Organization', 'Organización')}
          </label>
          <input
            id="organization"
            maxLength={PROFILE_TEXT_LIMITS.organization}
            className={`mt-2xs ${inputClass}`}
            value={form.organization}
            onChange={(e) => setField('organization', e.target.value)}
            autoComplete="organization"
            autoCapitalize="words"
          />
        </div>

        <div>
          <label htmlFor="bio" className="block font-semibold text-text-primary">
            {text('About you', 'Acerca de ti')}
          </label>
          <textarea
            id="bio"
            maxLength={PROFILE_TEXT_LIMITS.bio}
            rows={4}
            className={`mt-2xs ${inputClass}`}
            value={form.bio}
            onChange={(e) => setField('bio', e.target.value)}
          />
        </div>

        <fieldset>
          <legend className="font-semibold text-text-primary">{text('Who can see your profile', 'Quién puede ver tu perfil')}</legend>
          <div className="mt-xs space-y-xs">
            {visibilityOptions.map((value) => (
              <Radio
                key={value}
                name="profileVisibility"
                value={value}
                label={text(...visibilityCopy[value].label)}
                description={text(...visibilityDescription(value))}
                checked={form.profileVisibility === value}
                onChange={() => setField('profileVisibility', value)}
              />
            ))}
          </div>
        </fieldset>

        {badgeCategories.length > 0 ? (
          <section className="mt-xl">
            <SectionHead level={2} title={text('Badges', 'Insignias')} />
            {nearBadgeLimit ? (
              <p className="mt-sm font-data text-caption text-text-secondary" role="status">
                {text(
                  `This event is close to the platform’s ${MAX_TOTAL_BADGES}-badge total across all categories, so some categories may offer fewer picks than usual.`,
                  `Este evento está cerca del límite de ${MAX_TOTAL_BADGES} insignias en total, así que algunas categorías pueden permitir menos opciones de lo habitual.`,
                )}
              </p>
            ) : null}
            {badgeCategories.map((category) => {
              const picked = category.badges.filter((badge) =>
                form.badges.includes(badge.id),
              ).length;
              const atCap = category.maxPicks != null && picked >= category.maxPicks;
              return (
                <fieldset key={category.id} className="mt-md">
                  <legend className="font-semibold text-text-primary">{category.label}</legend>
                  {category.maxPicks != null ? (
                    <p className="mt-2xs font-data text-caption text-text-secondary" role="status">
                      {atCap
                        ? text(`You’ve picked all ${category.maxPicks} — clear one to choose another.`, `Ya elegiste el máximo (${category.maxPicks}). Quita una para elegir otra.`)
                        : text(`Pick up to ${category.maxPicks} (${picked} chosen).`, `Elige hasta ${category.maxPicks} (elegidas: ${picked}).`)}
                    </p>
                  ) : null}
                  <div className="mt-xs grid gap-xs sm:grid-cols-2">
                    {category.badges.map((badge) => {
                      const checked = form.badges.includes(badge.id);
                      return (
                        <Checkbox
                          key={badge.id}
                          label={badge.label}
                          checked={checked}
                          disabled={!checked && atCap}
                          className={!checked && atCap ? 'text-text-secondary' : ''}
                          onChange={() => toggleBadge(badge.id)}
                        />
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </section>
        ) : null}

        {features.customBadges === true ? (
          <section className="mt-xl">
            <SectionHead level={2} title={text('Custom badges', 'Insignias personalizadas')} />
            {customBadgeError?.index == null && customBadgeError?.message ? (
              <p role="alert" className="mt-sm font-data text-caption text-danger">
                {text(...customBadgeError.message)}
              </p>
            ) : null}
            <div className="mt-md grid gap-md sm:grid-cols-3">
              {form.customBadges.map((badge, index) => {
                const error = customBadgeError?.index === index ? text(...customBadgeError.message) : null;
                // A saved label that a later list change refuses stays on the
                // account but is not shown to others (ADR 0011 section 4).
                const hidden = !error && savedCustomBadgesRef.current.includes(badge)
                  && !checkCustomBadgeLabel(badge, { blockList: badgesConfig?.customBadgeBlockList }).ok;
                const describedBy = error
                  ? `customBadge-${index}-error`
                  : hidden ? `customBadge-${index}-hidden` : undefined;
                return (
                  <div key={index}>
                    <label
                      htmlFor={`customBadge-${index}`}
                      className="block font-semibold text-text-primary"
                    >
                      {text(`Custom badge ${index + 1}`, `Insignia personalizada ${index + 1}`)}
                    </label>
                    <input
                      id={`customBadge-${index}`}
                      ref={(node) => { customBadgeRefs.current[index] = node; }}
                      className={`mt-2xs ${inputClass}`}
                      value={badge}
                      maxLength={MAX_CUSTOM_BADGE_LENGTH}
                      onChange={(event) => setCustomBadge(index, event.target.value)}
                      aria-invalid={error ? 'true' : undefined}
                      aria-describedby={describedBy}
                    />
                    {error ? (
                      <p
                        id={`customBadge-${index}-error`}
                        role="alert"
                        className="mt-2xs font-data text-caption text-danger"
                      >
                        {error}
                      </p>
                    ) : null}
                    {hidden ? (
                      <p
                        id={`customBadge-${index}-hidden`}
                        className="mt-2xs font-data text-caption text-text-secondary"
                      >
                        {text(
                          'Other attendees do not see this badge because it does not meet the event’s current badge rules. Change it or clear it.',
                          'Otros asistentes no ven esta insignia porque no cumple las reglas actuales del evento. Cámbiala o bórrala.',
                        )}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : form.customBadges.some((badge) => badge.trim()) ? (
          // The feature is off, so other attendees see none of these. The
          // attendee can still remove what their account keeps (ADR 0011
          // section 5).
          <section className="mt-xl">
            <SectionHead level={2} title={text('Custom badges', 'Insignias personalizadas')} />
            <p className="mt-sm text-body text-text-secondary">
              {text(
                'Custom badges are turned off for this event, so other attendees do not see these. You can remove them from your account.',
                'Las insignias personalizadas están desactivadas para este evento, así que otros asistentes no ven estas. Puedes quitarlas de tu cuenta.',
              )}
            </p>
            {customBadgeError?.message ? (
              <p role="alert" className="mt-sm font-data text-caption text-danger">
                {text(...customBadgeError.message)}
              </p>
            ) : null}
            <ul className="mt-md space-y-xs">
              {form.customBadges.map((badge, index) => (badge.trim() ? (
                <li key={index} className="flex items-center gap-sm">
                  <span className="text-text-primary">{badge}</span>
                  <button
                    type="button"
                    className="font-data text-caption text-text-secondary underline"
                    onClick={() => setCustomBadge(index, '')}
                  >
                    {text(`Remove ${badge}`, `Quitar ${badge}`)}
                  </button>
                </li>
              ) : null))}
            </ul>
          </section>
        ) : null}

        <button type="submit" className={primaryActionClass} disabled={saving || photoPending}>
          <BusyLabel busy={saving} pending={text('Saving your profile…', 'Guardando tu perfil…')}>{text('Save profile', 'Guardar perfil')}</BusyLabel>
        </button>
      </form>
    </article>
  );
}
