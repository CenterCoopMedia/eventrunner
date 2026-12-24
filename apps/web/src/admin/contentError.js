// Content screens keep server diagnostics out of the organizer's message;
// the words come from the shared mapping (admin/userMessage.js).
import { isUnconfirmedError } from '../lib/authedWrite.js';
import { describeError } from './userMessage.js';

export function contentError(error, { labels = {}, fallback } = {}) {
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
  const fieldErrors = (error?.fieldErrors ?? []).filter((item) => labels[item.field]).map((item) => ({
    field: item.field,
    message: `Check ${labels[item.field].toLowerCase()} and try again.`,
  }));
  const { message, report } = describeError(error, { serverText: false, fallback, action: 'saved', what: 'the change' });
  // The status stays so ServerErrorSummary can tell a refusal from a 5xx.
  const status = typeof error?.status === 'number' ? { status: error.status } : {};
  return { message, fieldErrors, ...status, ...(report ? { report } : {}) };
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
