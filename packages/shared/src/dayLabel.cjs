'use strict';

/**
 * A day's name for a reader. "Day 1" is the name setup gives a day, so it
 * reads "Día 1" in Spanish. A name the organizer typed stays as typed.
 */
function dayLabel(label, language) {
  if (typeof label !== 'string') return '';
  return language === 'es' ? label.replace(/^\s*Day (\d+)\s*$/, 'Día $1') : label;
}

module.exports = { dayLabel };
