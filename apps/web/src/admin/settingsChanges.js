import { sameValue } from './editConflict.jsx';

function isMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compare the form's serialized values and send the stored value for each edit.
 * `lost` holds the changes of saves whose answer was lost. Each of its fields
 * is sent also when the form shows the earlier value again, because the server
 * may hold the other one.
 */
export function settingsChanges(before, after, stored, lost = null) {
  const changes = {};
  const expected = {};
  for (const [key, value] of Object.entries(after)) {
    const previous = before?.[key];
    const unsure = isMap(lost) && Object.hasOwn(lost, key);
    if (!unsure && JSON.stringify(value) === JSON.stringify(previous)) continue;
    const original = stored?.[key] ?? null;
    if (isMap(value) && isMap(previous) && (!unsure || isMap(lost[key]))) {
      const nested = settingsChanges(previous, value, original, lost?.[key]);
      if (Object.keys(nested.changes).length === 0) continue;
      changes[key] = nested.changes;
      // A teammate may clear a map that previously held this field.
      expected[key] = isMap(original) ? { ...nested.expected, $present: true } : nested.expected;
    } else {
      changes[key] = value;
      // An optional map being added starts from null. A removed map or an
      // edited list compares the entire stored value.
      expected[key] = original;
    }
  }
  return { changes, expected };
}

/** The stored values to expect after lost saves: what they sent, where the live settings show it. */
export function withLostSettings(stored, lost, live) {
  const next = { ...stored };
  for (const [key, value] of Object.entries(lost ?? {})) {
    if (isMap(value) && isMap(live?.[key])) next[key] = withLostSettings(stored?.[key], value, live[key]);
    else if (sameValue(value, live?.[key] ?? null)) next[key] = value;
  }
  return next;
}

/** The change that puts back what one settings save replaced: its sent and expected values, swapped. */
export function undoneSettings({ changes, expected }) {
  const back = { changes: {}, expected: {} };
  for (const [key, value] of Object.entries(changes)) {
    const previous = expected[key] ?? null;
    if (isMap(value) && isMap(previous)) {
      const nested = undoneSettings({ changes: value, expected: previous });
      back.changes[key] = nested.changes;
      back.expected[key] = { ...nested.expected, $present: true };
    } else {
      back.changes[key] = previous;
      back.expected[key] = value;
    }
  }
  return back;
}

/** Advance only the baseline for fields in a successful save. */
export function applySettingsChanges(stored, changes) {
  const next = { ...stored };
  for (const [key, value] of Object.entries(changes)) {
    next[key] = isMap(value) ? applySettingsChanges(stored?.[key], value) : value;
  }
  return next;
}

/** Use the admin API's readable field messages in inline settings notices. */
export function settingsConflict(error, labels = {}) {
  if (error?.code !== 'settings-conflict') return null;
  const fieldErrors = (error.fieldErrors ?? []).map((item) => labels[item.field]
    ? { ...item, message: `${labels[item.field]} changed since you opened these settings.` }
    : item);
  return {
    fieldErrors,
    message: fieldErrors.map((item) => item.message).join(' ') || error.message,
  };
}
