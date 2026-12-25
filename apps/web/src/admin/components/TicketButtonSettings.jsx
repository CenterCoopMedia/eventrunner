import { useMemo, useRef, useState } from 'react';
import AdminPendingSave, { mayBeStored, useAdminSaveState } from './AdminPendingSave.jsx';
import { DEFAULT_TICKET_BUTTON_LABEL, MAX_TICKET_BUTTON_LABEL_LENGTH, registersOnSite } from 'shared/registration';
import { resolveTicketButtonStyle } from 'shared/buttonStyle';
import { ticketButtonContrast } from 'shared/theme';
import BusyLabel from '../../components/BusyLabel.jsx';
import { RegistrationLink } from '../../components/RegistrationAction.jsx';
import { TICKET_ROW_ALIGN_CLASSES } from '../../components/controlClasses.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { plannerMessage } from '../plannerErrors.js';
import { applySettingsChanges, settingsConflict, undoneSettings, withLostSettings } from '../settingsChanges.js';
import SavedUndo from '../savedUndo.jsx';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import { secondaryFallbackWarning } from '../secondaryButtonColor.js';
import { Notice, Panel, SelectField, TextField, primaryButtonClass } from './formControls.jsx';

// Every choice starts at "As now": an unset field draws the button the site
// drew before the choice existed (issue #1619).
const AS_NOW = { value: '', label: 'As now' };
const STYLE_LABELS = {
  primary: 'Brand color',
  'accent-strong': 'Dark brand color',
  ink: 'Text color',
  outline: 'Outline',
  'surface-alt': 'Soft fill',
  secondary: 'Secondary color',
};
const SIZE_OPTIONS = [AS_NOW,
  { value: 'small', label: 'Small' }, { value: 'standard', label: 'Medium' }, { value: 'large', label: 'Large' }];
const CORNER_OPTIONS = [AS_NOW,
  { value: 'square', label: 'Square' }, { value: 'rounded', label: 'Rounded' }, { value: 'theme', label: "The site's corners" }];
const ALIGN_OPTIONS = [AS_NOW,
  { value: 'start', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'end', label: 'Right' }];
const FIELDS = ['ticketButtonLabel', 'ticketButtonStyle', 'ticketButtonSize', 'ticketButtonCorners', 'ticketButtonAlign'];

/**
 * The colors this site's theme can carry. A color whose label would read
 * below 4.5:1 in either mode, or that the theme does not set, stays in the
 * list, disabled, with the reason.
 */
function styleOptions(contrast) {
  return [AS_NOW, ...Object.entries(STYLE_LABELS).map(([value, label]) => {
    const measured = contrast[value];
    if (measured.ok) return { value, label };
    const reason = measured.missing
      ? `this theme does not set the color for ${measured.mode} mode`
      : `text hard to read in ${measured.mode} mode`;
    return { value, label: `${label} (${reason})`, disabled: true };
  })];
}

/**
 * The button as the site draws it, in the site's theme, in both places it
 * appears. A picture only: inert, so its link cannot take focus or navigate.
 */
function TicketButtonPreview({ action }) {
  const [frame, setFrame] = useState(null);
  usePublicThemeScope(frame, 'admin-ticket-button-preview');
  const rowAlign = TICKET_ROW_ALIGN_CLASSES[action.button.align] ?? '';
  return (
    <div role="group" aria-label="Ticket button preview" className="flex flex-col gap-2xs">
      <p className="text-admin-sm text-admin-ink-secondary">How the button looks on the site</p>
      <div ref={setFrame} className="flex flex-col gap-sm bg-surface p-md" inert="" aria-hidden="true">
        <p className="text-caption text-text-secondary">Site header</p>
        <div className="flex min-w-0 border-b-hairline border-b-rule-hairline">
          <RegistrationLink action={action} placement="header" />
        </div>
        <p className="text-caption text-text-secondary">Home page</p>
        <div className={`flex flex-wrap gap-sm ${rowAlign}`.trimEnd()}>
          <RegistrationLink action={action} placement="lead" />
        </div>
      </div>
    </div>
  );
}

export default function TicketButtonSettings({ call, provider }) {
  const { eventConfig, liveEventConfig, publicTheme, theme } = useEventConfig();
  const registration = eventConfig?.registration;
  const [draft, setDraft] = useState({});
  const [expected, setExpected] = useState({});
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState(false);
  // The changes of saves whose answer was lost: the site may have them.
  const lost = useRef(null);
  const [outcome, setOutcome] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const saveCount = useRef(0);
  const locked = Boolean(saving) || undoing;
  const [error, setError] = useState(null);
  const native = provider === 'stripe';
  const value = (field) => draft[field] ?? registration?.[field] ?? '';
  const label = value('ticketButtonLabel');
  const contrast = useMemo(() => ticketButtonContrast(publicTheme ?? theme), [publicTheme, theme]);
  const choices = resolveTicketButtonStyle(Object.fromEntries(FIELDS.map((field) => [field, value(field)])));
  const previewLabel = native
    ? label.trim() || DEFAULT_TICKET_BUTTON_LABEL
    : registration?.actionLabel?.trim() || 'Register';
  const action = { label: previewLabel, url: '/', native: native || registersOnSite(eventConfig), button: choices };

  function edit(field, next) {
    setDraft((current) => ({ ...current, [field]: next }));
    const stored = (liveEventConfig ?? eventConfig)?.registration?.[field] ?? null;
    setExpected((current) => Object.hasOwn(current, field) ? current : { ...current, [field]: stored });
    setOutcome(null);
    setError(null);
  }

  async function save(event) {
    event.preventDefault();
    if (locked || Object.keys(draft).length === 0) return;
    if (!beginSave(true)) return;
    setError(null);
    // An emptied field is stored as null, which draws the button as before.
    const patch = Object.fromEntries(Object.entries(draft).map(([field, next]) => [field, next.trim() || null]));
    const opened = withLostSettings(expected, lost.current, (liveEventConfig ?? eventConfig)?.registration);
    setExpected(opened);
    try {
      const sent = { changes: { registration: patch }, expected: { registration: opened } };
      await call('updateEventConfig', { event: sent }, { alreadyDone: 'unconfirmed' });
      saveCount.current += 1;
      setOutcome({
        key: saveCount.current,
        undo: async () => {
          setUndoing(true);
          try {
            await call('updateEventConfig', { event: undoneSettings(sent) });
          } finally {
            setUndoing(false);
          }
        },
      });
      lost.current = null;
      setDraft({});
      setExpected({});
    } catch (err) {
      if (mayBeStored(err)) lost.current = applySettingsChanges(lost.current, patch);
      if (captureUnconfirmed(err)) return;
      setError(settingsConflict(err)?.message
        ?? plannerMessage(err?.message ?? 'The ticket button could not be saved.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel title="Ticket button" description="Shown in the site header and on the home page.">
      <form className="flex flex-col gap-sm" onSubmit={save}>
        {native ? (
          <TextField label="Button label" value={label} placeholder={DEFAULT_TICKET_BUTTON_LABEL}
            maxLength={MAX_TICKET_BUTTON_LABEL_LENGTH} disabled={locked}
            hint={`Up to ${MAX_TICKET_BUTTON_LABEL_LENGTH} characters. Leave blank to use Get tickets.`}
            onChange={(next) => edit('ticketButtonLabel', next)} />
        ) : null}
        <div className="grid gap-sm sm:grid-cols-2">
          <SelectField label="Color" value={value('ticketButtonStyle')} options={styleOptions(contrast)} disabled={locked}
            warning={secondaryFallbackWarning(contrast.secondary, value('ticketButtonStyle') === 'secondary')}
            hint="Colors come from the site's theme. A color whose text would be hard to read cannot be chosen."
            onChange={(next) => edit('ticketButtonStyle', next)} />
          <SelectField label="Size" value={value('ticketButtonSize')} options={SIZE_OPTIONS} disabled={locked}
            onChange={(next) => edit('ticketButtonSize', next)} />
          <SelectField label="Corners" value={value('ticketButtonCorners')} options={CORNER_OPTIONS} disabled={locked}
            hint="The site's corners follow the corner setting in Branding."
            onChange={(next) => edit('ticketButtonCorners', next)} />
          <SelectField label="Placement" value={value('ticketButtonAlign')} options={ALIGN_OPTIONS} disabled={locked}
            onChange={(next) => edit('ticketButtonAlign', next)} />
        </div>
        <p className="text-admin-sm text-admin-ink-secondary">
          Placement moves the button row on the home page and the coming-soon page. The header button stays at the right of the header.
        </p>
        <TicketButtonPreview action={action} />
        <div>
          <button type="submit" className={primaryButtonClass} disabled={locked || Object.keys(draft).length === 0}>
            <BusyLabel busy={saving} pending="Saving ticket button…">Save ticket button</BusyLabel>
          </button>
        </div>
        <AdminPendingSave busy={saving} unconfirmed={unconfirmed} offline={offline} />
        {outcome ? <SavedUndo key={outcome.key} message="Ticket button saved." undo={outcome.undo} undone="Undone. The ticket button is back to how it was before your change." /> : null}
        {error ? <Notice tone="error" message={error} /> : null}
      </form>
    </Panel>
  );
}
