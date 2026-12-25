// A small, dependency-free CSV parser for the ticketing import flow (issue
// #31). No library is pulled in for this — the format this needs to handle
// is RFC 4180 plus the two things every real export actually does (quoted
// fields containing commas/newlines, and doubled-quote escaping), and a
// hand-rolled parser here is a few dozen lines versus a dependency for one
// screen. Same "no library, plain code" call formControls.jsx makes for the
// admin forms.
//
// Row shape: an array of arrays, header row included — the caller decides
// which row is the header (ticketingImport.js) and turns the rest into
// `{ [header]: value }` objects for the column-mapping UI.

/**
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let closedQuote = false;
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const endField = () => {
    row.push(field);
    field = '';
    closedQuote = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      if (field || closedQuote) throw new SyntaxError('CSV quotes must enclose the whole field.');
      inQuotes = true;
    } else if (c === delimiter) {
      endField();
    } else if (c === '\n') {
      endRow();
    } else {
      if (closedQuote) throw new SyntaxError('CSV quoted fields must end at a comma or line break.');
      field += c;
    }
  }
  // A trailing newline leaves nothing to flush; anything else (including a
  // file with no trailing newline) is one more row/field to close out.
  if (inQuotes) throw new SyntaxError('CSV has an unclosed quoted field.');
  if (field.length > 0 || row.length > 0 || closedQuote) endRow();

  return rows;
}

/**
 * The text of a CSV file a person chose. `note` asks for a check when letters
 * can be wrong. A file that is not strict UTF-8 but holds a UTF-8 letter above
 * ASCII is UTF-8 with a damaged letter. Any other file is read as Windows-1252,
 * which Excel on Windows writes for its plain CSV type. That is a guess,
 * because Excel on a Mac uses a third encoding.
 *
 * @param {Blob} file
 * @returns {Promise<{ text: string, note: string }>}
 */
export async function readCsvText(file) {
  const bytes = await file.arrayBuffer();
  let text;
  let windows = false;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // The byte order mark stays, because it also shows that the file is UTF-8. parseCsv drops it.
    text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    windows = !/[\u0080-\uFFFC]/.test(text);
    if (windows) text = new TextDecoder('windows-1252').decode(bytes);
  }
  // A zero byte is UTF-16. Windows-1252 does not use the other five.
  if (text.includes('\0') || (windows && /[\u0081\u008D\u008F\u0090\u009D]/.test(text))) {
    throw new SyntaxError('Some letters in this file cannot be read. In your spreadsheet, save the file as CSV UTF-8 and choose it again.');
  }
  let note = '';
  if (windows) note = 'This file was not saved as CSV UTF-8. Check the names with accents. If they are wrong, save the file as CSV UTF-8 and choose it again.';
  else if (text.includes('\uFFFD')) note = 'Some letters in this file are damaged and show as \uFFFD. Look for that sign. To correct them, change the file and choose it again.';
  return { text, note };
}

/** The mark between cells: a spreadsheet set to Spanish or German writes ";", and some exports write tabs. */
function delimiterOf(text) {
  // A mark or a line break inside quotes belongs to the cell.
  const lines = String(text ?? '').replace(/"[^"]*"/g, '').split(/\r?\n/, 10);
  const score = (mark) => {
    let used = 0;
    let run = 0;
    let longest = 0;
    let before = 0;
    for (const line of lines.filter((each) => each.trim())) {
      const marks = line.split(mark).length - 1;
      if (marks) used += 1;
      run = marks && marks === before ? run + 1 : Math.min(marks, 1);
      longest = Math.max(longest, run);
      before = marks;
    }
    // On a tie, the mark that makes the most rows of one width in a row wins.
    return used * 100 + longest;
  };
  return [',', ';', '\t'].reduce((best, mark) => (score(mark) > score(best) ? mark : best));
}

const filledCells = (cells) => cells.filter((cell) => cell.trim() !== '').length;

/**
 * Parse a CSV file's text into headers + row objects keyed by the header.
 * Blank rows are dropped, and so is a title above the column names: a first
 * row with one filled cell when a later row has more. An unnamed numbering
 * column beside one named column is a header, not a title.
 *
 * @param {string} text
 * @returns {{ headers: string[], rows: Record<string,string>[] }}
 */
export function parseCsvFile(text) {
  const table = parseCsv(text, delimiterOf(text)).filter((cells) => filledCells(cells) > 0);
  if (table.length === 0) return { headers: [], rows: [] };
  const top = table.findIndex((cells) =>
    filledCells(cells) > 1 || (cells.length === 2 && !cells[0].trim()));
  const [headerRow, ...rest] = table.slice(Math.max(top, 0));
  const headers = headerRow.map((h) => h.trim());
  const rows = rest
    .map((cells) => Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ''])));
  return { headers, rows };
}

/**
 * Write rows as CSV for a spreadsheet. Every cell is quoted, and a cell a
 * spreadsheet would read as a formula gets a leading apostrophe.
 *
 * @param {unknown[][]} rows
 * @returns {string}
 */
export function writeCsv(rows) {
  const cell = (value) => {
    const text = String(value ?? '');
    const safe = /^[\t\r\n]|^\s*[=+\-@]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
