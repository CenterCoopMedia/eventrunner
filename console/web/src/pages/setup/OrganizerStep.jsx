import { useMemo } from 'react';
import { SelectField, TextField } from '../../setup/Field.jsx';
import { timeZones } from './EventStep.jsx';

/** The organizer profile: what the home page of a small-events site says about the organization. */
export default function OrganizerStep({ value, errors, onChange }) {
  const zones = useMemo(() => timeZones(value.timezone), [value.timezone]);
  const set = (key) => (next) => onChange({ ...value, [key]: next });
  return (
    <div className="stack">
      <p className="lead">Your home page introduces your organization above its events. You add the events and your logo after the site is ready.</p>
      <TextField path="organizer.summary" label="What your organization does" hint="One sentence. For example, We train local newsrooms across the state."
        enterKeyHint="next"
        value={value.summary} onChange={set('summary')} error={errors['organizer.summary']} />
      <TextField path="organizer.description" label="More about your organization (optional)" multiline maxLength={4000}
        value={value.description} onChange={set('description')} error={errors['organizer.description']} />
      <TextField path="organizer.contactEmail" label="Public contact email (optional)" hint="Your home page shows this address."
        type="email" inputMode="email" autoComplete="email"
        enterKeyHint="next" autoCapitalize="none" spellCheck={false}
        value={value.contactEmail} onChange={set('contactEmail')} error={errors['organizer.contactEmail']} />
      <SelectField path="organizer.timezone" label="Time zone" hint="Use the time zone where you run most of your events."
        value={value.timezone} options={zones} onChange={set('timezone')} error={errors['organizer.timezone']} />
    </div>
  );
}
