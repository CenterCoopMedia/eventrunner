// Complete your registration (ADR 0008 §5) — /registration.
//
// After sign-in an attendee answers the event's registration questions:
// one Questions step for each valid ticket they hold (or one for their
// account when the event sells no tickets), then Review. Each Next checks
// the answers with the shared check first, so most mistakes show on the
// field without a round trip, then saves through saveTicketAnswers.
//
// The questions are pinned when the page loads, so they do not shift while
// someone types. When the server says they changed, the page takes the new
// form and keeps every answer whose question is still asked.
//
// Answers typed since the last Next stay in this tab (lib/stepperDraft.js),
// so a reload or a discarded tab brings them back for the same account.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { registrationClosed } from 'shared/config/lifecycle';
import { activeQuestions, askedWording, checkAnswers, holderAskedIn, holderQuestionsOn, offeredAnswers, readRegistrationForm, registrationAnswered, rewordedConsent, savedAnswerRecord } from 'shared/registrationForm';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import { StepHeading, StepList, StepPager, resolveStep, useStepHeadingFocus } from '../components/forms/Stepper.jsx';
import { useFocusFirstError } from '../components/forms/publicForm.jsx';
import RegistrationQuestionFields from '../components/registration/RegistrationQuestionFields.jsx';
import QuestionHelp from '../components/registration/QuestionHelp.jsx';
import { primaryActionClass, secondaryActionClass } from '../components/controlClasses.js';
import { saveRegistrationAnswers } from '../lib/registrationAnswersApi.js';
import { answerWords, notSavedWords, questionWords } from '../lib/ticketingSpanish.js';
import { applyDraft, draftEntries, readStepperDraft, writeStepperDraft } from '../lib/stepperDraft.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import useLoadingStage from '../lib/useLoadingStage.js';
import { answersClosed } from '../lib/registrationAvailability.js';
import { useRegistrationTargets } from '../lib/useRegistrationTargets.js';
import { useMediaQuery, WIDE_VIEWPORT } from '../lib/viewport.js';
import { isUnconfirmedError } from '../lib/authedWrite.js';
import { useRouteResult } from '../lib/routeResult.js';

const hrefFor = (step) => `/registration/${step.slug}`;
const noteClass = 'border-hairline border-rule-hairline bg-surface-alt px-sm py-xs font-data text-caption text-text-primary';
const DRAFT_FLOW = 'registration';
const isAnswers = (_id, value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// Inside a draft, the reworded consent questions the attendee answered again,
// each with the wording they saw. A dot never appears in a question id.
const REANSWERED = '.reanswered';
const wordingOf = (question) => JSON.stringify([question.label, question.help || '']);
const CONSENT_KINDS = ['yes_no', 'directory'];
const STALE_CHOICE = 'The organizers changed this question. Choose your answer again.';
// Kept as [English, Spanish] so a message on screen follows the language choice.
const FORM_CHANGED_NOTE = [
  'The questions changed while you were answering. Check the questions below, then continue. Your answers to questions that are still asked are kept.',
  'Las preguntas cambiaron mientras respondías. Revisa las preguntas de abajo y continúa. Conservamos tus respuestas a las preguntas que siguen en el formulario.',
];

/** `answers.<id>: reason; ...` from the server, as errors per question. */
function fieldErrorsOf(message) {
  const errors = {};
  for (const part of String(message ?? '').split(/;\s*/)) {
    const match = /^answers\.([^:]+):\s*(.+)$/.exec(part.trim());
    if (match) errors[match[1]] = match[2];
  }
  return Object.keys(errors).length ? errors : null;
}

/** A saved record's answers, each read with the question as it was answered. */
function AnswerList({ form, record }) {
  const { text } = usePublicLanguage();
  const answered = Array.isArray(record?.questions) ? record.questions : [];
  return (
    <dl className="space-y-xs">
      {activeQuestions(form).map((question) => {
        const asked = answered.find((entry) => entry.id === question.id);
        const wording = askedWording(question, asked, Object.prototype.hasOwnProperty.call(record?.answers ?? {}, question.id));
        return (
          <div key={question.id}>
            {/* The wording the attendee answered, if staff have reworded it since. */}
            <dt className="font-data text-caption font-semibold text-text-secondary">
              {questionWords(question, wording.labelRecorded ? wording.label : question.label, text)}
              {wording.help ? <span className="block font-normal"><QuestionHelp text={questionWords(question, wording.help, text)} /></span> : null}
              {!wording.labelRecorded ? <span className="block font-normal">{text('The wording you answered was not recorded.', 'No se registró la redacción que respondiste.')}</span>
                : wording.helpRecorded ? null : <span className="block font-normal">{text('The help text shown then was not recorded.', 'No se registró el texto de ayuda que se mostró entonces.')}</span>}
            </dt>
            <dd className="text-body text-text-primary">{answerWords(question, record?.answers?.[question.id], text, asked) || text('Not answered', 'Sin respuesta')}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function Shell({ children }) {
  const { text } = usePublicLanguage();
  return (
    <article className="w-full space-y-lg">
      <header className="space-y-xs">
        <h1 className="wrap-anywhere font-heading text-h1 font-semibold text-text-primary">{text('Complete your registration', 'Completa tu inscripción')}</h1>
        <p className="text-body text-text-secondary">{text('The organizers ask everyone attending a few questions. Each step saves when you move on.', 'Los organizadores hacen algunas preguntas a cada asistente. Cada paso se guarda cuando avanzas.')}</p>
      </header>
      {children}
    </article>
  );
}

export default function CompleteRegistration() {
  const { language, text } = usePublicLanguage();
  const say = (words) => (words ? text(...words) : null);
  useDocumentTitle(text('Complete your registration', 'Completa tu inscripción'));
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();
  const { stepSlug } = useParams();
  const wide = useMediaQuery(WIDE_VIEWPORT);
  const headingRef = useStepHeadingFocus(stepSlug);
  const data = useRegistrationTargets(user);
  const [pinnedForm, setPinnedForm] = useState(null);
  const [formStale, setFormStale] = useState(false);
  const [values, setValues] = useState({});
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  // A page that opens after registration has closed asks nothing. On a page that is
  // already open the server decides, so entries do not go away while somebody types.
  const { eventConfig, features } = useEventConfig();
  const publicDirectory = features?.publicAttendeeProfiles === true;
  const [openedAt] = useState(() => new Date());
  const [refused, setClosed] = useState(false);
  const closed = refused || answersClosed(eventConfig, openedAt, { isAdmin, targets: data.targets });
  const [saving, setSaving] = useState(null);
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(null);
  const { profile } = useProfile();
  // The directory setting of the last save here, until the account document brings it.
  const [savedSetting, setSavedSetting] = useState(null);
  const [errorTick, setErrorTick] = useState(0);
  const formRef = useRef(null);
  const saveRef = useRef(null);
  const restoredFor = useRef(null);
  const currentStep = useRef(stepSlug);
  currentStep.current = stepSlug;
  const { stage: saveStage } = useLoadingStage({ active: Boolean(saving), phase: saving, action: true, report: false });
  const saveUnknown = saveUnconfirmed ?? (saveStage === 'prolonged' ? saving?.attempt : null);
  const form = pinnedForm ?? data.form;

  useEffect(() => {
    setSaving(null);
    setSaveUnconfirmed(null);
    setSavedSetting(null);
    return () => { saveRef.current = null; };
  }, [user?.uid]);

  // Once the saved answers load, bring back what this account typed in this
  // tab since its last save. Afterwards keep every unsaved change there.
  const { status: loadStatus, targets: loadedTargets, saved: loadedSaved } = data;
  const savedAnswers = useMemo(() => (loadStatus === 'ready' && loadedTargets.length
    ? Object.fromEntries(loadedTargets.map((target) => [target.id, loadedSaved[target.id]?.answers ?? null]))
    : null), [loadStatus, loadedTargets, loadedSaved]);
  useEffect(() => {
    if (!user || !savedAnswers || restoredFor.current === user.uid) return;
    restoredFor.current = user.uid;
    const restored = applyDraft(savedAnswers, readStepperDraft(DRAFT_FLOW, user.uid), isAnswers);
    const changed = Object.fromEntries(Object.entries(restored).filter(([id, answers]) => answers !== savedAnswers[id]));
    if (Object.keys(changed).length) setValues((previous) => ({ ...changed, ...previous }));
  }, [user, savedAnswers]);
  useEffect(() => {
    if (!user || !savedAnswers || restoredFor.current !== user.uid) return;
    const current = Object.fromEntries(Object.keys(savedAnswers).filter((id) => values[id]).map((id) => [id, values[id]]));
    writeStepperDraft(DRAFT_FLOW, user.uid, draftEntries(current, savedAnswers));
  }, [user, savedAnswers, values]);

  useEffect(() => {
    if (!pinnedForm && data.form) setPinnedForm(data.form);
  }, [pinnedForm, data.form]);

  // After a form-changed refusal, take the live form once it is newer.
  useEffect(() => {
    if (!formStale || !data.form) return;
    if (readRegistrationForm(data.form).revision !== readRegistrationForm(pinnedForm).revision) {
      setPinnedForm(data.form);
      setFormStale(false);
    }
  }, [formStale, data.form, pinnedForm]);

  useFocusFirstError(formRef, errorTick);

  // The page's result is the form, or the word that nothing needs answering.
  // "You need a ticket first" is a refusal and says nothing.
  const asksQuestions = Boolean(form && activeQuestions(form).length);
  useRouteResult(Boolean(user) && data.status !== 'error' && data.status !== 'loading'
    && (!asksQuestions || data.targets?.length > 0));


  if (!user) {
    // Inline, like the speaker profile: signing in re-renders this page.
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Sign in to continue', 'Inicia sesión para continuar')}</h1>
        <p className="mt-xs text-body text-text-secondary text-pretty">
          {text('Your registration answers belong to your account. Sign in below to answer the organizers’ questions.', 'Tus respuestas de inscripción pertenecen a tu cuenta. Inicia sesión abajo para responder las preguntas de los organizadores.')}
        </p>
        <div className="mt-lg"><SignInPanel /></div>
      </article>
    );
  }

  // A form that asks nothing needs no tickets read first.
  if (data.form !== undefined && form !== null && !activeQuestions(form).length && data.status !== 'error') {
    return <NothingToAnswer />;
  }
  if (data.status === 'error') {
    return (
      <EmptyState
        page
        title={text('Your registration could not be loaded', 'No se pudo cargar tu inscripción')}
        description={text(data.error, 'Comprueba tu conexión e inténtalo de nuevo. Si continúa, comunícate con los organizadores.')}
        action={<button type="button" className={primaryActionClass} onClick={data.retry}>{text('Try again', 'Inténtalo de nuevo')}</button>}
      />
    );
  }
  if (data.status === 'loading') return (
    <PageWait label={text('Loading your registration…', 'Cargando tu inscripción…')} phase={data.form === undefined} recover onRetry={data.retry} />
  );
  if (!form || !activeQuestions(form).length) return <NothingToAnswer />;

  const { targets, saved } = data;
  if (!targets.length) {
    const over = registrationClosed(eventConfig, openedAt);
    return (
      <EmptyState
        page
        title={over ? text('Registration has closed', 'La inscripción cerró') : text('You need a ticket first', 'Primero necesitas una entrada')}
        description={over
          ? text('If you already have a ticket, you can still claim it.', 'Si ya tienes una entrada, todavía puedes reclamarla.')
          : text('The questions are answered for each ticket you hold. Claim or buy a ticket, then come back here.', 'Las preguntas se responden para cada entrada que tienes. Reclama o compra una entrada y vuelve aquí.')}
        action={<Link to="/tickets/mine" className={primaryActionClass}>{text('Go to your tickets', 'Ir a tus entradas')}</Link>}
      />
    );
  }

  // The directory answer is the account's setting, which the profile page may
  // have changed since: the page shows that setting, and a save changes it
  // only when the person chose here.
  const setting = savedSetting && savedSetting.profile === profile ? savedSetting.value : profile?.profileVisibility;
  const asSet = (answers) => (setting && Object.hasOwn(answers ?? {}, 'directoryListing') ? { ...answers, directoryListing: setting } : { ...answers });
  // A consent question reworded since it was answered starts unselected, so
  // agreeing to the new words is a choice (#1520). A choice counts only while
  // the draft records it against the wording now shown. Left unselected, the
  // earlier answer is saved under its earlier words.
  const holderWasAsked = (target, id) => holderAskedIn(saved[target.id], user).includes(id);
  const rewordedFor = (target) => rewordedConsent(form, saved[target.id])
    .filter((id) => id !== 'photoConsent' || holderWasAsked(target, id));
  const questionById = (id) => activeQuestions(form).find((question) => question.id === id);
  // The questions whose saved answer stands until the person chooses here.
  const standingFor = (target) => [...new Set([...rewordedFor(target),
    ...(questionById('directoryListing') && Object.hasOwn(saved[target.id]?.answers ?? {}, 'directoryListing') ? ['directoryListing'] : [])])];
  const chosenFor = (target, draft) => Object.keys(draft?.[REANSWERED] ?? {})
    .filter((id) => Object.hasOwn(saved[target.id]?.answers ?? {}, id)
      && questionById(id) && draft[REANSWERED][id] === wordingOf(questionById(id)));
  const earlierAnswers = (target) => {
    const answers = { ...saved[target.id]?.answers };
    if (!holderWasAsked(target, 'photoConsent')) delete answers.photoConsent;
    return answers;
  };
  const recordOf = (target) => ({
    ...saved[target.id],
    answers: asSet(closed ? saved[target.id].answers : earlierAnswers(target)),
  });
  const draftFor = (target) => {
    const draft = { ...(values[target.id] ?? earlierAnswers(target)) };
    if (!holderWasAsked(target, 'photoConsent') && !draft[REANSWERED]?.photoConsent) delete draft.photoConsent;
    return draft;
  };
  // A choice recorded against other wording shows unselected until chosen
  // again (`staleFor`).
  const valuesFor = (target) => {
    const draft = draftFor(target);
    const reworded = rewordedFor(target);
    const marks = draft[REANSWERED] ?? {};
    const shown = offeredAnswers(marks.directoryListing ? draft : asSet(draft), form).answers;
    if (!publicDirectory && shown.directoryListing === 'public') delete shown.directoryListing;
    for (const id of new Set([...reworded, ...Object.keys(marks)])) {
      const question = questionById(id);
      if (question && marks[id] === wordingOf(question)) continue;
      delete shown[id];
    }
    return shown;
  };
  // Consent choices made under wording the page no longer shows, as after a
  // form-changed reload. Each must be chosen again; the page never moves an
  // unsaved choice to new words or swaps it for the saved answer.
  const staleFor = (target) => {
    const marks = values[target.id]?.[REANSWERED] ?? {};
    return Object.keys(marks).filter((id) => {
      const question = questionById(id);
      return question && marks[id] !== wordingOf(question);
    });
  };
  const answered = (target) => registrationAnswered(saved[target.id], form, user);
  const allAnswered = !data.incomplete && targets.every(answered);
  let missingTickets = null;
  if (data.incomplete && data.error) {
    missingTickets = (
      <div role="alert" className="space-y-xs">
        <p className={noteClass}>{text('Some of your tickets could not be loaded, so one may be missing here.', 'No se pudieron cargar todas tus entradas, así que puede faltar alguna aquí.')}</p>
        <button type="button" className={secondaryActionClass} onClick={() => {
          // The button goes away while the tickets are read, so the focus moves
          // to the step heading, or to the note that registration has closed.
          headingRef.current?.focus();
          data.retry();
        }}>{text('Try again', 'Inténtalo de nuevo')}</button>
      </div>
    );
  } else if (data.incomplete) {
    missingTickets = <p role="status" className={noteClass}>{text('Loading all of your tickets…', 'Cargando todas tus entradas…')}</p>;
  }

  if (closed) {
    return (
      <Shell>
        <p ref={headingRef} tabIndex={-1} role="status" className={noteClass}>{text('Registration has closed, so answers can no longer be changed. These are the answers the organizers have.', 'La inscripción cerró y ya no se pueden cambiar las respuestas. Estas son las respuestas que tienen los organizadores.')}</p>
        {targets.map((target) => (
          <section key={target.id} className="space-y-sm">
            <h2 className="font-heading text-h3 font-semibold text-text-primary">{text(target.label, target.labelEs)}</h2>
            {saved[target.id] ? <AnswerList form={form} record={recordOf(target)} /> : <p className="text-body text-text-secondary">{text('No answers were saved.', 'No se guardaron respuestas.')}</p>}
          </section>
        ))}
        {missingTickets}
      </Shell>
    );
  }

  const steps = [
    ...targets.map((target, index) => ({
      slug: `answers-${index + 1}`,
      title: targets.length === 1 ? text('Your answers', 'Tus respuestas') : text(target.label, target.labelEs),
      target,
      state: answered(target) ? 'done' : 'todo',
    })),
    { slug: 'review', title: text('Review', 'Resumen'), state: allAnswered ? 'done' : 'todo' },
  ];
  const { index: current, unknown } = resolveStep(steps, stepSlug, 0);
  if (unknown) return <Navigate to="/registration" replace />;
  const step = steps[current];
  const review = step.slug === 'review';

  const setAnswer = (target, id, value) => {
    setValues((previous) => {
      const kept = earlierAnswers(target);
      const next = { ...(previous[target.id] ?? kept), [id]: value };
      const marks = { ...next[REANSWERED] };
      delete marks[id];
      const question = questionById(id);
      if (question && CONSENT_KINDS.includes(question.kind)) {
        // Each consent choice records the words it was made under. Clearing
        // it keeps the earlier answer under its earlier words.
        if (value !== null && value !== undefined) marks[id] = wordingOf(question);
        else if (Object.hasOwn(kept, id)) next[id] = kept[id];
        else delete next[id];
      }
      next[REANSWERED] = marks;
      return { ...previous, [target.id]: next };
    });
    setErrors((previous) => {
      if (!previous[target.id]?.[id]) return previous;
      const { [id]: _cleared, ...rest } = previous[target.id];
      return { ...previous, [target.id]: rest };
    });
  };

  function showErrors(target, fieldErrors) {
    setErrors((previous) => ({ ...previous, [target.id]: fieldErrors }));
    setErrorTick((value) => value + 1);
  }

  async function sendSave(attempt) {
    const { target, request, submittedForm, submittedStep, next } = attempt;
    const send = { attempt };
    saveRef.current = send;
    setSaving(send);
    setSaveUnconfirmed(null);
    try {
      const result = await saveRegistrationAnswers(request);
      if (saveRef.current !== send) return;
      // A connection can drop after the response headers. The API client
      // returns an empty object when it cannot parse a successful response.
      if (result?.formRevision !== request.formRevision || result.answerRevision !== (request.expectedAnswerRevision ?? 0) + 1
          || !result.answers || typeof result.answers !== 'object' || Array.isArray(result.answers)) {
        setSaveUnconfirmed(attempt);
        return;
      }
      const { answers, formRevision, answerRevision } = result;
      // Keep the questions as answered even if the live form has changed,
      // an unchanged answer's earlier question and the snapshots of answers
      // to removed questions, as the server does.
      const { questions } = savedAnswerRecord(submittedForm, data.saved[target.id], request.answers, request.reanswered, request.language);
      data.setSaved(target.id, { answers, formRevision, answerRevision, questions, holderAsked: holderQuestionsOn(submittedForm) });
      if (answers.directoryListing) setSavedSetting({ profile, value: answers.directoryListing });
      // The saved record is now the source, which also empties this target's draft.
      setValues(({ [target.id]: _saved, ...rest }) => rest);
      setErrors((previous) => ({ ...previous, [target.id]: {} }));
      setNotice(null);
      if (currentStep.current === submittedStep) navigate(next);
    } catch (error) {
      if (saveRef.current !== send) return;
      if (isUnconfirmedError(error) || error?.status >= 500) {
        setSaveUnconfirmed(attempt);
        return;
      }
      if (error?.code === 'form-changed') {
        setNotice(FORM_CHANGED_NOTE);
        setFormStale(true);
      } else if (error?.code === 'registration-closed') {
        setClosed(true);
      } else if (error?.code === 'bad-request' && fieldErrorsOf(error.message)) {
        showErrors(target, fieldErrorsOf(error.message));
      } else {
        setFailure(notSavedWords(error));
      }
    } finally {
      if (saveRef.current === send) {
        saveRef.current = null;
        setSaving(null);
      }
    }
  }

  function goNext() {
    if (saveRef.current || saveUnconfirmed || review) return;
    const { target } = step;
    setFailure(null);
    const record = saved[target.id];
    const draft = valuesFor(target);
    const stale = staleFor(target);
    if (stale.length) {
      // Stop once and drop the stale choices, so the page shows what a save
      // would keep: the saved answer, or no answer.
      setValues((previous) => {
        const next = { ...previous[target.id] };
        const marks = { ...next[REANSWERED] };
        for (const id of stale) {
          delete marks[id];
          if (Object.hasOwn(record?.answers ?? {}, id)) next[id] = record.answers[id];
          else delete next[id];
        }
        return { ...previous, [target.id]: { ...next, [REANSWERED]: marks } };
      });
      showErrors(target, Object.fromEntries(stale.map((id) => [id, STALE_CHOICE])));
      return;
    }
    const reanswered = chosenFor(target, values[target.id]);
    for (const id of standingFor(target)) if (!reanswered.includes(id)) draft[id] = record.answers[id];
    const checked = checkAnswers(draft, form);
    if (!checked.ok) { showErrors(target, checked.errors); return; }
    sendSave({
      target, submittedForm: form, submittedStep: stepSlug, next: hrefFor(steps[current + 1]),
      request: {
        user, ticketId: target.ticketId, account: target.account, answers: checked.answers, language,
        formRevision: readRegistrationForm(form).revision, requestId: crypto.randomUUID(),
        expectedAnswerRevision: record ? (record.answerRevision ?? 0) : null, reanswered,
      },
    });
  }

  return (
    <Shell>
      <div className="grid items-start gap-lg lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
        <StepList steps={steps} current={current} hrefFor={hrefFor} wide={wide} text={text} label={text('Registration steps', 'Pasos de la inscripción')} />
        <section className="min-w-0 space-y-md border-hairline border-rule-hairline bg-surface-alt p-md sm:p-lg" aria-labelledby="registration-step-heading">
          <StepHeading index={current} total={steps.length} title={step.title} headingRef={headingRef} headingId="registration-step-heading" text={text} />
          {notice ? <p role="status" className={noteClass}>{say(notice)}</p> : null}
          {failure ? <p role="alert" className="font-data text-caption text-danger">{say(failure)}</p> : null}
          {saveUnknown ? (
            <div className="space-y-xs">
              <p role="status" className={noteClass}>{text('We don’t know whether your answers were saved. Your entries are still on this page.', 'No sabemos si tus respuestas se guardaron. Lo que escribiste sigue en esta página.')}</p>
              <button type="button" className={secondaryActionClass} onClick={() => {
                if (saveRef.current === saving) sendSave(saveUnknown);
              }}>{text('Try saving again', 'Intentar guardar de nuevo')}</button>
              {saveUnknown.target.ticketId ? (
                <Link to="/tickets/mine" target="_blank" rel="noopener" className={secondaryActionClass}>{text('View your tickets (opens in a new tab)', 'Ver tus entradas (se abre en una pestaña nueva)')}</Link>
              ) : null}
            </div>
          ) : null}
          {review ? (
            <div className="space-y-lg">
              {allAnswered && !saveUnknown ? <p role="status" className={noteClass}>{text('Your answers are saved. You can change them until registration closes.', 'Tus respuestas están guardadas. Puedes cambiarlas hasta que cierre la inscripción.')}</p> : null}
              {steps.filter((item) => item.target).map((item) => (
                <section key={item.slug} className="space-y-sm">
                  {targets.length > 1 ? <h3 className="font-heading text-h3 font-semibold text-text-primary">{text(item.target.label, item.target.labelEs)}</h3> : null}
                  {saved[item.target.id] ? (
                    <AnswerList form={form} record={recordOf(item.target)} />
                  ) : (
                    <p className="text-body text-text-secondary">
                      {saveUnknown ? text('No saved answers shown.', 'No se muestran respuestas guardadas.') : text('Not saved yet.', 'Todavía sin guardar.')} <Link to={hrefFor(item)} className="font-medium text-accent hover:underline">{text('Answer these questions', 'Responder estas preguntas')}</Link>
                    </p>
                  )}
                </section>
              ))}
            </div>
          ) : (
            <form ref={formRef} noValidate onSubmit={(event) => { event.preventDefault(); goNext(); }}>
              <fieldset disabled={Boolean(saving || saveUnconfirmed)} className="min-w-0">
                <RegistrationQuestionFields
                  key={step.slug}
                  form={form}
                  values={valuesFor(step.target)}
                  errors={errors[step.target.id]}
                  reworded={rewordedFor(step.target)}
                  withdrawn={offeredAnswers(draftFor(step.target), form).withdrawn}
                  publicDirectory={publicDirectory}
                  onChange={(id, value) => setAnswer(step.target, id, value)}
                />
              </fieldset>
            </form>
          )}
          <StepPager
            text={text}
            previous={steps[current - 1]}
            next={review || saving || saveUnconfirmed ? null : steps[current + 1]}
            hrefFor={hrefFor}
            backClass={secondaryActionClass}
            nextClass={primaryActionClass}
            onNext={goNext}
            last={review ? <Link to="/dashboard" className={primaryActionClass}>{text('Back to your dashboard', 'Volver a tu panel')}</Link>
              : saving && !saveUnknown ? <p role="status">{text('Saving your answers…', 'Guardando tus respuestas…')}</p> : null}
          />
        </section>
      </div>
      {missingTickets}
    </Shell>
  );
}

function NothingToAnswer() {
  const { text } = usePublicLanguage();
  return (
    <EmptyState
      page
      title={text('Nothing to answer', 'No hay nada que responder')}
      description={text('The organizers have not asked any registration questions.', 'Los organizadores no tienen preguntas de inscripción.')}
      action={<Link to="/dashboard" className={primaryActionClass}>{text('Go to your dashboard', 'Ir a tu panel')}</Link>}
    />
  );
}
