import HelpTooltip from './HelpTooltip.jsx';
import QuestionHelp from '../../components/registration/QuestionHelp.jsx';
// Registration answers on the Attendees page (ADR 0008 §4). The summary
// counts what catering and access planning need; each attendee's record
// lists that attendee's own answers. The staff read includes submitted
// answers waiting on a claim and preserves the holder's consent rules.
//
// Access needs are counted in the summary, never quoted there: staff read
// them one by one on each attendee's record.
import { activeQuestions, answerText, askedWording, summarizeAnswers } from 'shared/registrationForm';
import { Panel, fieldHintClass } from './formControls.jsx';
import { ticketStatusLabel } from '../../lib/ticketingDetails.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** @param {{ form: object|null, records: object[] }} props */
export function RegistrationSummary({ form, records }) {
  const summary = summarizeAnswers(records, form);
  const hasCounts = summary.dietary || summary.accessNeeds || summary.photoConsent;
  // Name the terms whenever any consent was given under words other than the current ones.
  const photo = activeQuestions(form).find((question) => question.id === 'photoConsent');
  const photoTermsDiffer = Boolean(summary.photoConsent?.byWording.some((group) => (
    !group.labelRecorded || !group.helpRecorded || group.label !== photo?.label || group.help !== (photo?.help || '')
  )));
  return (
    <Panel help="Review totals for attendees’ diet, access and photo consent answers. Diet and access details are private to staff."
      title="Registration answers"
      description={`${plural(summary.total, 'attendee')} answered the registration questions. Diet and access answers are private to staff.`}
    >
      {!hasCounts ? <p className={fieldHintClass}>The form asks no diet, access or photo questions.</p> : (
        <dl className="grid gap-sm sm:grid-cols-3">
          {summary.dietary ? (
            <div>
              <dt className="font-semibold text-admin-ink">Dietary needs</dt>
              <dd className="text-admin-sm text-admin-ink-secondary">
                {summary.dietary.answered ? (
                  <ul aria-label="Dietary needs">
                    {Object.entries(summary.dietary.choices).map(([choice, count]) => <li key={choice}>{choice}: {count}</li>)}
                    {summary.dietary.other.length ? <li>Other: {summary.dietary.other.join('; ')}</li> : null}
                  </ul>
                ) : 'None given.'}
              </dd>
            </div>
          ) : null}
          {summary.accessNeeds ? (
            <div>
              <dt className="font-semibold text-admin-ink">Access needs</dt>
              <dd className="text-admin-sm text-admin-ink-secondary">
                {summary.accessNeeds.answered ? `${plural(summary.accessNeeds.answered, 'attendee')} told you about access needs. Read each one in that attendee's record.` : 'None given.'}
              </dd>
            </div>
          ) : null}
          {summary.photoConsent ? (
            <div>
              <dt className="font-semibold text-admin-ink">Photo consent</dt>
              <dd className="text-admin-sm text-admin-ink-secondary">
                {photoTermsDiffer ? (
                  <ul aria-label="Photo consent by wording">
                    {summary.photoConsent.byWording.map((group) => (
                      <li key={JSON.stringify([group.label, group.help, group.labelRecorded, group.helpRecorded])}>
                        {group.labelRecorded ? `Asked as “${group.label}”` : 'Asked as: not recorded'}{group.help ? `, help “${group.help}”` : ''}{group.labelRecorded && !group.helpRecorded ? ', help not recorded' : ''}: yes {group.yes}, no {group.no}.
                      </li>
                    ))}
                  </ul>
                ) : `Yes: ${summary.photoConsent.yes}. No: ${summary.photoConsent.no}.`}
              </dd>
            </div>
          ) : null}
        </dl>
      )}
    </Panel>
  );
}

/** @param {{ form: object|null, records: object[] }} props one attendee's answer records, one per ticket */
export function AttendeeAnswers({ form, records }) {
  const questions = activeQuestions(form);
  if (!questions.length) return null;
  return (
    <section aria-label="Registration answers" className="flex flex-col gap-xs">
      <div className="flex items-center gap-2xs"><h3 className="font-admin-ui text-admin-base font-semibold text-admin-ink">Registration answers</h3><HelpTooltip label="Registration answers">Read the attendee’s registration responses. Phone numbers, diet and access details are private to staff.</HelpTooltip></div>
      {!records.length ? <p className={fieldHintClass}>No answers yet.</p> : records.map((record, index) => {
        const invalid = record.ticketStatus !== undefined && record.ticketStatus !== 'valid';
        return (
          <dl key={record.id} className="grid gap-x-sm gap-y-3xs sm:grid-cols-[12rem_minmax(0,1fr)]">
            {records.length > 1 || invalid || record.unclaimed ? (
              <p className="font-admin-data text-admin-xs text-admin-ink-data sm:col-span-2">
                Ticket {index + 1}{record.unclaimed ? ' · Claim pending' : ''}
                {invalid ? ` (not counted: ${ticketStatusLabel(record.ticketStatus).toLowerCase()})` : ''}
              </p>
            ) : null}
            {questions.map((question) => {
              // The question as this attendee answered it, when the record has it.
              const answered = Array.isArray(record.questions) ? record.questions.find((entry) => entry.id === question.id) : null;
              const wording = askedWording(question, answered, Object.prototype.hasOwnProperty.call(record.answers ?? {}, question.id));
              return (
                <div key={question.id} className="contents">
                  <dt className="text-admin-sm font-semibold text-admin-ink">
                    <span>{answered?.name ?? question.name}{question.sensitive ? ' (private)' : ''}</span>
                    {/* The words the attendee answered, when they differ from the staff name. */}
                    {!wording.labelRecorded ? <span className="block font-normal text-admin-ink-secondary">Asked as: not recorded</span>
                      : wording.label !== (answered?.name ?? question.name) ? <span className="block font-normal text-admin-ink-secondary">Asked as “{wording.label}”</span> : null}
                    {/* Saved help renders links the same as new help: no screen showed saved help before #1505, and the words are unchanged (review finding rejected). */}
                    {wording.help ? <span className="block font-normal text-admin-ink-secondary">Help shown: “<QuestionHelp text={wording.help} />”</span> : null}
                    {wording.helpRecorded ? null : <span className="block font-normal text-admin-ink-secondary">Help shown: not recorded</span>}
                  </dt>
                  <dd className="whitespace-pre-line text-admin-sm text-admin-ink-secondary [overflow-wrap:anywhere]">{answerText(question, record.answers?.[question.id], answered) || 'No answer'}</dd>
                </div>
              );
            })}
          </dl>
        );
      })}
    </section>
  );
}
