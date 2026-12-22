import { describe, expect, it } from 'vitest';
import { checkAnswers } from 'shared/registrationForm';
import { answerRefusal, closedReasonWords, refusalWords } from './ticketingSpanish.js';

const spanish = (_english, words) => words;
const GENERIC_ANSWER = 'Revisa esta respuesta.';

describe('Spanish for messages the server and shared checks give in English', () => {
  it('has words for each reason an answer is refused', () => {
    const form = {
      standard: Object.fromEntries(['organization', 'phone', 'dietary', 'photoConsent', 'directoryListing'].map((id) => [id, { enabled: true, required: true }])),
      custom: [
        { id: 'q_pick', kind: 'one_choice', label: 'One', help: '', required: true, choices: ['A', 'B'] },
        { id: 'q_many', kind: 'many_choices', label: 'Many', help: '', required: true, choices: ['A', 'B'] },
      ],
    };
    const attempts = [
      {},
      { organization: 7, phone: 'abc', dietary: 'x', photoConsent: 'x', directoryListing: 'x', q_pick: 'C', q_many: ['C'], gone: 'x' },
      { organization: 'x'.repeat(201), dietary: { choices: ['Other'], other: '' } },
      { dietary: { choices: ['Other'], other: 'x'.repeat(201) } },
    ];
    const reasons = new Set(attempts.flatMap((answers) => Object.values(checkAnswers(answers, form).errors)));
    expect(reasons.size).toBe(11);
    for (const reason of reasons) expect(answerRefusal(reason, spanish), reason).not.toBe(GENERIC_ANSWER);
    expect(answerRefusal('Use at most 200 characters.', spanish)).toBe('Usa como máximo 200 caracteres.');
    expect(answerRefusal('Answer this question.', (english) => english)).toBe('Answer this question.');
  });

  it('gives a refusal by its code, and a general sentence for a code it does not know', () => {
    expect(refusalWords({ code: 'promo-invalid', message: 'This code is not valid.' })).toEqual(['This code is not valid.', 'Este código no es válido.']);
    const [english, words] = refusalWords({ code: 'constructor', message: 'A new refusal.' });
    expect(english).toBe('A new refusal.');
    expect(words).toMatch(/^No pudimos completar la solicitud/);
  });

  it('says why sales are closed', () => {
    expect(closedReasonWords('Ticket sales are paused.')[1]).toBe('La venta de entradas está en pausa.');
    expect(closedReasonWords(null)).toEqual(['The organizers are not accepting new ticket orders right now.', 'Los organizadores no aceptan pedidos nuevos en este momento.']);
  });
});
