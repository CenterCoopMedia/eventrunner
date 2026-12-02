// Content screens keep server diagnostics out of the organizer's message.
import { UNCONFIRMED_MESSAGE, isUnconfirmedError } from '../lib/authedWrite.js';
export function contentError(error, { labels = {}, fallback = 'The change could not be saved. Try again.' } = {}) {
  if (error?.clientValidation) return error;
  // A lost answer may have saved the change (#1525); say how to check.
  if (isUnconfirmedError(error)) return { code: 'unconfirmed', message: UNCONFIRMED_MESSAGE, fieldErrors: [] };
  if (error?.contentPublishResult) return { message: error.message, fieldErrors: [] };
  const recovery = {
    unauthenticated: 'Your session has expired. Sign in again.',
    'permission-denied': 'You do not have access to make this change. Ask an event admin for help.',
    forbidden: 'You do not have access to make this change. Ask an event admin for help.',
    'request-id-in-use': 'Check Recent publishes for the status of this publish.',
  };
  const fieldErrors = (error?.fieldErrors ?? []).filter((item) => labels[item.field]).map((item) => ({
    field: item.field,
    message: `Check ${labels[item.field].toLowerCase()} and try again.`,
  }));
  return {
    message: recovery[error?.code] ?? fallback,
    fieldErrors,
  };
}
