import { useRef } from 'react';
import { TextField } from './formControls.jsx';
import { AddItemButton, RemoveItemButton, afterRender } from './listItemControls.jsx';
import { NEW_LINK } from '../newRows.js';

/** Links with a label and an address each, for a person or the organizer. */
export default function LinkRows({ of, at, links, onChange, errorFor, limit }) {
  const listRef = useRef(null);
  const addRef = useRef(null);
  const set = (index, patch) => onChange(links.map((link, i) => (i === index ? { ...link, ...patch } : link)));
  function add() {
    onChange([...links, NEW_LINK]);
    afterRender(() => listRef.current?.querySelector('li:last-child input')?.focus());
  }
  function remove(index) {
    onChange(links.filter((_, i) => i !== index));
    afterRender(() => (listRef.current?.querySelectorAll('[data-remove-link] button')[Math.min(index, links.length - 2)] ?? addRef.current)?.focus());
  }
  return (
    <div className="flex flex-col items-start gap-xs">
      {links.length ? (
        <ul ref={listRef} className="flex w-full flex-col gap-sm">
          {links.map((link, index) => (
            <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-xs sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
              <TextField label={`Link ${index + 1} label`} value={link.label} onChange={(label) => set(index, { label })} error={errorFor(`${at}[${index}].label`)} />
              <div className="max-sm:col-start-1">
                <TextField label={`Link ${index + 1} address`} inputMode="url" value={link.url} onChange={(url) => set(index, { url })} error={errorFor(`${at}[${index}].url`)} />
              </div>
              <span data-remove-link=""><RemoveItemButton name={`Remove link ${index + 1} of ${of}`} onClick={() => remove(index)} /></span>
            </li>
          ))}
        </ul>
      ) : null}
      {links.length < limit ? <AddItemButton ref={addRef} onClick={add}>Add a link</AddItemButton> : null}
    </div>
  );
}
