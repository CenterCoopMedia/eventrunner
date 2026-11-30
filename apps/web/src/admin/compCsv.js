import { normalizeAttendee } from 'shared/ticketCommerce';
import { parseCsv, writeCsv } from '../lib/csv.js';

const columns = ['firstName', 'lastName', 'email', 'ticketType'];
export const COMP_CSV_BATCH = 50;
export const compCsvTemplate = writeCsv([columns]);

// ticketType names an active ticket type by its ID or name, or by ID alone
// as id:<ID>. A value that matches more than one ticket type is refused. A
// blank cell, or a file without the column, uses the ticket type chosen in
// the form.
export function readCompCsv(text, ticketTypes, defaultTypeId) {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((value) => value.trim());
  const expected = names.includes('ticketType') ? columns : columns.slice(0, 3);
  if (names.length !== expected.length || !expected.every((name) => names.includes(name))) {
    throw new Error('Use the template columns firstName, lastName, email, and ticketType.');
  }
  const types = ticketTypes.filter((type) => type.active);
  const typeFor = (value) => {
    const wanted = value.trim().toLowerCase();
    if (!wanted) return types.find((type) => type.id === defaultTypeId);
    const id = wanted.startsWith('id:') ? wanted.slice(3).trim() : null;
    // A type may be named like id:<ID>, so every reading of the value counts.
    const matches = ticketTypes.filter((type) => [type.id, type.name.trim()].some((value) => value.toLowerCase() === wanted)
      || (id !== null && type.id.toLowerCase() === id));
    return matches.length === 1 && matches[0].active ? matches[0] : null;
  };
  const entries = [];
  const errors = [];
  const seen = new Set();
  for (const [index, cells] of rows.entries()) {
    if (cells.every((cell) => !cell.trim())) continue;
    const row = index + 2;
    const fields = cells.length === names.length ? Object.fromEntries(names.map((name, column) => [name, cells[column]])) : null;
    const attendee = fields && normalizeAttendee({ firstName: fields.firstName, lastName: fields.lastName, email: fields.email });
    if (!attendee) {
      errors.push({ row, message: 'Enter a first name and a valid email. Last name is optional.' });
      continue;
    }
    const type = typeFor(fields.ticketType || '');
    if (!type) {
      errors.push({ row, message: fields.ticketType?.trim() ? 'Use the unique name of an active ticket type, or its ID written as id:ID.' : 'Choose a ticket type for this row or for the whole file.' });
      continue;
    }
    const key = JSON.stringify([type.id, attendee.email]);
    if (seen.has(key)) errors.push({ row, message: 'This email and ticket type appear earlier in the file.' });
    else {
      seen.add(key);
      entries.push({ row, ticketTypeId: type.id, attendee });
    }
  }
  if (!entries.length && !errors.length) throw new Error('Add at least one attendee row.');
  return { rows: entries, errors };
}

const RESULT_LABELS = { issued: 'Issued', existing: 'Already issued', failed: 'Not issued', unknown: 'Outcome unknown', unsent: 'Not sent' };

// A ticket type's name, with its ID when another type shares the name.
export function ticketTypeLabel(ticketTypes, id) {
  const type = ticketTypes.find((candidate) => candidate.id === id);
  if (!type) return id;
  const shared = ticketTypes.some((candidate) => candidate.id !== id && candidate.name.trim().toLowerCase() === type.name.trim().toLowerCase());
  return shared ? `${type.name} (${type.id})` : type.name;
}

export function compCsvResults(rows, results, ticketTypes) {
  const byRow = new Map(results.map((result) => [result.row, result]));
  return writeCsv([
    ['row', 'firstName', 'lastName', 'email', 'ticketType', 'result', 'orderId', 'message'],
    ...rows.map(({ row, ticketTypeId, attendee }) => {
      const result = byRow.get(row) || { status: 'unsent' };
      return [row, attendee.firstName, attendee.lastName, attendee.email, ticketTypeLabel(ticketTypes, ticketTypeId), RESULT_LABELS[result.status], result.orderId, result.message];
    }),
  ]);
}
