// The address attendees can write to about a custom badge (ADR 0011
// section 6). Resolved at run time from the live config/event `legal`
// block: the code-of-conduct contact when it is set, else the support
// address. Event settings save the two separately, so either may be empty;
// with both empty there is no address and the Features page warns staff.

/** @param {unknown} value */
function address(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * @param {{ conductEmail?: unknown, supportEmail?: unknown }|null|undefined} legal
 * @returns {string|null}
 */
export function badgeReportContact(legal) {
  if (!legal || typeof legal !== 'object') return null;
  return address(legal.conductEmail) ?? address(legal.supportEmail);
}
