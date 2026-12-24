import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PAYMENT_STATUSES, REFUND_STATUSES, TICKET_STATUSES } from 'shared/ticketCommerce';
import { describe, expect, it } from 'vitest';
import { activeQuestions, checkAnswers } from 'shared/registrationForm';
import { answerRefusal, answerWords, closedReasonWords, dietaryWords, notSavedWords, paymentStateWords, questionWords, refundStateWords, refusalWords, ticketStateWords } from './ticketingSpanish.js';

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
    expect(refusalWords({ code: 'security-check', message: 'x' })[1]).toMatch(/^Un bloqueador o la red impidió/);
    const [english, words] = refusalWords({ code: 'constructor', message: 'A new refusal.' });
    expect(english).toBe('A new refusal.');
    expect(words).toMatch(/^No pudimos completar la solicitud/);
  });

  it('keeps the next step when the server does not save the answers', () => {
    expect(notSavedWords({ code: 'answers-changed', status: 409, message: 'Your saved answers changed.' })).toEqual([
      'Your saved answers changed. Your answers are still here.',
      'Tus respuestas guardadas cambiaron. Recarga la página para revisarlas antes de guardar de nuevo. Tus respuestas siguen aquí.',
    ]);
    expect(notSavedWords({ code: 'constructor' })[1]).toBe('No se pudieron guardar tus respuestas. Tus respuestas siguen aquí.');
    const server = readFileSync(resolve(import.meta.dirname, '../../../../functions/src/ticketing/ticketAnswers.cjs'), 'utf8');
    const handledByThePage = ['form-changed', 'registration-closed', 'bad-request'];
    const codes = [...server.matchAll(/(?:refuse\(\d+|sendError\(res, \d+), '([a-z-]+)'/g)].map(([, code]) => code).filter((code) => !handledByThePage.includes(code));
    expect(codes).toContain('answers-changed');
    for (const code of codes) expect(notSavedWords({ code })[1], code).not.toMatch(/^No se pudieron guardar/);
  });

  it('has words for each ticket, payment and refund state', () => {
    for (const [words, states] of [[ticketStateWords, TICKET_STATUSES], [paymentStateWords, PAYMENT_STATUSES], [refundStateWords, REFUND_STATUSES]]) {
      for (const state of states) expect(words(state, spanish), state).not.toBe('No disponible');
      expect(words('constructor', spanish)).toBe('No disponible');
    }
    expect(paymentStateWords('succeeded', (english) => english)).toBe('Paid');
  });

  it('says why sales are closed', () => {
    expect(closedReasonWords('Tickets are not on sale yet.')).toEqual(['Tickets are not on sale yet.', 'Las entradas todavía no están a la venta.']);
    expect(closedReasonWords('Ticket sales are paused.')[1]).toBe('La venta de entradas está en pausa.');
    expect(closedReasonWords(null)).toEqual(['The organizers are not accepting new ticket orders right now.', 'Los organizadores no aceptan pedidos nuevos en este momento.']);
  });

  it('translates the default standard questions, consents included, and leaves staff wording alone', () => {
    const ids = ['organization', 'jobTitle', 'phone', 'dietary', 'accessNeeds', 'photoConsent', 'directoryListing'];
    const form = (extra = {}) => ({ standard: Object.fromEntries(ids.map((id) => [id, { enabled: true, required: false, ...extra }])), custom: [] });
    for (const question of activeQuestions(form())) {
      for (const words of [question.label, question.help].filter(Boolean)) {
        expect(questionWords(question, words, spanish), words).not.toBe(words);
      }
      if (question.kind === 'dietary') for (const choice of question.choices.filter((each) => !['Halal', 'Kosher'].includes(each))) expect(dietaryWords(choice, spanish), choice).not.toBe(choice);
    }
    const [own] = activeQuestions(form({ label: 'Your newsroom' }));
    expect(questionWords(own, own.label, spanish)).toBe('Your newsroom');
    // Staff wording that matches another question's default is still staff wording.
    for (const question of activeQuestions(form({ label: 'Job title' })).filter(({ id }) => id !== 'jobTitle')) {
      expect(questionWords(question, question.label, spanish), question.id).toBe('Job title');
    }
    expect(questionWords({ standard: false }, 'Organization', spanish)).toBe('Organization');
    expect(answerWords({ kind: 'dietary' }, { choices: ['Vegan', 'Other'], other: 'Sin sal' }, spanish)).toBe('Vegana; Otra: Sin sal');
    expect(answerWords({ kind: 'directory' }, 'attendees_only', spanish)).toBe('Quiero aparecer solo para otros asistentes');
    expect(answerWords({ kind: 'directory' }, 'attendees_only', (english) => english)).toBe('List me only for other attendees');
  });
});
