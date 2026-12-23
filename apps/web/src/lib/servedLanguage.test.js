import { afterEach, expect, it } from 'vitest';
import { servedInSpanish } from './servedLanguage.js';

afterEach(() => {
  document.documentElement.lang = 'en';
  delete document.documentElement.dataset.pageLanguage;
});

it.each([
  ['a Spanish document', 'es', undefined, true],
  ['English record text with Spanish page words', 'en', 'es', true],
  ['an English document', 'en', undefined, false],
  ['an English document that names English page words', 'en', 'en', false],
])('reads %s', (_case, lang, pageLanguage, expected) => {
  document.documentElement.lang = lang;
  if (pageLanguage) document.documentElement.dataset.pageLanguage = pageLanguage;
  expect(servedInSpanish()).toBe(expected);
});
