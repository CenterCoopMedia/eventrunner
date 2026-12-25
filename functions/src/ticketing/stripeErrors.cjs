'use strict';

/** Only Stripe's diagnostic identifiers; never its message, request or body. */
function stripeErrorDetails(error) {
  const details = {};
  for (const key of ['type', 'code']) {
    if (typeof error?.[key] === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(error[key])) details[key] = error[key];
  }
  if (Number.isInteger(error?.statusCode)) details.statusCode = error.statusCode;
  if (typeof error?.requestId === 'string' && /^req_[A-Za-z0-9]{1,100}$/.test(error.requestId)) details.requestId = error.requestId;
  return details;
}

/**
 * A Stripe error that is a final refusal of this request, not a lost answer.
 * Another request can hold or have used the same idempotency key (409, or an
 * idempotency error), so that answer says nothing about what exists.
 */
function isRefusal(err) {
  const status = Number(err?.statusCode);
  if ([408, 409, 429].includes(status) || err?.type === 'StripeIdempotencyError') return false;
  if (err?.type === 'StripeInvalidRequestError' || err?.type === 'StripeCardError' || err?.type === 'StripePermissionError') return true;
  return Number.isInteger(status) && status >= 400 && status < 500;
}

module.exports = { stripeErrorDetails, isRefusal };
