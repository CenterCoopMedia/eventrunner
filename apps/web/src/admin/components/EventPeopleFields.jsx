import { useId, useRef } from 'react';
import { SMALL_EVENT_LIMITS } from 'shared/smallEvent';
import { TextAreaField, TextField } from './formControls.jsx';
import { AddItemButton, RemoveItemButton, afterRender } from './listItemControls.jsx';
import { panelSectionTitleClass } from './DraftRecordPanel.jsx';
import ImagePicker from './media/ImagePicker.jsx';
import LinkRows from './LinkRows.jsx';

const NEW_PERSON = { name: '', role: '', organization: '', bio: '', photo: '', links: [] };

/** The people who lead a small event. They need no speaker record. */
export default function EventPeopleFields({ people, onChange, errorFor }) {
  const headingId = useId();
  const listRef = useRef(null);
  const addRef = useRef(null);
  const set = (index, patch) => onChange(people.map((person, i) => (i === index ? { ...person, ...patch } : person)));
  function add() {
    onChange([...people, NEW_PERSON]);
    afterRender(() => listRef.current?.lastElementChild?.querySelector('input')?.focus());
  }
  function remove(index) {
    onChange(people.filter((_, i) => i !== index));
    afterRender(() => (listRef.current?.querySelectorAll('[data-remove-person] button')[Math.min(index, people.length - 2)] ?? addRef.current)?.focus());
  }
  return (
    <section aria-labelledby={headingId} className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id={headingId} className={panelSectionTitleClass}>People</h3>
      {people.length ? (
        <ol ref={listRef} className="flex w-full flex-col gap-lg">
          {people.map((person, index) => {
            const at = `people[${index}]`;
            const who = person.name.trim() || `person ${index + 1}`;
            const field = (key) => ({ value: person[key], onChange: (value) => set(index, { [key]: value }), error: errorFor(`${at}.${key}`) });
            return (
              <li key={index} className="flex flex-col gap-sm">
                <div className="flex items-end gap-xs">
                  <div className="min-w-0 flex-1"><TextField label="Name" autoCapitalize="words" {...field('name')} required /></div>
                  <span data-remove-person=""><RemoveItemButton name={`Remove ${who}`} onClick={() => remove(index)} /></span>
                </div>
                <TextField label="Role" autoCapitalize="words" hint="Shown under the name, before the organization. For example, Instructor or Data editor." {...field('role')} />
                <TextField label="Organization" autoCapitalize="words" {...field('organization')} />
                <TextAreaField label="Bio" rows={3} {...field('bio')} />
                <ImagePicker label="Photo" {...field('photo')} />
                <LinkRows of={who} at={`${at}.links`} links={person.links} onChange={(links) => set(index, { links })} errorFor={errorFor} limit={SMALL_EVENT_LIMITS.links} />
              </li>
            );
          })}
        </ol>
      ) : null}
      {people.length < SMALL_EVENT_LIMITS.people ? <AddItemButton ref={addRef} onClick={add}>Add a person</AddItemButton> : null}
    </section>
  );
}
