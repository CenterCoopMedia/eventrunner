import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvFile, readCsvText } from './csv.js';

describe('parseCsv', () => {
  it('splits a plain comma-separated file into rows of cells', () => {
    expect(parseCsv('a,b,c\n1,2,3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
  });

  it('handles a quoted field containing a comma', () => {
    expect(parseCsv('name,note\n"Doe, Jane",hi')).toEqual([
      ['name', 'note'],
      ['Doe, Jane', 'hi'],
    ]);
  });

  it('handles a doubled quote as an escaped quote', () => {
    expect(parseCsv('note\n"she said ""hi"""')).toEqual([['note'], ['she said "hi"']]);
  });

  it('handles a quoted field containing a newline', () => {
    expect(parseCsv('note\n"line one\nline two"')).toEqual([['note'], ['line one\nline two']]);
  });

  it('tolerates CRLF line endings', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('does not emit a phantom trailing row for a trailing newline', () => {
    expect(parseCsv('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('keeps a final empty quoted field and accepts a BOM before quoted headers', () => {
    expect(parseCsv('""')).toEqual([['']]);
    expect(parseCsv('\uFEFF"a",b\n1,""')).toEqual([['a', 'b'], ['1', '']]);
  });

  it('refuses malformed quotes instead of merging or shifting source data', () => {
    expect(() => parseCsv('a,b\n1,"unfinished\n2,next')).toThrow(/unclosed quoted field/);
    expect(() => parseCsv('a,b\n1,"closed"tail')).toThrow(/must end at a comma or line break/);
    expect(() => parseCsv('a,b\n1,un"quoted"')).toThrow(/enclose the whole field/);
  });
});

describe('parseCsvFile', () => {
  it('turns the header row into keys and drops blank trailing rows', () => {
    const { headers, rows } = parseCsvFile('Email,Order ID\na@example.com,ord-1\n\n');
    expect(headers).toEqual(['Email', 'Order ID']);
    expect(rows).toEqual([{ Email: 'a@example.com', 'Order ID': 'ord-1' }]);
  });

  it('returns an empty shape for an empty file', () => {
    expect(parseCsvFile('')).toEqual({ headers: [], rows: [] });
  });

  it('pads a short row with empty strings for missing trailing columns', () => {
    const { rows } = parseCsvFile('Email,Order ID,Name\na@example.com,ord-1');
    expect(rows).toEqual([{ Email: 'a@example.com', 'Order ID': 'ord-1', Name: '' }]);
  });

  it('skips a title above the column names, and reads a sheet saved with semicolons or tabs', () => {
    const rows = [{ Name: 'Ada', Org: 'Press, Inc' }];
    expect(parseCsvFile('Speaker list (draft 3),\n,\nName,Org\nAda,"Press, Inc"\n').rows).toEqual(rows);
    expect(parseCsvFile('Name;Org\nAda;Press, Inc\n').rows).toEqual(rows);
    expect(parseCsvFile('Name\tOrg\nAda\tPress, Inc\n').rows).toEqual(rows);
    expect(parseCsvFile('Speakers, 2026\nName;Org\nAda;Press, Inc\n').rows).toEqual(rows);
    expect(parseCsvFile(',Name\n1,Ada\n').rows).toEqual([{ '': '1', Name: 'Ada' }]);
    expect(parseCsvFile('Email\na@example.com\n').headers).toEqual(['Email']);
    expect(parseCsvFile('Name,Bio\nAda,"a;b\nc;d\ne;f\ng;h"\n').rows).toEqual([{ Name: 'Ada', Bio: 'a;b\nc;d\ne;f\ng;h' }]);
  });
});

describe('readCsvText', () => {
  const read = (bytes) => readCsvText({ arrayBuffer: async () => Uint8Array.from(bytes).buffer });
  const latin = (text) => [...text].map((letter) => letter.charCodeAt(0));

  it('reads UTF-8, and a Windows file with a note to check the names', async () => {
    expect(await read(new TextEncoder().encode('José Peña'))).toEqual({ text: 'José Peña', note: '' });
    // 0x92 is the curly apostrophe of Windows-1252.
    const { text, note } = await read([...latin('José Peña, O'), 0x92, ...latin('Brien')]);
    expect(text).toBe('José Peña, O’Brien');
    expect(note).toMatch(/Check the names with accents/);
  });

  it.each([
    ['a letter that was already lost', new TextEncoder().encode('Jos\uFFFD'), 'Jos\uFFFD'],
    ['a letter that was cut', [...new TextEncoder().encode('José Pe'), 0xc3, 0x61], 'José Pe\uFFFDa'],
  ])('keeps the other letters beside %s, and says to look for it', async (_name, bytes, text) => {
    expect(await read(bytes)).toEqual({ text, note: expect.stringMatching(/damaged and show as \uFFFD\. Look for that sign\./) });
  });

  it.each([
    ['a UTF-16 file', [0xff, 0xfe, 0x4a, 0, 0xe9, 0]],
    ['a byte that Windows-1252 does not use', [...latin('Fran'), 0x8d, ...latin('ois')]],
  ])('refuses %s and says how to save the file', async (_name, bytes) => {
    await expect(read(bytes)).rejects.toThrow(new SyntaxError('Some letters in this file cannot be read. In your spreadsheet, save the file as CSV UTF-8 and choose it again.'));
  });
});
