import { isFieldRefusal } from '../contentError.js';
import { reasonOf, userMessage } from '../userMessage.js';

/** Email and announcement screens show the shared words, never the server's own text. */
export function communicationsError(error, fallback) {
  return userMessage(error, { serverText: false, fallback });
}

/** Said with a schedule preview of settings that are not saved (issue #2012). */
export const UNSAVED_PREVIEW = 'These settings are not saved yet. The preview shows them as they are in the form. Save them, then preview again to turn reminders on.';

/**
 * The settings a schedule refusal names, each with the server's reason, or
 * null when it names none that the form shows.
 */
export function scheduleProblems(error, fields) {
  if (!isFieldRefusal(error)) return null;
  const named = error.fieldErrors.filter(({ field }) => fields.includes(field));
  return named.length > 0 ? Object.fromEntries(named.map((item) => [item.field, reasonOf(item)])) : null;
}

/** What a refused schedule request was doing, for the list of marked fields. */
export const SCHEDULE_ACTIONS = { save: 'saving', preview: 'previewing', approve: 'approving' };

/**
 * A reminder schedule refusal. A `not-ready` reason names what the
 * organizer sets ("The event has no time zone. Set it in Event settings."),
 * so it is shown as written. A reason in the API's "field: Message" form,
 * and any other failure, gets the screen's sentence for that action.
 */
export function scheduleError(error, kind) {
  const text = typeof error?.message === 'string' ? error.message.trim() : '';
  if (error?.code === 'not-ready' && text && !/^[\w.]+: /.test(text)) return text;
  return communicationsError(error, kind === 'preview'
    ? 'The preview could not be prepared. Nothing was saved or sent. Try again.'
    : 'The schedule could not be updated. Check the settings and preview again.');
}
