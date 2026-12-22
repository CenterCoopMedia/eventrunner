'use strict';

/** The email designs an organizer can choose, stored as config/email.design (#2343). */
const EMAIL_DESIGNS = Object.freeze(['color', 'picture', 'ticket']);

/** @param {object} email config/email without its stamps */
function validateEmailDesign(email) {
  const errors = Object.keys(email).filter((key) => key !== 'design').map((key) => `${key}: is not an email design setting`);
  if (!EMAIL_DESIGNS.includes(email.design)) errors.push(`design: must be one of ${EMAIL_DESIGNS.join(', ')}`);
  return { ok: errors.length === 0, errors };
}

module.exports = { EMAIL_DESIGNS, validateEmailDesign };
