// Feature flags (issue #14), wired to updateFeatures.
//
// The editor sends only changed flags. The shared schema supplies the flag
// list.
//
// Custom badges with no report address (ADR 0011 section 6): while the
// switch is on and the live event settings hold neither a code-of-conduct
// nor a support email, the page warns staff, because attendee profiles then
// show no address for badge reports.
import AdminPendingSave, { mayBeStored, useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KNOWN_FEATURE_KEYS, validateFeatures } from 'shared/config';
import { ORGANIZATION_KEYS, ORGANIZATION_ONLY_KEYS } from '../organizationFeatures.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { applySettingsChanges, settingsChanges, settingsConflict, withLostSettings } from '../settingsChanges.js';
import { useSavedMessage } from '../useSavedMessage.js';
import {
  FieldError,
  Notice,
  Panel,
  ServerErrorSummary,
} from '../components/formControls.jsx';
import SaveBar from '../components/SaveBar.jsx';
import SettingsLayout, { SettingsSection, saveBarCount } from '../components/SettingsLayout.jsx';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import AdminPageHeader, { StatusBadge } from '../components/adminChrome.jsx';
import { contentError } from '../contentError.js';
import { FEATURE_CHOICES, featureLabel } from '../featureChoices.js';
import FeatureOffConfirmation from '../components/FeatureOffConfirmation.jsx';
import '../components/switch.css';
import { badgeReportContact } from '../../lib/badgeReportContact.js';
import { EditHold } from '../editHold.jsx';


const FEATURE_GROUPS = [
  {
    title: 'Public content',
    description: 'The event information visitors can explore.',
    keys: ['schedule', 'speakers', 'sponsors', 'updates', 'liveUpdates', 'lightView', 'events', 'eventEmails'],
  },
  {
    title: 'Attendees and access',
    description: 'Profiles, badges, and how ticket holders are approved.',
    keys: ['attendeeDirectory', 'socialFeed', 'publicAttendeeProfiles', 'badges', 'customBadges', 'autoApproveTicketHolders', 'autoApproveFreeTickets'],
  },
  {
    title: 'Session tools',
    description: 'Ways to save sessions, share materials, and use the schedule.',
    keys: ['sessionBookmarks', 'sessionReactions', 'sessionMaterials', 'schedulePdf', 'icsExport', 'calendarSync'],
  },
  {
    title: 'Feedback and browser tools',
    description: 'Feedback, change requests, and connected tools.',
    keys: ['feedbackInbox', 'changeRequests', 'coreWebVitals', 'webmcpPublic', 'webmcpAdmin'],
  },
];

/** Keep every schema key visible, including features added before their UI copy. */
export function featureGroupsFor(featureKeys) {
  const groupedKeys = new Set(FEATURE_GROUPS.flatMap((group) => group.keys));
  const ungroupedKeys = featureKeys.filter((key) => !groupedKeys.has(key));
  return [
    ...FEATURE_GROUPS.map((group) => ({
      ...group,
      keys: group.keys.filter((key) => featureKeys.includes(key)),
    })),
    ...(ungroupedKeys.length ? [{ title: 'Other features', keys: ungroupedKeys }] : []),
  ].filter((group) => group.keys.length > 0);
}


/** The form's id, so the save bar's Save changes submits it. */
const FORM_ID = 'admin-feature-settings';

/** A section id from a group title ("Public content" → "public-content"). */
const sectionId = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function FeatureChoice({ featureKey, organization, checked, onChange, error }) {
  // A stable id: What's new links to one switch as /admin/features#feature-<key>.
  const id = `feature-${featureKey}`;
  const choice = FEATURE_CHOICES[featureKey] ?? {
    label: 'Additional feature',
    hint: 'Make this feature available on your event site.',
  };
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  return (
    <div className="admin-feature-card" data-feature-key={featureKey} data-enabled={checked} data-invalid={Boolean(error)}>
      <label htmlFor={id} className="admin-feature-card__label">
        <input
          id={id}
          name={featureKey}
          type="checkbox"
          role="switch"
          className="admin-switch mt-3xs"
          // An explicit tabindex asks ScrollReset to focus the switch a link names.
          tabIndex={0}
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          aria-labelledby={titleId}
          aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ''}`}
          aria-invalid={error ? 'true' : undefined}
        />
        <span className="admin-feature-card__content">
          <span className="admin-feature-card__heading">
            <span id={titleId} className="admin-feature-card__title">{choice.label}</span>
            <StatusBadge className="admin-feature-card__state" tone={checked ? 'ok' : 'neutral'} aria-hidden="true">
              {checked ? 'On' : 'Off'}
            </StatusBadge>
          </span>
          <span id={descriptionId} className="admin-feature-card__description">{featureKey === 'webmcpPublic' ? 'Let connected tools read public event information.' : featureKey === 'webmcpAdmin' ? 'Let connected tools check event setup after an admin signs in.' : organization && featureKey === 'feedbackInbox' ? 'Collect feedback from visitors.' : choice.hint}</span>
        </span>
      </label>
      <FieldError id={errorId} message={error} />
    </div>
  );
}

/** The resolved Boolean value of every known flag. */
function toForm(features) {
  const out = {};
  for (const key of KNOWN_FEATURE_KEYS) out[key] = features?.[key] === true;
  return out;
}

export default function AdminFeatureSettings() {
  const { features, liveFeatures, sources, eventConfig } = useEventConfig();
  const call = useAdminApi();
  const { showToast } = useToast();
  const organization = features.events === true;
  // A site with event days is a conference that turned small events on by
  // mistake. It keeps the switch, because nothing else brings its admin back.
  const shownKeys = organization
    ? KNOWN_FEATURE_KEYS.filter((key) => ORGANIZATION_KEYS.has(key) || (key === 'events' && eventConfig?.days?.length > 0))
    : KNOWN_FEATURE_KEYS.filter((key) => !ORGANIZATION_ONLY_KEYS.has(key));
  const groups = featureGroupsFor(shownKeys);

  const [form, setForm] = useState(() => toForm(features));
  const [error, setError] = useState(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, dismiss, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [status, setStatus] = useSavedMessage(form);
  const formRef = useRef(null);
  const errorRef = useRef(null);
  const adoptedRef = useRef(sources.features === 'live');
  const baseline = useRef({ form, stored: liveFeatures ?? features });
  // The changes of saves whose answer was lost: the site may have them.
  const lost = useRef(null);

  useEffect(() => {
    // After a lost answer, switches with no edit follow the live settings.
    if ((adoptedRef.current && !lost.current) || sources.features !== 'live') return;
    adoptedRef.current = true;
    if (baseline.current.stored === (liveFeatures ?? features) || form !== baseline.current.form) return;
    const adopted = toForm(features);
    baseline.current = { form: adopted, stored: liveFeatures ?? features };
    setForm(adopted);
  }, [sources.features, features, liveFeatures, form]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // When a save's answer is lost, the focus goes to the notice that says
  // what to do.
  const pendingRef = useRef(null);
  useEffect(() => {
    if (unconfirmedSave) pendingRef.current?.focus();
  }, [unconfirmedSave]);

  // Each switch that differs from what this page last loaded or saved.
  const changedKeys = KNOWN_FEATURE_KEYS.filter((key) => form[key] !== baseline.current.form[key]);
  const leaveGuard = useUnsavedNavigation(changedKeys.length > 0 || saving, { blocked: saving });

  // Put back the switches as this page last loaded or saved them, or as the
  // site has them when a lost save may have changed them.
  function discard() {
    if (lost.current) baseline.current = { form: toForm(features), stored: liveFeatures ?? features };
    setForm(baseline.current.form);
    dismiss();
    setError(null);
    setStatus('');
    showToast('Changes discarded.');
  }

  // A save that turns features off waits for FeatureOffConfirmation.
  const [turningOff, setTurningOff] = useState(null);

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const loaded = { ...baseline.current, stored: withLostSettings(baseline.current.stored, lost.current, liveFeatures ?? features) };
    baseline.current = loaded;
    const edit = settingsChanges(loaded.form, form, loaded.stored, lost.current);
    const validation = validateFeatures({ ...toForm(features), ...edit.changes });
    if (!validation.ok) {
      setError({
        clientValidation: true,
        message: 'Check the feature settings before saving.',
        fieldErrors: validation.errors.map((message) => {
          const separator = message.indexOf(':');
          return { field: message.slice(0, separator), message: message.slice(separator + 2) };
        }),
      });
      return;
    }
    const off = Object.keys(edit.changes).filter((key) => edit.changes[key] === false);
    if (off.length > 0) {
      setTurningOff({ loaded, edit, keys: off });
      return;
    }
    await save(loaded, edit);
  }

  async function save(loaded, edit) {
    if (saving || !beginSave(true)) return;
    setError(null);
    setStatus('');
    try {
      await call('updateFeatures', { features: edit }, { alreadyDone: 'unconfirmed' });
      lost.current = null;
      if (baseline.current === loaded) {
        baseline.current = { form, stored: applySettingsChanges(loaded.stored, edit.changes) };
      }
      setStatus('Features saved.');
      showToast('Features saved.', { announce: false });
    } catch (err) {
      if (mayBeStored(err)) lost.current = applySettingsChanges(lost.current, edit.changes);
      if (captureUnconfirmed(err)) return;
      const labels = Object.fromEntries(KNOWN_FEATURE_KEYS.map((key) => [`features.${key}`, FEATURE_CHOICES[key]?.label ?? 'This feature']));
      setError(settingsConflict(err, labels)
        ?? contentError(err, { labels, fallback: 'Features could not be saved. Try again.' }));
    } finally {
      setSaving(false);
    }
  }

  const sections = groups.map((group) => ({
    id: sectionId(group.title),
    label: group.title,
    changed: group.keys.some((key) => changedKeys.includes(key)),
  }));
  const onCount = shownKeys.filter((key) => form[key]).length;

  return (
    <EditHold holdKey="config/features">
    <form id={FORM_ID} ref={formRef} className="flex flex-col gap-md" onSubmit={submit}>
      <AdminPageHeader
        title="Features"
        description={`Choose what visitors can use on your ${organization ? 'site' : 'event site'}.`}
      />

      <SettingsLayout label="Feature groups" sections={sections}>
        {/* One sentence from the first frame, so a save result never moves the cards. */}
        <p className="admin-settings-status" role="status">
          {onCount} of {shownKeys.length} features on.{' '}
          {status || 'Changes take effect after you save.'}
        </p>
        <div ref={pendingRef} tabIndex={-1} className="admin-settings-pending">
          <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
        </div>
        <ServerErrorSummary error={error} errorRef={errorRef} formRef={formRef} />
        {form.customBadges && !badgeReportContact(eventConfig?.legal) ? (
          <Notice
            tone="caution"
            message="Custom badges are on, but Event settings has no code of conduct email or support email. Attendee profiles show no address for badge reports. Add one in Event settings."
          />
        ) : null}

        {groups.map((group) => (
          <SettingsSection key={group.title} id={sectionId(group.title)} label={group.title}>
            <Panel
              title={group.title}
              description={organization && group.title === 'Public content' ? 'What visitors can explore.' : group.description}
              className="admin-feature-group"
              actions={
                <StatusBadge>
                  {group.keys.filter((key) => form[key]).length} of {group.keys.length} on
                </StatusBadge>
              }
            >
              <div className="admin-feature-grid">
                {group.keys.map((key) => (
                  <FeatureChoice
                    key={key}
                    featureKey={key}
                    organization={organization}
                    checked={form[key]}
                    onChange={(checked) => setForm((current) => ({ ...current, [key]: checked }))}
                    error={fieldErrors.get(`features.${key}`)}
                  />
                ))}
              </div>
            </Panel>
          </SettingsSection>
        ))}
      </SettingsLayout>

      <SaveBar
        count={saveBarCount(changedKeys.length, { saving, unconfirmed: unconfirmedSave })}
        where="in features"
        form={FORM_ID}
        onDiscard={discard}
        busy={saving}
      />
      {turningOff ? (
        <FeatureOffConfirmation
          labels={turningOff.keys.map(featureLabel)}
          onConfirm={() => { setTurningOff(null); save(turningOff.loaded, turningOff.edit); }}
          onClose={() => setTurningOff(null)}
        />
      ) : null}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </form>
    </EditHold>
  );
}
