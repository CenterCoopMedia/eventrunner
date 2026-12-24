// Content screens keep server diagnostics out of the organizer's message;
// the words come from the shared mapping (admin/userMessage.js).
import { isUnconfirmedError } from '../lib/authedWrite.js';
import { describeError, reasonOf } from './userMessage.js';

/**
 * The server's own reason for a field that `named` lists, after the name
 * people know it by: "Content type: the hero already has its maximum of 5
 * blocks.", or for a row of a list, "Person 2: enter a name". The key counts
 * list rows from 0 in brackets (people[1].name), pictures from 1 (images.2.alt).
 */
function namedError({ field, message }, named) {
  const [, root, bracket, dotted] = /^(\w+)(?:\[(\d+)\]|\.(\d+))?/.exec(field ?? '') ?? [];
  if (!Object.hasOwn(named, root ?? '')) return null;
  const row = bracket ? Number(bracket) + 1 : dotted;
  return { field, message: `${named[root]}${row ? ` ${row}` : ''}: ${reasonOf({ field, message })}` };
}

/**
 * Each field the screen shows keeps the server's reason, so the words beside
 * it say what to change. `labels` names a field by its whole key; `named`
 * names a field or a list by the first part of its key.
 */
export function contentError(error, { labels = {}, named = {}, fallback } = {}) {
  if (error?.clientValidation) return error;
  // A lost answer may have saved the change (#1525); say how to check.
  if (isUnconfirmedError(error)) {
    return { code: 'unconfirmed', message: describeError(error, { serverText: false }).message, fieldErrors: [] };
  }
  if (error?.contentPublishResult) return { message: error.message, fieldErrors: [] };
  // The save already ran and its answer was lost (#1790): adminApi's plain
  // message keeps the form, and nothing was published.
  // A refused delete or publish of a record someone else changed says what is stored now (#2265).
  if (error?.code === 'already-done' || error?.code === 'stale-confirmation') return { code: error.code, message: error.message, fieldErrors: [] };
  // A picture that left the media library (#2622): only the server's reason says so.
  const removed = error?.code === 'media-unavailable';
  const fieldErrors = (error?.fieldErrors ?? []).map((item) => (labels[item.field]
    ? { field: item.field, message: `${labels[item.field]}: ${reasonOf(item)}` }
    : namedError(item, named))).filter(Boolean);
  const { message, report } = describeError(error, { serverText: false, fallback: removed && error.fieldErrors?.[0] ? reasonOf(error.fieldErrors[0]) : fallback, action: 'saved', what: 'the change' });
  // The status stays so ServerErrorSummary can tell a refusal from a 5xx.
  const status = typeof error?.status === 'number' ? { status: error.status } : {};
  return { message, fieldErrors, ...status, ...(report ? { report } : {}) };
}

/** The error with each field that `labels` lists named as the form names it. */
export function withFieldNames(error, labels) {
  return {
    ...error,
    message: error.message,
    fieldErrors: (error.fieldErrors ?? []).map((item) => (labels[item.field] ? { ...item, message: `${labels[item.field]}: ${reasonOf(item)}` } : item)),
  };
}

/**
 * True for a refusal (4xx) that names fields: nothing was stored, so the
 * page's own list of fields can replace it. A 5xx or a lost answer may have
 * stored the change, and its notice stays. So does a lost answer that ends
 * in a 4xx, such as a retry that met its own request (409).
 */
export function isFieldRefusal(error) {
  return error?.status >= 400 && error.status < 500 && error.fieldErrors?.length > 0 && !isUnconfirmedError(error);
}
