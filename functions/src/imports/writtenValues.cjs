'use strict';

/**
 * Names, days and times as people write them in a spreadsheet, for the record
 * import. Each reader answers only when the text has one meaning for this
 * event, so a guess never lands in the schedule without a word in the preview.
 */

const plain = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Text as a key: case, accents and spacing do not make two records of one. */
const textKey = (text) => plain(text).replace(/\s+/g, ' ');

// "Rivera, PhD" is one person with a degree, not "PhD Rivera".
const NAME_SUFFIX_RE = /^(?:jr|sr|ii|iii|iv|ph\.?d|m\.?d|ed\.?d|j\.?d|esq|m\.?b\.?a|m\.?f\.?a|m\.?a|m\.?s|m\.?s\.?w|r\.?n|c\.?p\.?a)\.?$/i;
// Other degrees after a full name: "Jane Doe, MPH", "Jane Doe, PharmD". In a sheet all in capitals that says nothing.
const DEGREE_RE = /^(?:[A-Z]{2,6}|[A-Z]{2,4}-[A-Z]{2,4}|[A-Z][A-Za-z]*D|[BM](?:Sc|Ed|Phil|Div|Arch|Eng|Tech|Res|Litt|Stat)|(?:Ed|Th|St)M|DrPH|D(?:Phil|Sc|Eng|Min))$/;
// After a surname alone, "J.D." and "Ma" are a person: "Salinger, J.D.", "Chen, Ma". Two dotted
// letters are initials after a longer surname too, unless they are a degree people write.
const DOTTED_DEGREE_RE = /^(?:B\.\s*[AS]|M\.\s*[ADS]|[JE]\.\s*D|R\.\s*N|D\.\s*O)\.?$/;
const INITIALS_RE = /^(?:[A-Z]\.\s*)+[A-Z]?$/;
const isGivenName = (text, before) => (/\s/.test(before) ? /^[A-Z]\.\s*[A-Z]\.?$/.test(text) && !DOTTED_DEGREE_RE.test(text)
  : INITIALS_RE.test(text) || /^M[ads]$/.test(text));
const isSuffix = (text, before) => !isGivenName(text, before) && (NAME_SUFFIX_RE.test(text.replace(/\.\s+/g, '.'))
  || (/\S\s+\S/.test(before) && before !== before.toUpperCase() && DEGREE_RE.test(text.replace(/\./g, ''))));

// "Dr. Ada Lovelace" keeps the title with the first name, and is the same person without it.
const NAME_TITLE_RE = /^(?:(?:dr|dra|prof|mr|mrs|ms|sr|sra)\.?\s+)+(?=\S)/i;
const withoutTitle = (name) => String(name ?? '').trim().replace(NAME_TITLE_RE, '');

/** "Ada Lovelace" or "Lovelace, Ada" as a first name and the rest. */
function splitName(name) {
  const text = String(name ?? '').trim();
  const degree = text.match(/^([^,]+,[^,]+),\s*([^,]+)$/);
  if (degree && isSuffix(degree[2].trim(), degree[1])) {
    const person = splitName(degree[1]);
    return { ...person, lastName: `${person.lastName}, ${degree[2].trim()}` };
  }
  const comma = text.match(/^([^,]+),\s*([^,]+)$/);
  if (comma && !isSuffix(comma[2].trim(), comma[1].trim())) return { firstName: comma[2].trim(), lastName: comma[1].trim() };
  const bare = withoutTitle(text);
  const [firstName = '', ...rest] = bare.split(/\s+/);
  // "Dr. Lovelace" is a title and a last name.
  if (rest.length === 0 && bare !== text) return { firstName: text.slice(0, text.length - bare.length).trim(), lastName: bare };
  return { firstName: text.slice(0, text.length - bare.length) + firstName, lastName: rest.join(' ') };
}

const WEEKDAYS = [
  ['sunday', 'sun', 'domingo'], ['monday', 'mon', 'lunes'], ['tuesday', 'tue', 'tues', 'martes'],
  ['wednesday', 'wed', 'miercoles'], ['thursday', 'thu', 'thur', 'thurs', 'jueves'],
  ['friday', 'fri', 'viernes'], ['saturday', 'sat', 'sabado'],
];
const MONTHS = [
  ['january', 'jan', 'enero'], ['february', 'feb', 'febrero'], ['march', 'mar', 'marzo'], ['april', 'apr', 'abril'],
  ['may', 'mayo'], ['june', 'jun', 'junio'], ['july', 'jul', 'julio'], ['august', 'aug', 'agosto'],
  ['september', 'sep', 'sept', 'septiembre'], ['october', 'oct', 'octubre'], ['november', 'nov', 'noviembre'],
  ['december', 'dec', 'diciembre'],
];
const FILLER = new Set(['de', 'del', 'of', 'the']);
const fullYear = (text) => (text.length === 2 ? 2000 + Number(text) : Number(text));

/** What a written date says: each reading is a set of parts a day must have. */
function dateReadings(raw) {
  const text = plain(raw).replace(/\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?$/, '');
  const numeric = text.match(/^(?:([a-z]+)[\s,.]+)?(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?$/);
  if (numeric) {
    const [, word, a, b, year] = numeric;
    const weekday = word ? WEEKDAYS.findIndex((names) => names.includes(word)) : null;
    if (weekday === -1) return [];
    const rest = { ...(weekday === null ? {} : { weekday }), ...(year ? { year: fullYear(year) } : {}) };
    // Month first or day first: the event's own days decide.
    return [{ ...rest, month: Number(a), date: Number(b) }, { ...rest, month: Number(b), date: Number(a) }];
  }
  const parts = {};
  for (const token of text.replace(/[,.]/g, ' ').split(/\s+/).filter((word) => word && !FILLER.has(word))) {
    const weekday = WEEKDAYS.findIndex((names) => names.includes(token));
    const month = MONTHS.findIndex((names) => names.includes(token));
    const date = token.match(/^(\d{1,2})(?:st|nd|rd|th)?$/);
    if (weekday !== -1 && parts.weekday === undefined) parts.weekday = weekday;
    else if (month !== -1 && parts.month === undefined) parts.month = month + 1;
    else if (date && parts.date === undefined) parts.date = Number(date[1]);
    else if (/^\d{4}$/.test(token) && parts.year === undefined) parts.year = Number(token);
    else return [];
  }
  const names = parts.month !== undefined && parts.date !== undefined;
  return names || (parts.weekday !== undefined && parts.month === undefined) ? [parts] : [];
}

/** The event days a written date can mean ("Thursday", "May 13", "5/13/2027"). */
function daysNamed(raw, days) {
  const readings = dateReadings(raw);
  return days.filter((day) => {
    const at = new Date(`${day.date}T00:00:00Z`);
    if (Number.isNaN(at.getTime())) return false;
    const has = { weekday: at.getUTCDay(), month: at.getUTCMonth() + 1, date: at.getUTCDate(), year: at.getUTCFullYear() };
    return readings.some((parts) => Object.entries(parts).every(([part, value]) => has[part] === value));
  });
}

/** "9:00 AM - 9:45 AM" as its two ends, or null when it is not two times. */
function splitTimeRange(raw) {
  const ends = String(raw ?? '').split(/\s*(?:-|\u2013|\u2014|\bto\b|\buntil\b)\s*/i);
  if (ends.length !== 2 || !ends.every((end) => /^\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s*m\.?)?$/i.test(end.trim()))) return null;
  const [start, end] = ends.map((text) => text.trim().replace(/^\d{1,2}$/, '$&:00'));
  const half = end.match(/[ap]\.?\s*m\.?$/i);
  // "9 - 9:45 AM" and "11 - 1 PM": one mark for both, unless the start would then come after the end.
  // An hour past 12 is a 24-hour time, which takes no mark. So is a leading zero that a one-digit end does not have.
  const padded = /^0/.test(start) && /^[1-9](?!\d)/.test(end);
  if (half && !padded && !/^1[3-9]|^2\d|[ap]\.?\s*m\.?$/i.test(start)) {
    const hour = (text) => Number(text.match(/^\d{1,2}/)[0]) % 12;
    const later = hour(start) > hour(end);
    const mark = later ? (/^p/i.test(half[0]) ? 'AM' : 'PM') : half[0];
    return { start: `${start} ${mark}`, end };
  }
  return { start, end };
}

module.exports = { daysNamed, splitName, splitTimeRange, textKey, withoutTitle };
