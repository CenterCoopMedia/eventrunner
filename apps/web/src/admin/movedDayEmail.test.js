import { describe, expect, it } from 'vitest';
import { movedDayEmail } from './movedDayEmail.js';

const MOVE = { dayId: 'day-2', from: '2027-05-14', to: '2028-06-02' };

describe('the draft email for a moved event day', () => {
  it('goes to the tickets for that day and names both dates', () => {
    const draft = movedDayEmail(MOVE, {});
    expect(draft.audience).toBe('day:day-2');
    expect(draft.subject).toBe('New date for your ticket: Friday, June 2, 2028');
    expect(draft.message).toContain('The event day on Friday, May 14, 2027 moved to Friday, June 2, 2028.');
    expect(draft.spanishSubject).toBeUndefined();
  });

  it('has a Spanish version on a bilingual site', () => {
    const draft = movedDayEmail(MOVE, { contentLanguages: { default: 'en', available: ['en', 'es'] } });
    expect(draft.spanishSubject).toBe('Nueva fecha para tu entrada: viernes 2 de junio de 2028');
    expect(draft.spanishMessage).toContain('previsto para el viernes 14 de mayo de 2027 pasó al viernes 2 de junio de 2028.');
  });
});
