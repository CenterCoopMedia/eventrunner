// Error codes and stored field names stay available to the form, but the
// visible message uses the same language as the controls. The words come
// from the shared mapping (admin/userMessage.js); this file only renames
// the server's field keys.
import { describeError, reasonOf } from './userMessage.js';

function fieldWords(text) {
  return text
    .replace(/must be a non-empty string/gi, 'Enter a value.')
    .replace(/must be (?:a )?string/gi, 'Enter text.')
    .replace(/must be (?:an? )?(?:integer|number)/gi, 'Enter a number.')
    .replace(/\bSlug:/g, 'Page link:')
    .replace(/\bDay id:/g, 'Day:')
    .replace(/\bParent id:/g, 'Part of:')
    .replace(/\b(?:storagePath|headshotPath|logoPath)\b/g, 'File')
    .replace(/\b(?:firstName|lastName|jobTitle|startTime|endTime|lengthMinutes|materialsNotNeeded|audienceLevel|accessNeeds)\b/g,
      (key) => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
}

/** The organizer's words for a planner error or its message text. */
export function plannerMessage(errorOrMessage) {
  return fieldWords(describeError(errorOrMessage).message);
}

/** A refusal for a screen with no field to mark: the reasons alone, without the field keys. */
export function refusalWords(error) {
  const segments = error?.fieldErrors ?? [];
  if (!segments.some((segment) => segment.field)) return plannerMessage(error?.message);
  return segments.map((segment) => plannerMessage(reasonOf(segment))).join(' ');
}

export function plannerError(error) {
  const { message, report } = describeError(error);
  return {
    ...error,
    message: fieldWords(message),
    ...(report ? { report } : {}),
    ...(error?.fieldErrors ? { fieldErrors: error.fieldErrors.map((entry) => ({ ...entry, message: plannerMessage(entry.message) })) } : {}),
  };
}
