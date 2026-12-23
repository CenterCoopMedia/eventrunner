// The pitch form's English lives in shared/pitchForm and the endpoint. A new
// default, check or refusal fails here until it has its Spanish.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORDING_DEFAULTS } from 'shared/pitchForm';
import { WORDING, audienceLevels, pitchCheckSpanish, pitchRefusalSpanish, pitchWords } from './pitchSpanish.js';

const read = (path) => readFileSync(resolve(import.meta.dirname, '../../../..', path), 'utf8');
const inSpanish = (_english, spanish) => spanish;

describe('the pitch form in Spanish', () => {
  it('has Spanish for each default wording and level, and keeps a site’s own wording', () => {
    expect(Object.keys(WORDING).sort()).toEqual(Object.keys(WORDING_DEFAULTS).filter((key) => WORDING_DEFAULTS[key].text).sort());
    const options = { wording: { titleLabel: 'Working title' } };
    expect(pitchWords(options, 'titleLabel', inSpanish)).toBe('Working title');
    expect(pitchWords(options, 'notesLabel', inSpanish)).toBe('Notas para los organizadores (opcional)');
    expect(pitchWords(options, 'titleHelp', inSpanish)).toBe('');
    expect(audienceLevels(inSpanish).filter(({ label }) => !label || audienceLevels((english) => english).some((level) => level.label === label))).toEqual([]);
  });

  it('has Spanish for each check', () => {
    const source = read('packages/shared/src/pitchForm.cjs');
    const checks = source.slice(source.indexOf('const REQUIRED_MESSAGES'), source.indexOf('The stored presenter list'));
    const sentences = [...checks.matchAll(/'([A-Z][^'\n]* [^'\n]*\.)'/g)].map((match) => match[1]);
    expect(sentences.length).toBeGreaterThan(10);
    const other = pitchCheckSpanish('A new check.');
    expect(sentences.filter((sentence) => pitchCheckSpanish(sentence) === other)).toEqual([]);
    expect(pitchCheckSpanish('Use at most 160 characters.')).toBe('Usa 160 caracteres como máximo.');
    expect(pitchCheckSpanish('Add at most 1 co-presenters.')).toBe('Puedes agregar 1 ponente como máximo.');
  });

  it('has Spanish for each refusal of the endpoint', () => {
    const source = read('functions/src/sessions/pitches.cjs');
    const handler = source.slice(source.indexOf('function createSubmitSessionPitchHandler'), source.indexOf('function pitchCallFields'));
    const codes = [...handler.matchAll(/(?:sendError\(res, \d+, |code: )'([a-z-]+)'/g)].map((match) => match[1]);
    expect(codes).toContain('form-changed');
    const other = pitchRefusalSpanish({ code: 'a-new-code' });
    expect(codes.filter((code) => pitchRefusalSpanish({ code }) === other)).toEqual([]);
  });
});
