// The Spanish texts of the home page after the event (issue 2710).
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

let homePage;
let language;
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: {
    timezone: 'UTC', announcedAt: '2020-01-01T00:00', homePage,
    days: [{ id: 'd', date: '2020-02-01', startTime: '09:00', endTime: '17:00' }],
  } }),
}));
vi.mock('../contexts/PublicLanguageContext.jsx', () => ({
  usePublicLanguage: () => ({ language, text: (en, es) => (language === 'es' ? es : en) }),
}));
const { useHomePhase } = await import('./useHomePhase.js');

const ENGLISH = { recapUrl: '/recap', recapLabel: 'Watch the recordings', nextDates: 'October 13–15, 2027' };
const shown = (lang, texts) => {
  language = lang;
  homePage = texts;
  const { line, cta } = renderHook(() => useHomePhase()).result.current;
  return [line, cta.label];
};

it('shows the Spanish texts on the Spanish page only', () => {
  const both = { ...ENGLISH, recapLabelEs: 'Ver las grabaciones', nextDatesEs: '13–15 de octubre de 2027' };
  expect(shown('es', both)).toEqual(['Gracias por acompañarnos. Próximo evento: 13–15 de octubre de 2027', 'Ver las grabaciones']);
  expect(shown('en', both)).toEqual(['Thank you for joining us. Next event: October 13–15, 2027', 'Watch the recordings']);
});

it('keeps the English texts where there are no Spanish ones', () => {
  for (const empty of [{}, { recapLabelEs: null, nextDatesEs: null }]) {
    expect(shown('es', { ...ENGLISH, ...empty })).toEqual(['Gracias por acompañarnos. Próximo evento: October 13–15, 2027', 'Watch the recordings']);
  }
  expect(shown('es', { recapUrl: '/recap' })).toEqual(['Gracias por acompañarnos.', 'Ver el resumen']);
});
