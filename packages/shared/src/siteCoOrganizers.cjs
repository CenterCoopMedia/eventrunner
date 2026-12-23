'use strict';

/**
 * The co-organizers a conference's settings list (#2389). A site that runs
 * small events credits them on each event instead (#2388), so a list left in
 * its settings from before it turned small events on is not used. It has no
 * imports, so the site shell can read it without loading the small-event checks.
 *
 * @param {{ event?: object|null, features?: object|null }} config
 * @returns {Array<{ name: string, website?: string|null, logo?: string|null }>}
 */
function siteCoOrganizers(config) {
  if (config?.features?.events === true) return [];
  const list = config?.event?.coOrganizers;
  return Array.isArray(list) ? list : [];
}

module.exports = { siteCoOrganizers };
