import { describe, expect, it } from 'vitest';
import { activeQuestions, checkAnswers } from 'shared/registrationForm';
import { answerRefusal, answerWords, closedReasonWords, dietaryWords, questionWords, refusalWords } from './ticketingSpanish.js';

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

  it('translates the default standard questions, and leaves staff wording and consents alone', () => {
    const ids = ['organization', 'jobTitle', 'phone', 'dietary', 'accessNeeds', 'photoConsent', 'directoryListing'];
    const form = (extra = {}) => ({ standard: Object.fromEntries(ids.map((id) => [id, { enabled: true, required: false, ...extra }])), custom: [] });
    for (const question of activeQuestions(form())) {
      const consent = ['yes_no', 'directory'].includes(question.kind);
      for (const words of [question.label, question.help].filter(Boolean)) {
        if (consent) expect(questionWords(question, words, spanish), words).toBe(words);
        else expect(questionWords(question, words, spanish), words).not.toBe(words);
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
  });
});
