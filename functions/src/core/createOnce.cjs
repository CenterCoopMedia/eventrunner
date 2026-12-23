'use strict';

/**
 * One new record per form, however often it is sent (#1790). The form makes
 * the record's id (`createId`, apps/web/src/lib/useCreateOnce.js) and keeps
 * it until the server confirms the save. shared/idempotency covers the
 * retries of one press; this covers a second press after the first one's
 * answer was lost.
 *
 * Read the record at that id in the transaction that creates it. When it is
 * there, pass it to `requireFirstCreate` and answer with it; write nothing.
 */

const CREATE_ID_RE = /^[a-f0-9]{32}$/;

class AlreadyCreatedError extends Error {
  constructor() {
    super('This was already added, and what is saved now is different from this form. Nothing was changed. Look for it in the list and edit it there.');
    this.name = 'AlreadyCreatedError';
    this.status = 409;
    this.code = 'already-created';
  }
}

/**
 * The same text is on the site already (#2412): typed again after a reload,
 * or posted by two people at once. Neither carries the other's `createId`, so
 * the caller compares the text in the transaction that creates the record.
 */
class AlreadyPostedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyPostedError';
    this.status = 409;
    this.code = 'already-posted';
  }
}

/** False for an id that is not one a form makes. An older tab sends none. */
function isCreateId(value) {
  return value === undefined || (typeof value === 'string' && CREATE_ID_RE.test(value));
}

/**
 * Refuse a repeat unless every field of `sent` equals the stored one: a form
 * changed after its first press must not be told that the change is saved.
 */
function requireFirstCreate(sent, stored) {
  if (Object.keys(sent).every((key) => sent[key] === (stored[key] ?? null))) return;
  throw new AlreadyCreatedError();
}

module.exports = { AlreadyCreatedError, AlreadyPostedError, isCreateId, requireFirstCreate };
