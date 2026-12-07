import '../plannerFields.css';
// The pitch form's option lists (ADR 0008 §2): the formats, lengths and
// tracks the public pitch stepper offers, and how many co-presenters one
// pitch may name. Operator-only, like the rest of the call. An empty list
// hides its field on the public form.
//
// Each list is built one choice at a time (AddOneListField). The check is
// shared/pitchForm validatePitchFormOptions, the same rule the server runs,
// so a refusal is shown here before the save, in the server's own words.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  MAX_CO_PRESENTERS, MAX_OPTIONS, readPitchFormOptions, validatePitchFormOptions,
} from 'shared/pitchForm';
import {
  AddOneListField, Notice, Panel, SaveStatus, SelectField,
} from './formControls.jsx';
import { usePitchSettingsForm } from '../pitchSettingsForms.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useSnapshotOrder } from '../adminWriteClock.js';

const OPTION_KEYS = ['formats', 'lengths', 'tracks', 'maxCoPresenters'];
const OPTION_LABELS = { formats: 'Formats', lengths: 'Lengths in minutes', tracks: 'Tracks', maxCoPresenters: 'Co-presenters per pitch' };

/**
 * An entry that is not a whole number stays in the list as NaN, so the shared
 * check names it instead of dropping it.
 */
const minutesOf = (list) => list.map((entry) => (/^\d+$/.test(entry) ? Number(entry) : Number.NaN));

function formOf(options) {
  return {
    formats: options.formats,
    lengths: options.lengths.map(String),
    tracks: options.tracks,
    maxCoPresenters: String(options.maxCoPresenters),
  };
}

const CO_PRESENTER_CHOICES = Array.from({ length: MAX_CO_PRESENTERS + 1 }, (_, n) => ({
  value: String(n),
  label: n === 0 ? 'None: one presenter per pitch' : `Up to ${n}`,
}));

/**
 * @param {{ settings: object|null, call: (name: string, body: object) => Promise<object> }} props
 *   `settings` is the live config/pitch_call document.
 */
export default function PitchFormOptions({ settings, call, control }) {
  const saved = readPitchFormOptions(settings);
  const savedKey = JSON.stringify(saved);
  const [form, setForm] = useState(() => formOf(saved));
  const edits = useRef({});
  // The option lists the form last loaded, kept while the snapshot moves on.
  const opened = useEditConflict();
  const acceptSnapshot = useSnapshotOrder();
  const adoptOpened = opened.adopt;
  useEffect(() => { adoptOpened(JSON.parse(savedKey)); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the values first shown
  const [baseline, setBaseline] = useState(savedKey);
  const [errors, setErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [serverError, setServerError] = useState(null);
  // Text typed into a list but not yet added (Enter or leaving the box adds
  // it) is unsaved too. The lists keep that text themselves, so it is read
  // from their boxes; Discard remounts them to clear it.
  const listsRef = useRef(null);
  const formRef = useRef(null);
  const [pending, setPending] = useState(0);
  const [listsKey, setListsKey] = useState(0);
  const measurePending = () => setPending([...(listsRef.current?.querySelectorAll('input') ?? [])].filter((input) => input.value.trim()).length);
  useEffect(measurePending, [form, listsKey]);

  // A save from another tab replaces the form only while this one is
  // unchanged. Only a new snapshot acts: this form's own save moves the
  // baseline to the server's merged result before the snapshot echoes it.
  const seenKey = useRef(savedKey);
  const stamp = settings?.formOptionsUpdatedAt;
  useLayoutEffect(() => {
    if (!acceptSnapshot(stamp)) return;
    if (savedKey === seenKey.current) return;
    seenKey.current = savedKey;
    if (savedKey === baseline) return;
    const untouched = JSON.stringify(form) === JSON.stringify(formOf(JSON.parse(baseline)));
    setBaseline(savedKey);
    if (!untouched) return;
    adoptOpened(JSON.parse(savedKey));
    setForm(formOf(JSON.parse(savedKey)));
    setErrors([]);
    setServerError(null);
    setResult('');
  }, [savedKey, stamp, baseline, form, adoptOpened, acceptSnapshot]);

  const edit = (field) => (value) => {
    edits.current[field] = (edits.current[field] ?? 0) + 1;
    setForm((current) => ({ ...current, [field]: value }));
    setErrors([]);
    setResult('');
  };

  // Saved through the page's save bar: resolves true once saved.
  async function save() {
    if (busy) return false;
    // Text still in a list's box counts as an unsaved change, so the save sends it too. The save
    // bar can start this save after another form's save, while the box still holds the text.
    const typed = Object.fromEntries([...(listsRef.current?.querySelectorAll('input[data-list]') ?? [])]
      .map((input) => [input.dataset.list, input.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)]));
    const withTyped = (field) => [...new Set([...form[field], ...(typed[field] ?? [])])];
    const formOptions = {
      formats: withTyped('formats'),
      lengths: minutesOf(withTyped('lengths')),
      tracks: withTyped('tracks'),
      maxCoPresenters: Number(form.maxCoPresenters),
    };
    const checked = validatePitchFormOptions(formOptions);
    if (!checked.ok) {
      const labels = { formats: 'Formats', lengths: 'Lengths in minutes', tracks: 'Tracks', maxCoPresenters: 'Co-presenters' };
      setErrors(checked.errors.map((message) => {
        const at = message.indexOf(':');
        const reason = message.slice(at + 1).trim();
        return `${labels[message.slice(0, at)] || 'Choices'}: ${reason.replace(/^./, (letter) => letter.toUpperCase())}`;
      }));
      return false;
    }
    const sentEdits = { ...edits.current };
    setBusy(true);
    setServerError(null);
    try {
      const response = await call('updatePitchFormOptions', { formOptions: checked.options, expected: opened.expected(OPTION_KEYS) });
      if (!acceptSnapshot(response.formOptionsUpdatedAt)) {
        setResult('Pitch form options saved.');
        return true;
      }
      // The transaction may keep another editor's changes to lists this
      // request left alone, even when their snapshot arrived before this
      // response. Its returned options are the saved state.
      const stored = readPitchFormOptions({ formOptions: response.formOptions ?? checked.options });
      const storedForm = formOf(stored);
      const unchanged = (field) => edits.current[field] === sentEdits[field];
      // Keep a change queued after submission. That field still compares
      // against what was sent, so a later save cannot silently replace a
      // concurrent value the form has never shown.
      opened.adopt(Object.fromEntries(OPTION_KEYS.map((field) => [
        field, unchanged(field) ? stored[field] : checked.options[field],
      ])));
      setBaseline(JSON.stringify(stored));
      setForm((current) => Object.fromEntries(OPTION_KEYS.map((field) => [
        field, unchanged(field) ? storedForm[field] : current[field],
      ])));
      // The boxes' text was sent, so they start empty again.
      setListsKey((key) => key + 1);
      setResult('Pitch form options saved.');
      return true;
    } catch (err) {
      if (opened.capture(err)) return false;
      setServerError(err);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const savedForm = formOf(JSON.parse(baseline));
  function loadLatest() {
    setBaseline(savedKey);
    setForm(formOf(saved));
    setListsKey((key) => key + 1);
    setErrors([]);
    setServerError(null);
    setResult('');
    opened.adopt(saved);
  }
  const changed = Object.keys(savedForm).filter((field) => JSON.stringify(form[field]) !== JSON.stringify(savedForm[field])).length;
  usePitchSettingsForm(control, 'options', {
    count: changed + pending, busy, save,
    discard: () => { setForm(savedForm); setListsKey((key) => key + 1); setErrors([]); setServerError(null); setResult(''); opened.adopt(JSON.parse(baseline)); },
    formRef,
  });

  return (
    <Panel title="Pitch form options" description={`The choices people pick from on the pitch form. Add each choice, up to ${MAX_OPTIONS} per list. A list with no choices hides its question.`}>
      <form ref={formRef} tabIndex={-1} aria-label="Pitch form options" onSubmit={(event) => { event.preventDefault(); save(); }} className="space-y-sm" noValidate>
        {errors.length ? <Notice tone="error" message={errors.join(' ')} /> : null}
        {serverError ? <Notice tone="error" message={serverError.message} /> : null}
        <EditConflictNotice
          conflict={opened.conflict}
          latest={{ ...saved, updatedAt: settings?.formOptionsUpdatedAt }}
          labels={OPTION_LABELS}
          busy={busy}
          onSaveMine={() => { opened.overrule(saved); save(); }}
          onDiscardMine={loadLatest}
        />
        {/* A list clears its box itself on Enter or on leaving it, even for a
            repeat it does not add, so the boxes are read again after that. */}
        <fieldset key={listsKey} ref={listsRef} onInput={measurePending}
          onKeyUp={() => setTimeout(measurePending, 0)} onBlur={() => setTimeout(measurePending, 0)} disabled={busy} className="planner-fields grid gap-sm md:grid-cols-3">
          <AddOneListField label="Formats" itemName="format" data-list="formats" items={form.formats} onChange={edit('formats')} hint="For example: Panel, Workshop, Lightning talk." />
          <AddOneListField label="Lengths in minutes" itemName="length" data-list="lengths" inputMode="numeric" items={form.lengths} onChange={edit('lengths')} hint="Whole minutes, for example 30 or 60." />
          <AddOneListField label="Tracks" itemName="track" data-list="tracks" items={form.tracks} onChange={edit('tracks')} hint="Add none if the event has no tracks." />
        </fieldset>
        {/* Held during a save, as the lists are, so the saved values cannot
            replace a choice made while the request runs. */}
        <SelectField label="Co-presenters per pitch" value={form.maxCoPresenters} onChange={edit('maxCoPresenters')} options={CO_PRESENTER_CHOICES} disabled={busy} hint="The person who pitches is always the lead presenter." />
        {result ? <SaveStatus message={result} /> : null}
      </form>
    </Panel>
  );
}
