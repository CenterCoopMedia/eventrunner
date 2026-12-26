// The registration questions an attendee answers (ADR 0008 §4, §5), on the
// public form controls. The logic mirrors the admin preview
// (admin/components/RegistrationFormPreview.jsx); the styling is the site's.
//
// Values are held in the shape checkAnswers reads, so no conversion sits
// between what is typed and what is saved: a directory id, true or false
// for yes or no, { choices, other } for diet, a list for many choices.
import { useId } from 'react';
import { DIRECTORY_CHOICES, LIMITS, activeQuestions, answerText } from 'shared/registrationForm';
import { Checkbox, Radio } from '../forms/Choice.jsx';
import { TextAreaField, TextField } from '../forms/publicForm.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { answerRefusal, dietaryWords, directoryWords, questionWords } from '../../lib/ticketingSpanish.js';
import QuestionHelp from './QuestionHelp.jsx';

// An organizer's own words stay as written. The words around them follow the page.
const labelOf = (question, text) => `${questionWords(question, question.label, text)}${question.required ? text(' (required)', ' (obligatoria)') : ''}`;

/** A fieldset of radios or checkboxes, with its help and its error under it. */
function ChoiceGroup({ question, options, multiple, value, onChange, error, note, children }) {
  const { text } = usePublicLanguage();
  const id = useId();
  const picked = multiple ? (Array.isArray(value) ? value : []) : value;
  const Control = multiple ? Checkbox : Radio;
  // The error describes each option, not only the group: focus lands on an
  // option, and some screen readers skip a group's description then (#2035).
  const described = [question.help ? `${id}-hint` : null, note ? `${id}-note` : null].filter(Boolean).join(' ');
  return (
    <fieldset className="min-w-0 space-y-2xs" aria-describedby={described || undefined}>
      <legend className="font-data text-caption font-semibold text-text-primary">{labelOf(question, text)}</legend>
      {question.help ? <p id={`${id}-hint`} className="text-caption text-text-secondary"><QuestionHelp text={questionWords(question, question.help, text)} /></p> : null}
      {note ? <p id={`${id}-note`} className="text-caption font-semibold text-text-primary">{note}</p> : null}
      <div className="flex flex-col">
        {options.map((option) => (
          <Control
            key={String(option.value)}
            name={id}
            label={option.label}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            checked={multiple ? picked.includes(option.value) : picked === option.value}
            onChange={() => onChange(multiple
              ? (picked.includes(option.value) ? picked.filter((item) => item !== option.value) : [...picked, option.value])
              : option.value)}
          />
        ))}
      </div>
      {children}
      {error ? <p id={`${id}-error`} className="text-caption text-danger">{error}</p> : null}
    </fieldset>
  );
}

// Also shown when the wording of the earlier answer was not recorded (#1519), so it never claims a change.
const REWORDED_NOTE = ['Your earlier answer is not on record under this wording. Choose your answer to agree to this wording, or leave it blank to keep your earlier answer.', 'No tenemos tu respuesta anterior con esta redacción. Elige tu respuesta para aceptar esta redacción, o déjala en blanco para conservar la anterior.'];
const WITHDRAWN_NOTE = ['A choice you made is no longer offered.', 'Una opción que elegiste ya no se ofrece.'];
const CLEAR_LABEL = ['Clear my choice and keep my earlier answer', 'Borrar mi elección y conservar mi respuesta anterior'];

const plain = (choices) => choices.map((choice) => ({ value: choice, label: choice }));

function Question({ question, value, onChange, error, note, clearable, publicDirectory }) {
  const { text } = usePublicLanguage();
  const clear = clearable ? (
    <button type="button" className="mt-xs text-caption font-medium text-accent hover:underline" onClick={() => onChange(null)}>{text(...CLEAR_LABEL)}</button>
  ) : null;
  const hint = question.help ? <QuestionHelp text={questionWords(question, question.help, text)} /> : undefined;
  switch (question.kind) {
    case 'phone':
      return <TextField label={labelOf(question, text)} hint={hint} type="tel" autoComplete="tel" maxLength={LIMITS.phone} value={typeof value === 'string' ? value : answerText(question, value)} onChange={onChange} error={error} />;
    case 'short_text':
      return <TextField label={labelOf(question, text)} hint={hint} value={value ?? ''} onChange={onChange} error={error} />;
    case 'long_text':
      return <TextAreaField label={labelOf(question, text)} hint={hint} rows={4} value={value ?? ''} onChange={onChange} error={error} />;
    case 'yes_no':
      return <ChoiceGroup question={question} options={[{ value: true, label: text('Yes', 'Sí') }, { value: false, label: 'No' }]} value={value} onChange={onChange} error={error} note={note}>{clear}</ChoiceGroup>;
    case 'directory':
      return <ChoiceGroup question={question} options={DIRECTORY_CHOICES.filter((choice) => publicDirectory || choice.id !== 'public').map((choice) => ({ value: choice.id, label: directoryWords(choice, text) }))} value={value} onChange={onChange} error={error} note={note}>{clear}</ChoiceGroup>;
    case 'one_choice':
      return <ChoiceGroup question={question} options={plain(question.choices)} value={value} onChange={onChange} error={error} note={note} />;
    case 'many_choices':
      return <ChoiceGroup question={question} options={plain(question.choices)} multiple value={value} onChange={onChange} error={error} note={note} />;
    case 'dietary': {
      const current = { choices: [], other: '', ...(value ?? {}) };
      return (
        <ChoiceGroup question={question} options={question.choices.map((choice) => ({ value: choice, label: dietaryWords(choice, text) }))} multiple value={current.choices} onChange={(choices) => onChange({ ...current, choices })} error={error}>
          {current.choices.includes('Other') ? (
            <TextField label={text('Other dietary need', 'Otra necesidad alimentaria')} value={current.other ?? ''} onChange={(other) => onChange({ ...current, other })} />
          ) : null}
        </ChoiceGroup>
      );
    }
    default:
      return null;
  }
}

/**
 * `reworded` lists consent questions whose wording changed since they were
 * answered; each gets a note asking for a new answer, and a way to clear a
 * new choice. `withdrawn` lists the questions that lost a choice the person
 * made (`offeredAnswers`).
 *
 * @param {{ form: object, values: object, onChange: (id: string, value: unknown) => void, errors?: Record<string, string>, reworded?: string[], withdrawn?: string[], publicDirectory?: boolean }} props
 */
export default function RegistrationQuestionFields({ form, values, onChange, errors = {}, reworded = [], withdrawn = [], publicDirectory = true }) {
  const { text } = usePublicLanguage();
  return (
    <div className="space-y-lg">
      {activeQuestions(form).map((question) => (
        <Question
          key={question.id}
          question={question}
          value={values?.[question.id]}
          publicDirectory={publicDirectory}
          onChange={(value) => onChange(question.id, value)}
          error={errors?.[question.id] ? answerRefusal(errors[question.id], text) : undefined}
          note={withdrawn.includes(question.id) ? text(...WITHDRAWN_NOTE)
            : reworded.includes(question.id) && (values?.[question.id] === undefined || values?.[question.id] === null) ? text(...REWORDED_NOTE) : null}
          clearable={reworded.includes(question.id) && values?.[question.id] !== undefined && values?.[question.id] !== null}
        />
      ))}
    </div>
  );
}
