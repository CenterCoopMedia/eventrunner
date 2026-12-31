import { useMemo, useRef } from 'react';
import { GroupError, SelectField, TextField, fieldId } from '../../setup/Field.jsx';
import { MAX_DAYS } from '../../setup/steps.js';
import IconControl from '../../IconControl.jsx';

export const NEW_DAY = Object.freeze({ date: '', startTime: '09:00', endTime: '17:00' });

/** The browser's time zone, for the preset. */
export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

/** Every zone for a time zone list, with the saved one kept. */
export function timeZones(current) {
  let zones = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const all = new Set(zones);
  for (const extra of [current, browserTimeZone(), 'UTC']) if (extra) all.add(extra);
  return [...all]
    .map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ').split('/').reverse().join(', ') }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function DayRow({ day, index, errors, onDay, onRemove, canRemove }) {
  const base = `event.days.${index}`;
  const set = (key) => (next) => onDay(index, { ...day, [key]: next });
  return (
    <li className="day">
      <fieldset className="day-fields">
        <legend>Day {index + 1}</legend>
        <TextField path={`${base}.date`} label="Date" type="date" value={day.date} enterKeyHint="next"
          onChange={set('date')} error={errors[`${base}.date`]} />
        <TextField path={`${base}.startTime`} label="Starts" type="time" value={day.startTime} enterKeyHint="next"
          onChange={set('startTime')} error={errors[`${base}.startTime`]} />
        <TextField path={`${base}.endTime`} label="Ends" type="time" value={day.endTime} enterKeyHint="next"
          onChange={set('endTime')} error={errors[`${base}.endTime`]} />
        <TextField path={`${base}.label`} label="Name of the day (optional)" hint="For example, Workshops"
          enterKeyHint="next"
          value={day.label || ''} onChange={set('label')} error={errors[`${base}.label`]} />
        {canRemove ? (
          <IconControl icon="remove" label={`Remove day ${index + 1}`} onClick={() => onRemove(index)} />
        ) : null}
      </fieldset>
    </li>
  );
}

/** A conference: the event, its days, its time zone and its venue. */
export default function EventStep({ value, errors, onChange, answers }) {
  const zones = useMemo(() => timeZones(value.timezone), [value.timezone]);
  const addButton = useRef(null);
  const set = (key) => (next) => onChange({ ...value, [key]: next });
  const full = value.days.length >= MAX_DAYS;
  const setVenue = (key) => (next) => onChange({ ...value, venue: { ...value.venue, [key]: next } });

  function onDay(index, day) {
    onChange({ ...value, days: value.days.map((d, i) => (i === index ? day : d)) });
  }

  function addDay() {
    if (full) return;
    const days = [...value.days, { ...NEW_DAY }];
    onChange({ ...value, days });
    // The new row's date field takes the focus.
    setTimeout(() => document.getElementById(fieldId(`event.days.${days.length - 1}.date`))?.focus(), 0);
  }

  function removeDay(index) {
    onChange({ ...value, days: value.days.filter((_, i) => i !== index) });
    // After the render, so a button that was off at the limit is on again.
    setTimeout(() => addButton.current?.focus(), 0);
  }

  return (
    <div className="stack">
      <p className="lead">Add the event details your attendees will see.</p>
      <TextField path="event.name" label="Event name" hint="For example, 2027 Local News Summit"
        enterKeyHint="next" autoCapitalize="words"
        value={value.name} onChange={set('name')} error={errors['event.name']} />
      <TextField path="event.shortName" label="Short name" hint="Used in email subjects. For example, News Summit"
        enterKeyHint="next" autoCapitalize="words"
        value={value.shortName} onChange={set('shortName')} error={errors['event.shortName']} />
      <TextField path="event.tagline" label="One-line description (optional)"
        enterKeyHint="next"
        value={value.tagline} onChange={set('tagline')} error={errors['event.tagline']} />
      <SelectField path="event.timezone" label="Time zone" hint="Use the time zone where the event takes place."
        value={value.timezone} options={zones} onChange={set('timezone')} error={errors['event.timezone']} />

      <section aria-labelledby="days-title" className="stack">
        <h2 id="days-title">Dates</h2>
        <GroupError path="event.days" error={errors['event.days']} />
        <ol className="days">
          {value.days.map((day, index) => (
            <DayRow key={index} day={day} index={index} errors={errors} onDay={onDay} onRemove={removeDay}
              canRemove={value.days.length > 1} />
          ))}
        </ol>
        <p>
          <button type="button" className="button" ref={addButton} onClick={addDay} disabled={full}
            aria-describedby={full ? 'days-full' : undefined}>Add a day</button>
        </p>
        {full ? <p className="muted" id="days-full">An event can have {MAX_DAYS} days or fewer.</p> : null}
      </section>

      <section aria-labelledby="venue-title" className="stack">
        <h2 id="venue-title">Venue (optional)</h2>
        <TextField path="event.venue.name" label="Venue name" value={value.venue.name}
          enterKeyHint="next" autoCapitalize="words"
          onChange={setVenue('name')} error={errors['event.venue.name']} />
        {answers.organization.address.trim() ? <p><button type="button" className="button"
          onClick={() => setVenue('address')(answers.organization.address)}>Use organization mailing address</button></p> : null}
        <TextField path="event.venue.address" label="Venue address" multiline
          autoComplete="section-venue street-address" autoCapitalize="words" value={value.venue.address}
          onChange={setVenue('address')} error={errors['event.venue.address']} />
      </section>
    </div>
  );
}
