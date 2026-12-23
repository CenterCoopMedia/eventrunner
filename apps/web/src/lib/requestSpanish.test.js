// Every sentence that a feedback or change request can answer with has its
// Spanish, so a new refusal fails here until it is translated.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requestRefusalWords } from './requestSpanish.js';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../../../..', path), 'utf8');
// The endpoint a reader calls ends where the staff endpoints start.
const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const sentences = (source) => [...source.matchAll(/'((?:[A-Z]|message: is|message is|email must|submissionKey: already)[^'\n]* [^'\n]*\.)'/g)].map((match) => match[1]);
const GENERAL = 'No pudimos completar la solicitud. Inténtalo de nuevo.';

const feedback = read('functions/src/admin/feedback.cjs');
const changes = read('functions/src/admin/changeRequests.cjs');
const ANSWERS = {
  'the feedback form': sentences(read('apps/web/src/lib/feedbackApi.js')),
  'the change request forms': sentences(read('apps/web/src/lib/changeRequestApi.js')),
  'the feedback endpoint': sentences(between(feedback, 'function createSubmitFeedbackHandler', 'function createUpdateFeedbackStatusHandler')),
  'the change request endpoint': [
    ...sentences(changes.slice(0, changes.indexOf('function createUpdateChangeRequestStatusHandler'))),
    ...sentences(changes.slice(changes.indexOf('function createListMyChangeRequestsHandler'))),
  ],
  'the screenshot checks': sentences(read('packages/shared/src/screenshots.cjs')),
};
// Staff read these, or only a request that this site never sends gets them.
const NOT_FOR_READERS = /^(Use POST|Refresh your sign-in to open screenshots|The request could not be removed|resultUrl|resultChecked|reply|page: must|message: must|submissionKey: must)/;

describe('requestRefusalWords', () => {
  it.each(Object.entries(ANSWERS))('has Spanish for each answer of %s', (_name, found) => {
    expect(found.length).toBeGreaterThan(0);
    const missing = found.filter((sentence) => !NOT_FOR_READERS.test(sentence) && requestRefusalWords(sentence)[1] === GENERAL);
    expect(missing).toEqual([]);
  });

  it('keeps the number of a sentence that has one', () => {
    expect(requestRefusalWords('Too many change requests. Try again in 1 minute.')[1]).toBe('Enviaste demasiadas solicitudes de cambio. Inténtalo de nuevo en 1 minuto.');
    expect(requestRefusalWords('Too many change requests. Try again in 12 minutes.')[1]).toContain('en 12 minutos.');
    expect(requestRefusalWords('Choose PNG, JPEG, or WebP images up to 5 MiB each.')[1]).toContain('hasta 5 MiB cada una.');
    expect(requestRefusalWords('Choose screenshots up to 6 MiB in total.')[1]).toContain('hasta 6 MiB en total.');
  });

  it('says a general sentence for an answer with no Spanish', () => {
    expect(requestRefusalWords('A new refusal.')).toEqual(['A new refusal.', GENERAL]);
    expect(requestRefusalWords(undefined)[1]).toBe(GENERAL);
  });
});
