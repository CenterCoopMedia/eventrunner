// The coming-soon page editor (issue #1825): the label, headline, message,
// image and buttons visitors see before the site opens. It saves
// config/event.comingSoonPage through updateEventConfig, the same staff-tier
// path as Event settings, so Owners and Editors may edit it and the public
// page picks the saved copy up live. A blank field shows the page's
// built-in text (shared/comingSoonPage), so the page of a site nobody edited
// stays as it was.
import AdminPendingSave, { mayBeStored, useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { COMING_SOON_DEFAULT_LABEL, comingSoonDefaultMessage, COMING_SOON_CHOICES } from 'shared/comingSoonPage';
import { COMING_SOON_TEXT_LIMITS, comingSoonPageErrors } from 'shared/comingSoonPageSchema';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { applySettingsChanges, settingsChanges, settingsConflict, withLostSettings } from '../settingsChanges.js';
import { useSavedMessage } from '../useSavedMessage.js';
import PercentField from '../components/PercentField.jsx';
import {
  Panel, SelectField, ServerErrorSummary, TextField,
} from '../components/formControls.jsx';
import ImagePicker from '../components/media/ImagePicker.jsx';
import Switch from '../components/Switch.jsx';
import SaveBar from '../components/SaveBar.jsx';
import { saveBarCount } from '../components/SettingsLayout.jsx';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import ComingSoonPreview from '../components/ComingSoonPreview.jsx';
import DroppedDarkImageNote from '../components/DroppedDarkImageNote.jsx';
import { dropsDarkImage } from '../imageReplacement.js';
// Loaded with the page, not behind a fallback, so the panels below it
// never move when it arrives.
import RichTextEditor from '../components/RichTextEditor.jsx';
import { contentError } from '../contentError.js';
import { EditHold } from '../editHold.jsx';

const FORM_ID = 'admin-coming-soon';
const LABELS = {
  'comingSoonPage.label': 'Label',
  'comingSoonPage.labelStyle': 'Label style',
  'comingSoonPage.labelSize': 'Label size',
  'comingSoonPage.labelTilt': 'Tag lean',
  'comingSoonPage.headline': 'Headline',
  'comingSoonPage.dateSize': 'Date size',
  'comingSoonPage.message': 'Message',
  'comingSoonPage.image': 'Image',
  'comingSoonPage.imageDark': 'Image for dark mode',
  'comingSoonPage.alt': 'Image description',
  'comingSoonPage.imageLayout': 'Layout',
  'comingSoonPage.imageFade': 'Fade',
  'comingSoonPage.imageFocusX': 'Focal point across',
  'comingSoonPage.imageFocusY': 'Focal point down',
  'comingSoonPage.showRegistration': 'Registration button',
  'comingSoonPage.showPitch': 'Pitch button',
  'comingSoonPage.actionsFirst': 'Button place',
};

const LAYOUT_OPTIONS = [
  { value: 'right', label: 'Beside the text, on the right' },
  { value: 'left', label: 'Beside the text, on the left' },
  { value: 'background', label: 'Behind the whole page' },
];

const LABEL_STYLE_OPTIONS = [
  { value: 'text', label: 'Plain text' },
  { value: 'tag', label: 'Tag in the accent color' },
  { value: 'hidden', label: 'Hidden' },
];
const LABEL_SIZE_OPTIONS = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
];
const DATE_SIZE_OPTIONS = [
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
  { value: 'xlarge', label: 'Extra large' },
];
const LABEL_TILT_OPTIONS = [
  { value: 'none', label: 'Straight' },
  { value: 'left', label: 'Leaning left' },
  { value: 'right', label: 'Leaning right' },
];

/** A stored choice, or the shared default (shared/comingSoonPage). */
function choice(page, key) {
  const choices = COMING_SOON_CHOICES[key];
  return choices.includes(page?.[key]) ? page[key] : choices[0];
}

function percent(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : 50;
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** The editor's fields from a stored comingSoonPage value. */
export function toForm(page) {
  return {
    label: str(page?.label),
    labelStyle: choice(page, 'labelStyle'),
    labelSize: choice(page, 'labelSize'),
    labelTilt: choice(page, 'labelTilt'),
    dateSize: choice(page, 'dateSize'),
    headline: str(page?.headline),
    message: str(page?.message),
    image: str(page?.image),
    imageDark: str(page?.imageDark),
    alt: str(page?.alt),
    imageLayout: ['background', 'left', 'right'].includes(page?.imageLayout) ? page.imageLayout : 'right',
    imageFade: percent(page?.imageFade),
    imageFocusX: percent(page?.imageFocusX),
    imageFocusY: percent(page?.imageFocusY),
    showRegistration: page?.showRegistration !== false,
    showPitch: page?.showPitch !== false,
    actionsFirst: page?.actionsFirst === true,
  };
}

function orNull(value) {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** The stored value for the editor's fields: a blank field is null, the built-in text. */
export function toPage(form) {
  const image = orNull(form.image);
  return {
    label: orNull(form.label),
    // Size and lean are kept while a style hides their controls, so a
    // label hidden for a while comes back as it was.
    labelStyle: form.labelStyle,
    labelSize: form.labelSize,
    labelTilt: form.labelTilt,
    dateSize: form.dateSize,
    headline: orNull(form.headline),
    message: orNull(form.message),
    image,
    imageDark: image ? orNull(form.imageDark) : null,
    alt: image ? orNull(form.alt) : null,
    // The picture's settings go with the picture; with no image they clear.
    imageLayout: image ? form.imageLayout : null,
    imageFade: image && form.imageLayout === 'background' ? form.imageFade : null,
    imageFocusX: image ? form.imageFocusX : null,
    imageFocusY: image ? form.imageFocusY : null,
    showRegistration: form.showRegistration,
    showPitch: form.showPitch,
    actionsFirst: form.actionsFirst,
  };
}

/**
 * The form as a save leaves it: a new image takes the loaded image's
 * picture for dark mode with it, unless staff changed that picture too
 * (imageReplacement.js).
 */
export function withoutDroppedDark(form, loaded) {
  const drops = dropsDarkImage(
    { url: loaded?.image, darkUrl: loaded?.imageDark },
    { url: form.image, darkUrl: form.imageDark },
  );
  return drops ? { ...form, imageDark: '' } : form;
}

/** How many stored fields differ between two forms. */
function changedFields(a, b) {
  const pageA = toPage(a);
  const pageB = toPage(b);
  return Object.keys(pageA).filter((key) => pageA[key] !== pageB[key]).length;
}

function fieldErrorList(page) {
  return comingSoonPageErrors(page).map((message) => {
    const separator = message.indexOf(':');
    return { field: message.slice(0, separator), message: message.slice(separator + 2) };
  });
}

export default function AdminComingSoon() {
  const { eventConfig, features, liveEventConfig, sources } = useEventConfig();
  const organization = features.events === true;
  const call = useAdminApi();
  const { showToast } = useToast();
  const stored = liveEventConfig ?? eventConfig;

  const [form, setForm] = useState(() => toForm(stored?.comingSoonPage));
  const [error, setError] = useState(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, dismiss, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [status, setStatus] = useSavedMessage(form);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const pendingRef = useRef(null);
  const adoptedRef = useRef(sources.event === 'live');
  // What this form last loaded or saved: the save bar's count, Discard's
  // target, and the values the save's conflict check expects.
  const baseline = useRef({ form, stored });
  // The changes of saves whose answer was lost: the site may have them.
  const lost = useRef(null);
  const followsLive = useRef(false);

  // The first frame may come from the build snapshot; take the live copy
  // once it arrives, unless an edit has started. Compared by value: the
  // message editor's cleanup replaces both objects without an edit.
  useEffect(() => {
    if ((adoptedRef.current && !followsLive.current) || sources.event !== 'live') return;
    adoptedRef.current = true;
    if (baseline.current.stored === stored || changedFields(form, baseline.current.form) > 0) return;
    const adopted = toForm(stored?.comingSoonPage);
    baseline.current = { form: adopted, stored };
    setForm(adopted);
  }, [sources.event, stored, form]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (unconfirmedSave) pendingRef.current?.focus();
  }, [unconfirmedSave]);

  const saveForm = withoutDroppedDark(form, baseline.current.form);
  const droppedDark = saveForm !== form;
  const draft = useMemo(() => toPage(saveForm), [saveForm]);
  const changedCount = changedFields(form, baseline.current.form);
  const leaveGuard = useUnsavedNavigation(changedCount > 0 || saving, { blocked: saving });

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  const errorFor = (key) => fieldErrors.get(`comingSoonPage.${key}`) ?? null;

  function set(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  // The editor's cleanup of stored text is not an edit.
  function normalizeMessage(supplied, normalized) {
    const adopt = (value) => (value.message === supplied ? { ...value, message: normalized } : value);
    baseline.current = { ...baseline.current, form: adopt(baseline.current.form) };
    setForm(adopt);
  }

  function discard() {
    // A lost save may have changed the page, so show what the site has, and
    // follow it until the next save.
    if (lost.current) {
      baseline.current = { form: toForm(stored?.comingSoonPage), stored };
      followsLive.current = true;
    }
    setForm(baseline.current.form);
    dismiss();
    setError(null);
    setStatus('');
    showToast('Changes discarded.');
  }

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const loaded = { ...baseline.current, stored: withLostSettings(baseline.current.stored, lost.current, stored) };
    baseline.current = loaded;
    const saved = withoutDroppedDark(form, loaded.form);
    const next = { comingSoonPage: toPage(saved) };
    const invalid = fieldErrorList(next.comingSoonPage);
    if (invalid.length > 0) {
      setError({ clientValidation: true, message: 'Check the coming-soon page before saving.', fieldErrors: invalid });
      return;
    }
    const edit = settingsChanges({ comingSoonPage: toPage(loaded.form) }, next, loaded.stored, lost.current);
    if (Object.keys(edit.changes).length === 0) return;
    if (!beginSave(true)) return;
    setError(null);
    setStatus('');
    try {
      await call('updateEventConfig', { event: edit }, { alreadyDone: 'unconfirmed' });
      lost.current = null;
      followsLive.current = false;
      if (baseline.current === loaded) {
        baseline.current = { form: saved, stored: applySettingsChanges(loaded.stored, edit.changes) };
        if (saved !== form) setForm((current) => (current === form ? saved : current));
      }
      setStatus('Saved. The coming-soon page shows it now.');
      showToast('Coming-soon page saved.', { announce: false });
    } catch (err) {
      if (mayBeStored(err)) lost.current = applySettingsChanges(lost.current, edit.changes);
      if (captureUnconfirmed(err)) return;
      setError(settingsConflict(err, LABELS)
        ?? contentError(err, { labels: LABELS, fallback: 'The coming-soon page could not be saved. Try again.' }));
    } finally {
      setSaving(false);
    }
  }

  const name = typeof eventConfig?.name === 'string' && eventConfig.name.trim() ? eventConfig.name.trim() : 'Event site';

  return (
    <EditHold holdKey="config/event">
      <form id={FORM_ID} ref={formRef} className="flex flex-col gap-md" onSubmit={submit}>
        <AdminPageHeader
          title="Coming-soon page"
          description="What visitors see before you open the site. Leave a field blank to show the built-in text."
        />
        <p className="admin-settings-status" role="status">
          {/* One short line whatever the site's state, so nothing below moves. */}
          {status || 'Visitors see this page until the site opens.'}
        </p>
        <div ref={pendingRef} tabIndex={-1} className="admin-settings-pending">
          <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
        </div>
        <ServerErrorSummary error={error} errorRef={errorRef} formRef={formRef} />

        <div className="grid items-start gap-md xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-md">
            <Panel title="Page text" description={organization ? 'Your organizer profile holds the name.' : 'The dates, place and tagline come from Event settings.'}>
              <div className="flex flex-col gap-md">
                <TextField
                  label="Label"
                  hint={`The small line above the headline. Blank shows “${COMING_SOON_DEFAULT_LABEL}”.`}
                  value={form.label}
                  onChange={(value) => set('label', value)}
                  placeholder={COMING_SOON_DEFAULT_LABEL}
                  maxLength={COMING_SOON_TEXT_LIMITS.label}
                  error={errorFor('label')}
                  optional
                />
                <div className="grid gap-md sm:grid-cols-3">
                  <SelectField
                    label="Label style"
                    hint="A tag fills the label with the site's accent color."
                    value={form.labelStyle}
                    onChange={(value) => set('labelStyle', value)}
                    options={LABEL_STYLE_OPTIONS}
                    error={errorFor('labelStyle')}
                  />
                  {form.labelStyle === 'hidden' ? null : (
                    <SelectField
                      label="Label size"
                      value={form.labelSize}
                      onChange={(value) => set('labelSize', value)}
                      options={LABEL_SIZE_OPTIONS}
                      error={errorFor('labelSize')}
                    />
                  )}
                  {form.labelStyle === 'tag' ? (
                    <SelectField
                      label="Tag lean"
                      hint="A slight turn, as if placed by hand."
                      value={form.labelTilt}
                      onChange={(value) => set('labelTilt', value)}
                      options={LABEL_TILT_OPTIONS}
                      error={errorFor('labelTilt')}
                    />
                  ) : null}
                </div>
                <TextField
                  label="Headline"
                  hint={organization ? 'Blank shows your organization’s name.' : 'Blank shows the event name.'}
                  value={form.headline}
                  onChange={(value) => set('headline', value)}
                  placeholder={name}
                  maxLength={COMING_SOON_TEXT_LIMITS.headline}
                  error={errorFor('headline')}
                  optional
                />
                {organization ? null : <SelectField
                  label="Date size"
                  hint="The dates and place under the headline."
                  value={form.dateSize}
                  onChange={(value) => set('dateSize', value)}
                  options={DATE_SIZE_OPTIONS}
                  error={errorFor('dateSize')}
                />}
                <RichTextEditor
                  label="Message"
                  hint={`Blank shows “${comingSoonDefaultMessage(features)}”`}
                  value={form.message}
                  onChange={(value) => set('message', value)}
                  onNormalize={normalizeMessage}
                  error={errorFor('message')}
                />
              </div>
            </Panel>
            <Panel title="Image" description="An optional picture beside the text or behind the whole page. Its layout, fade and focal point are under the preview.">
              <div className="flex flex-col gap-md">
                <ImagePicker
                  label="Image"
                  folder="cms-images"
                  value={form.image}
                  // A typed path is a different picture too, so its description
                  // clears. Spaces around a path do not make it a different picture.
                  onChange={(value) => setForm((current) => ({
                    ...current,
                    image: value,
                    alt: value.trim() === current.image.trim() ? current.alt : '',
                  }))}
                  onSelectionChange={(value, libraryAlt) => setForm((current) => ({
                    ...current,
                    image: value,
                    // A different picture takes the library's description, even
                    // none, so the old picture's description never describes it.
                    alt: libraryAlt,
                  }))}
                  error={errorFor('image')}
                />
                {form.image.trim() ? (
                  <TextField
                    label="Image description"
                    hint="What the picture shows, for visitors who cannot see it."
                    value={form.alt}
                    onChange={(value) => set('alt', value)}
                    maxLength={COMING_SOON_TEXT_LIMITS.alt}
                    error={errorFor('alt')}
                  />
                ) : null}
                {form.image.trim() ? (
                  <ImagePicker
                    label="Image for dark mode (optional)"
                    folder="cms-images"
                    hint="Shown in place of the image when the site is dark, under the same description. Leave it empty to use the image in both modes."
                    value={droppedDark ? '' : form.imageDark}
                    onChange={(value) => set('imageDark', value)}
                    onSelectionChange={(value) => set('imageDark', value)}
                    error={errorFor('imageDark')}
                  />
                ) : null}
                {droppedDark ? (
                  <DroppedDarkImageNote onRestore={() => setForm((current) => ({
                    ...current,
                    image: baseline.current.form.image,
                    alt: baseline.current.form.alt,
                  }))} />
                ) : null}
              </div>
            </Panel>
            {organization ? null : <Panel title="Buttons">
              <div className="flex flex-col gap-sm">
                <Switch
                  label="Show the registration button"
                  hint="Shows when registration has a link in Event settings."
                  checked={form.showRegistration}
                  onChange={(checked) => set('showRegistration', checked)}
                />
                <Switch
                  label="Show the pitch button"
                  hint="Shows while the pitch call is open."
                  checked={form.showPitch}
                  onChange={(checked) => set('showPitch', checked)}
                />
                <Switch
                  label="Put the buttons before the message"
                  hint="Shows the buttons under the dates, so visitors find them before a long message. Off keeps them after the message."
                  checked={form.actionsFirst}
                  onChange={(checked) => set('actionsFirst', checked)}
                />
              </div>
            </Panel>}
          </div>
          {/* The picture's placement sits under the preview, and from 1280px
              the two stay in view while the form beside them scrolls, so a
              slider's effect shows as it moves (issue #2090). */}
          <div className="admin-coming-soon-look">
            <ComingSoonPreview page={draft}>
              {form.image.trim() ? (
                <fieldset className="admin-coming-soon-look__controls">
                  <legend className="admin-page-preview__title">Image placement</legend>
                  <SelectField
                    label="Layout"
                    hint="Beside the text, the picture stacks above it on a phone."
                    value={form.imageLayout}
                    onChange={(value) => set('imageLayout', value)}
                    options={LAYOUT_OPTIONS}
                    error={errorFor('imageLayout')}
                  />
                  {form.imageLayout === 'background' ? (
                    <PercentField
                      label="Fade"
                      hint="How much the page color covers the picture. Even at the lightest fade, the text keeps enough contrast to read."
                      value={form.imageFade}
                      onChange={(value) => set('imageFade', value)}
                    />
                  ) : null}
                  <PercentField
                    label="Focal point across"
                    hint="The part of the picture to keep in view when it is cropped: 0% is the left edge, 100% the right."
                    value={form.imageFocusX}
                    onChange={(value) => set('imageFocusX', value)}
                  />
                  <PercentField
                    label="Focal point down"
                    hint="0% is the top edge, 100% the bottom."
                    value={form.imageFocusY}
                    onChange={(value) => set('imageFocusY', value)}
                  />
                </fieldset>
              ) : null}
            </ComingSoonPreview>
          </div>
        </div>

        <SaveBar
          count={saveBarCount(changedCount, { saving, unconfirmed: unconfirmedSave })}
          where="on the coming-soon page"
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
