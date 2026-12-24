// DefaultAvatarPicker — the neutral stand-ins a person may choose instead
// of uploading anything (issue #175).
//
// A RADIO GROUP, because "which of these six" is one choice from a fixed
// set, and a radio group is the control the keyboard already drives: arrow
// keys move within the group, tab reaches it and leaves it. A choice shows
// its picture; its name, which only counts the pictures, is for a screen
// reader, so the picture has no alternative text of its own.
//
// A chosen default is stored as a reserved `default-avatars/<file>` path —
// no upload, no storage object (lib/mediaSource.js). "None" is in the
// group, because a control that can only add is half a control.
import { defaultAvatarUrl } from '../../lib/mediaSource.js';
import { DEFAULT_AVATARS } from '../../lib/mediaUpload.js';
import { Radio } from '../forms/Choice.jsx';

/**
 * @param {{
 *   value: string,             // the current photoPath, whatever kind it is
 *   onChange: (path: string) => void,
 *   namePrefix: string,        // unique per field: 'profile' | 'speaker'
 *   tone?: 'public' | 'admin',
 *   text?: (english: string, spanish: string) => string, // English by default
 * }} props
 */
export default function DefaultAvatarPicker({ value, onChange, namePrefix, tone = 'public', text = (english) => english }) {
  const selected = DEFAULT_AVATARS.some((avatar) => avatar.path === value) ? value : 'none';
  const legendClass = tone === 'admin'
    ? 'font-admin-ui text-admin-sm font-semibold text-admin-ink'
    : 'font-data text-caption font-semibold text-text-primary';
  return (
    <fieldset className="mt-sm">
      <legend className={legendClass}>
        {text('Or pick a neutral avatar', 'O elige un avatar neutro')}
      </legend>
      <div className="mt-xs grid grid-cols-[repeat(auto-fill,6rem)] gap-xs">
        <div className="col-span-full">
          <Radio
            name={`${namePrefix}-default-avatar`}
            value="none"
            label={text('None', 'Ninguno')}
            tone={tone}
            checked={selected === 'none'}
            onChange={() => onChange('')}
          />
        </div>
        {DEFAULT_AVATARS.map((avatar) => (
          <Radio
            key={avatar.path}
            className="!items-center"
            name={`${namePrefix}-default-avatar`}
            value={avatar.path}
            label={
              <>
                <img src={defaultAvatarUrl(avatar.path)} alt="" width="48" height="48" className="h-12 w-12 max-w-none rounded-brand" />
                <span className="sr-only">{text(avatar.label, `Avatar ${avatar.label.slice(-2)}`)}</span>
              </>
            }
            tone={tone}
            checked={selected === avatar.path}
            onChange={() => onChange(avatar.path)}
          />
        ))}
      </div>
    </fieldset>
  );
}
