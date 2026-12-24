import { describe, expect, it } from 'vitest';
import * as speakerImport from '../../../../functions/src/imports/speakerImport.cjs';
import * as sessionImport from '../../../../functions/src/imports/sessionImport.cjs';
import * as organizationImport from '../../../../functions/src/imports/organizationImport.cjs';
import * as registrationImport from '../../../../functions/src/imports/registrationImport.cjs';
import { parseCsvFile } from '../lib/csv.js';
import {
  RECORD_IMPORT_TYPES,
  guessMapping,
  importTypeById,
  missingMapping,
  projectRows,
  summaryWords,
  templateCsv,
  pruneMapping,
  withAnswerFields,
} from './recordImport.js';

const SERVER = { speakers: speakerImport, sessions: sessionImport, organizations: organizationImport, registrations: registrationImport };

describe('record import vocabulary', () => {
  it('offers exactly the fields each server importer maps, with the same required ones', () => {
    for (const type of RECORD_IMPORT_TYPES) {
      const server = SERVER[type.id];
      expect(type.fields.map((f) => f.id)).toEqual(server.fields.map((f) => f.id));
      expect(type.fields.filter((f) => f.required).map((f) => f.id))
        .toEqual(server.fields.filter((f) => f.required).map((f) => f.id));
    }
  });

  it('maps a downloaded template back onto every field it carries, and the server accepts that mapping', () => {
    for (const type of RECORD_IMPORT_TYPES) {
      const { headers, rows } = parseCsvFile(templateCsv(type));
      expect(rows).toHaveLength(1);
      const mapping = guessMapping(headers, type);
      const carried = type.fields.filter((f) => f.template !== false).map((f) => f.id);
      expect(Object.keys(mapping).sort()).toEqual([...carried].sort());
      expect(missingMapping(mapping, type)).toBeNull();
      expect(SERVER[type.id].mappingError(mapping)).toBeNull();
    }
  });

  it('the sessions template carries the no-materials column with a yes or no example', () => {
    const sessions = importTypeById('sessions');
    const field = sessions.fields.find((f) => f.id === 'materialsNotNeeded');
    expect(field).toMatchObject({ header: 'materials_not_needed', label: 'Needs no slides or other materials (yes or no)', example: 'no' });
    expect(templateCsv(sessions).split('\n')[0]).toContain('materials_not_needed');
  });

  it('guesses from labels and ids without case or punctuation, and uses a header once', () => {
    const type = importTypeById('speakers');
    expect(guessMapping(['External ID', 'First Name', 'LAST_NAME', 'E-mail', 'Job title'], type)).toEqual({
      externalId: 'External ID',
      firstName: 'First Name',
      lastName: 'LAST_NAME',
      email: 'E-mail',
      jobTitle: 'Job title',
    });
    expect(guessMapping(['Nombre', 'Apellido', 'Correo'], type)).toEqual({ firstName: 'Nombre', lastName: 'Apellido', email: 'Correo' });
    expect(guessMapping(['Full name', 'Last name'], type)).toEqual({ name: 'Full name' });
    expect(guessMapping(['Speaker Name', 'Title', 'Org', 'Short bio', 'Headshot?'], type)).toEqual({
      name: 'Speaker Name', jobTitle: 'Title', organization: 'Org', bio: 'Short bio',
    });
    expect(guessMapping(['Título', 'Día', 'Hora', 'Sala', 'Ponentes'], importTypeById('sessions'))).toEqual({
      title: 'Título', day: 'Día', startTime: 'Hora', place: 'Sala', speakers: 'Ponentes',
    });
    expect(guessMapping(['Session', 'Session title'], importTypeById('sessions'))).toEqual({ title: 'Session title' });
    const orgs = importTypeById('organizations');
    expect(guessMapping(['name', 'Website'], orgs)).toEqual({ name: 'name', url: 'Website' });
  });

  it('names the first missing required mapping, and the speaker name rule', () => {
    expect(missingMapping({}, importTypeById('registrations'))).toBe('Choose the column for ticket reference.');
    expect(missingMapping({}, importTypeById('sessions'))).toBe('Choose the column for title.');
    expect(missingMapping({ externalId: 'ID', firstName: 'F' }, importTypeById('speakers')))
      .toBe('Map the first and last name columns, or a full name column.');
    expect(missingMapping({ externalId: 'ID', name: 'N' }, importTypeById('speakers'))).toBeNull();
  });

  it('sends only the mapped columns', () => {
    const rows = [{ ID: '1', Name: 'Ada', Phone: '555', Notes: 'private' }];
    expect(projectRows(rows, { externalId: 'ID', name: 'Name', email: '' })).toEqual([{ ID: '1', Name: 'Ada' }]);
  });

  it('quotes template cells that hold a comma', () => {
    const csv = templateCsv({ fields: [{ header: 'a', example: 'x, y' }, { header: 'b', example: 'say "hi"' }] });
    expect(csv).toBe('a,b\n"x, y","say ""hi"""\n');
  });

  it('states a summary in words, singular and plural', () => {
    expect(summaryWords({ create: 2, update: 1, unchanged: 0, error: 1 })).toBe('2 new, 1 update, 0 no change, 1 error');
    expect(summaryWords({ create: 0, update: 2, unchanged: 3, error: 0 })).toBe('0 new, 2 updates, 3 no change, 0 errors');
  });
});

describe('registration answer columns', () => {
  const FORM = {
    standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true }, directoryListing: { enabled: true } },
    custom: [{ id: 'q_meal', kind: 'one_choice', label: 'Lunch choice', choices: ['Fish', 'Vegetable'] }],
  };
  it('adds one answer field per asked question, keyed the way the server reads them', () => {
    const type = withAnswerFields(importTypeById('registrations'), FORM);
    const answers = type.fields.filter((field) => field.id.startsWith('answer:'));
    expect(answers.map((field) => field.id)).toEqual(['answer:organization', 'answer:photoConsent', 'answer:q_meal']);
    expect(answers.map((field) => field.label)).toEqual(['Answer: Organization', 'Answer: Photo consent', 'Answer: Lunch choice']);
    expect(answers.every((field) => !field.required)).toBe(true);
    expect(registrationImport.mappingPrefix).toBe('answer:');
    // The template carries the answer columns, and they map back.
    const { headers } = parseCsvFile(templateCsv(type));
    expect(headers).toContain('answer_q_meal');
    expect(guessMapping(headers, type)['answer:q_meal']).toBe('answer_q_meal');
    // Labels that read the same still get their own columns.
    const twins = withAnswerFields(importTypeById('registrations'), { standard: {}, custom: [
      { id: 'q_one', kind: 'short_text', label: '公司' }, { id: 'q_two', kind: 'short_text', label: '职务' },
    ] });
    const twinHeaders = twins.fields.map((field) => field.header);
    expect(new Set(twinHeaders).size).toBe(twinHeaders.length);
  });
  it('keeps only mappings for fields the type still has', () => {
    const type = withAnswerFields(importTypeById('registrations'), FORM);
    expect(pruneMapping({ externalId: 'ticket_id', 'answer:q_meal': 'lunch', 'answer:q_gone': 'old' }, type))
      .toEqual({ externalId: 'ticket_id', 'answer:q_meal': 'lunch' });
  });
  it('leaves other types and a missing form alone', () => {
    expect(withAnswerFields(importTypeById('speakers'), FORM)).toBe(importTypeById('speakers'));
    expect(withAnswerFields(importTypeById('registrations'), null).fields).toEqual(importTypeById('registrations').fields);
  });
});
