import PageHeading from '../../PageHeading.jsx';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { callApi } from '../../api.js';
import {
  ANSWER_STEPS, errorsOfStep, isSmallEventsSite, lockedReason, openStepIds, setupPath, statusPath, stepById, stepByPath, stepsFor,
} from '../../setup/steps.js';
import { saveStatusText, useAutosave } from '../../setup/useAutosave.js';
import ActionFeedback from '../../ActionFeedback.jsx';
import AgreementStep from './AgreementStep.jsx';
import EmailStep from './EmailStep.jsx';
import EventStep, { browserTimeZone, NEW_DAY } from './EventStep.jsx';
import OrganizationStep from './OrganizationStep.jsx';
import OrganizerStep from './OrganizerStep.jsx';
import ReviewStep, { Problems } from './ReviewStep.jsx';
import SiteStep from './SiteStep.jsx';
import TeamStep from './TeamStep.jsx';
import TicketsStep from './TicketsStep.jsx';
import LoadingState from '../../LoadingState.jsx';
import IconControl from '../../IconControl.jsx';
import StepList from '../../setup/StepList.jsx';
import useWide from '../../useWide.js';
import { rememberReturn, useAuth } from '../../auth.jsx';
import KeptAnswer from '../../setup/KeptAnswer.jsx';
import { clearRequestKeptAnswers, readKeptAnswer } from '../../setup/keptAnswers.js';
import { fieldId, StepErrorFocus } from '../../setup/Field.jsx';

const WebAddressStep = lazy(() => import('./WebAddressStep.jsx'));

const STEP_VIEWS = {
  site: SiteStep,
  organization: OrganizationStep,
  event: EventStep,
  organizer: OrganizerStep,
  webAddress: WebAddressStep,
  tickets: TicketsStep,
  email: EmailStep,
};

function useApplication(orgId, appId) {
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const readSequence = useRef(0);
  const reload = useCallback(async () => {
    const sequence = ++readSequence.current;
    setReading(true);
    try {
      const { application } = await callApi('getApplication', { orgId, appId });
      if (sequence !== readSequence.current) return;
      setApp(application);
      setError('');
    } catch (err) {
      if (sequence !== readSequence.current) return;
      setError(err.message);
      throw err;
    } finally {
      if (sequence === readSequence.current) setReading(false);
    }
  }, [orgId, appId]);
  const retryRead = useCallback(() => { reload().catch(() => {}); }, [reload]);
  useEffect(() => {
    retryRead();
    return () => { readSequence.current += 1; };
  }, [retryRead]);
  return { app, setApp, error, reading, reload, retryRead };
}

/**
 * The application with one step's errors replaced by the server's new ones.
 * The kind of site decides which answers count, so the site step returns every error.
 */
function withStepErrors(app, step, stepErrors) {
  if (step === 'site') {
    const progress = Object.fromEntries(ANSWER_STEPS.map((id) => [id, Object.keys(errorsOfStep(stepErrors, id)).length === 0]));
    return { ...app, errors: stepErrors, progress: { ...app.progress, ...progress, review: Object.keys(stepErrors).length === 0 } };
  }
  const others = Object.fromEntries(Object.entries(app.errors).filter(([path]) => !(path === step || path.startsWith(`${step}.`))));
  return {
    ...app,
    errors: { ...others, ...stepErrors },
    progress: { ...app.progress, [step]: Object.keys(stepErrors).length === 0 },
  };
}

/**
 * The guided setup (ADR 0007): one step per page at its own address,
 * a step list with progress, Back and Next, and autosave as the client
 * types. A teammate can open the same address and continue.
 */
export default function Setup() {
  const { user, signOut } = useAuth();
  const { orgId, appId, step: stepPath } = useParams();
  const requestKey = JSON.stringify([user?.uid, orgId, appId]);
  return <SetupRequest key={requestKey} user={user} signOut={signOut} orgId={orgId} appId={appId} stepPath={stepPath} />;
}

function SetupRequest({ user, signOut, orgId, appId, stepPath }) {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const wide = useWide();
  const location = useLocation();
  const step = stepByPath(stepPath);
  const { app, setApp, error, reading, reload, retryRead } = useApplication(orgId, appId);
  const applicationNow = useRef(app);
  applicationNow.current = app;
  const [preset, setPreset] = useState(null);
  const presetStep = useRef(null);
  const [navigating, setNavigating] = useState(false);
  // The move that waits for a save, or null.
  const pendingMove = useRef(null);
  const actionArea = useRef(null);
  const saveMessage = useRef(null);
  const recoveryPending = useRef(false);
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  // Steps whose last save the server refused (saved: false), for example a
  // taken web address. The server keeps the older answer, so the review
  // holds the request until a new answer saves.
  const [refused, setRefused] = useState(() => []);
  // The same list, readable right after a save inside go().
  const refusedNow = useRef([]);
  const showAll = search.get('check') === '1';
  const fromReview = search.get('from') === 'review' && (ANSWER_STEPS.includes(step?.id) || step?.id === 'team');

  const scope = { userId: user?.uid, orgId, appId };
  const { queue, flush, keepForSignIn, status: saveStatus, error: saveError, failure, signingOut } = useAutosave({
    scope,
    activeStep: step?.id,
    save: (value, options) => callApi('saveApplicationStep', { orgId, appId, step: value.step, answers: value.answers }, options),
    onResult: (result) => {
      const others = refusedNow.current.filter((id) => id !== result.step);
      refusedNow.current = result.saved === false ? [...others, result.step] : others;
      setRefused(refusedNow.current);
      // go() needs the save response before React renders the new errors.
      const saved = (prev) => ({ ...withStepErrors(prev, result.step, result.errors), ...(result.signups ? { signups: result.signups } : {}) });
      applicationNow.current = saved(applicationNow.current);
      setApp(saved);
    },
  });

  async function signInAgain() {
    if (recoveryPending.current) return;
    recoveryPending.current = true;
    setRecovering(true);
    setRecoveryError('');
    try {
      if (!keepForSignIn()) {
        setRecoveryError('Your browser could not keep this answer. Copy it somewhere safe before leaving setup to sign in again.');
        return;
      }
      const returnPath = `${location.pathname}${location.search}${location.hash}`;
      rememberReturn(returnPath);
      await signOut();
      navigate(`/signin?next=${encodeURIComponent(returnPath)}&recovery=1`, { replace: true });
    } catch {
      setRecoveryError('We could not restart sign-in. Try again. Your answer is kept in this tab.');
    } finally {
      recoveryPending.current = false;
      setRecovering(false);
    }
  }

  const onChange = useCallback((value) => {
    if (!step || !ANSWER_STEPS.includes(step.id)) return;
    setPreset(null);
    applicationNow.current = { ...applicationNow.current,
      answers: { ...applicationNow.current.answers, [step.id]: value } };
    setApp(applicationNow.current);
    queue({ step: step.id, answers: value });
  }, [step, setApp, queue]);

  function restoreAnswer(answers) {
    const current = applicationNow.current.answers[step.id];
    const value = { ...current, ...answers };
    if (step.id === 'event') value.venue = { ...current.venue, ...answers.venue };
    onChange(value);
  }

  useEffect(() => {
    if (!app || !step || presetStep.current === step.id) return;
    presetStep.current = step.id;
    // Later edits and explicit recovery own the answer after this preset.
    if (readKeptAnswer(scope, step.id)) return;
    const value = app.answers[step.id];
    let answers;
    if (step.id === 'event') answers = { ...value,
      timezone: value.timezone || browserTimeZone(), days: value.days.length ? value.days : [{ ...NEW_DAY }] };
    if (step.id === 'organizer') answers = { ...value, timezone: value.timezone || browserTimeZone() };
    if (step.id === 'email') answers = { ...value,
      senderName: value.senderName || (isSmallEventsSite(app.answers) ? app.answers.organization.name : app.answers.event.shortName || app.answers.event.name),
      replyTo: value.replyTo || (user?.emailVerified ? user.email : '') };
    if (answers && JSON.stringify(answers) !== JSON.stringify(value)) setPreset({ visit: location.key, step: step.id, answers });
  }, [app, step, location.key, scope, user]);

  const onConnections = useCallback(({ connections, errors }) => {
    // The answer can arrive after a change to small events, which has no Tickets step to show its errors.
    setApp((prev) => ({ ...(isSmallEventsSite(prev.answers) ? prev : withStepErrors(prev, 'tickets', errors)), connections }));
  }, [setApp]);

  const onOwnersNeeded = useCallback((ownersNeeded) => {
    setApp((prev) => (prev.ownersNeeded === ownersNeeded ? prev : { ...prev, ownersNeeded }));
  }, [setApp]);

  // Next checks the latest server errors after saving. Returning to Review
  // skips validation but keeps an answer here until the server saves it.
  const go = useCallback(async (target, action = 'next') => {
    if (pendingMove.current) return;
    const move = {};
    pendingMove.current = move;
    setNavigating(true);
    if (preset?.visit === location.key && preset.step === step?.id && (action === 'next' || action === 'review')) {
      onChange(preset.answers);
    }
    const saved = await flush();
    if (pendingMove.current !== move) return;
    pendingMove.current = null;
    setNavigating(false);
    if (!saved) {
      // A top step link can be far from the save result on a long form.
      actionArea.current?.focus();
      return;
    }
    if (action === 'next' && step?.id === 'review' && !openStepIds(applicationNow.current, refusedNow.current).includes('agreement')) {
      (document.getElementById('review-not-saved') || actionArea.current)?.focus();
      return;
    }
    if (action === 'next' && Object.keys(errorsOfStep(applicationNow.current?.errors, step?.id)).length > 0) {
      navigate(`${setupPath(orgId, appId, step)}?check=1`);
      return;
    }
    if (action !== 'leave' && refusedNow.current.includes(step?.id)) {
      actionArea.current?.focus();
      if (action === 'review') navigate(`${setupPath(orgId, appId, step)}?check=1&from=review`);
      return;
    }
    navigate(target);
  }, [flush, onChange, navigate, orgId, appId, step, preset, location.key]);

  // The fields stay usable while a move waits for its save, because a disabled
  // field drops the focus and a phone then opens no keyboard. Going back to a
  // field means the reader is not done here, so the move is called off.
  function stayHere(event) {
    if (!pendingMove.current || !event.target.closest('input, textarea, select, button, a, label')) return;
    pendingMove.current = null;
    setNavigating(false);
  }

  const stepErrors = useMemo(() => (app && step ? errorsOfStep(app.errors, step.id) : {}), [app, step]);

  if (!step) return <Navigate to={setupPath(orgId, appId, stepById('site'))} replace />;
  if (error && !app) return <ActionFeedback kind="error"><p>{error}</p><IconControl icon="refresh" label="Reload setup" busy={reading} onClick={retryRead} /></ActionFeedback>;
  if (!app) return <LoadingState long onRetry={retryRead}>Loading your setup.</LoadingState>;
  if (!app.canEdit) return <Navigate to={statusPath(orgId, appId)} replace />;
  // The other kind of site has no page here, for example Tickets when there is no conference.
  const steps = stepsFor(app.answers);
  const chosen = Boolean(app.answers.site.kind);
  if (!steps.includes(step)) return <Navigate to={setupPath(orgId, appId, stepById('site'))} replace />;
  const open = openStepIds(app, refused);
  if (!open.includes(step.id)) return <Navigate to={setupPath(orgId, appId, stepById(open.at(-1)))} replace />;

  const index = steps.indexOf(step);
  const previous = open.includes(steps[index - 1]?.id) ? steps[index - 1] : null;
  const next = open.includes(steps[index + 1]?.id) || step.id === 'site' || (step.id === 'review' && refused.length > 0) ? steps[index + 1] : null;
  const View = STEP_VIEWS[step.id];
  const shownErrors = showAll ? stepErrors : {};
  const problemPaths = Object.keys(shownErrors);
  const arrivalProblem = problemPaths.find((path) => `#${fieldId(path)}` === location.hash) ?? problemPaths[0];
  const continueStep = fromReview ? stepById('review') : next;
  const formId = `setup-${step.id}`;
  const continueSetup = () => go(setupPath(orgId, appId, continueStep), fromReview ? 'review' : 'next');

  return (
    <div className="setup">
      <StepList
        wide={wide}
        steps={steps}
        chosen={chosen}
        step={step}
        progress={app.progress}
        open={open}
        ownersNeeded={app.ownersNeeded}
        reason={lockedReason(app, refused)}
        orgId={orgId}
        appId={appId}
        disabled={navigating}
        onGo={(e, target) => { e.preventDefault(); go(setupPath(orgId, appId, target), 'leave'); }}
      />
      <section className="step-body" aria-labelledby="step-title">
        {wide ? <p className="muted">Step {index + 1}{chosen ? ` of ${steps.length}` : ''}</p> : null}
        <div className="step-heading">
          <PageHeading id="step-title" tabIndex={-1}>{step.title}</PageHeading>
          <IconControl icon="close" label="Close setup" to={statusPath(orgId, appId)} aria-disabled={navigating || undefined}
            onClick={(event) => { event.preventDefault(); go(statusPath(orgId, appId), 'leave'); }} />
        </div>
        {error ? <ActionFeedback kind="error"><p>{error}</p><IconControl icon="refresh" label="Reload setup" busy={reading} onClick={retryRead} /></ActionFeedback> : null}
        {View && showAll ? <Problems fields={shownErrors} orgId={orgId} appId={appId} fromReview={fromReview} here={step.id} /> : null}
        <fieldset disabled={signingOut || recovering} className="console-feedback-fields"
          onFocus={stayHere} onInput={stayHere} onClick={stayHere}>
        {View ? (
          <form id={formId} noValidate onSubmit={(event) => { event.preventDefault(); if (continueStep) continueSetup(); }}>
          <KeptAnswer key={`${user?.uid}/${orgId}/${appId}/${step.id}`} scope={scope} step={step.id}
          onUse={restoreAnswer}
          onDone={() => document.querySelector('.step-body input, .step-body select')?.focus()} />
          <Suspense fallback={<LoadingState>Loading your setup.</LoadingState>}>
          <StepErrorFocus path={arrivalProblem} formId={formId} visit={location.key} />
          <View
            value={preset?.visit === location.key && preset.step === step.id ? preset.answers : app.answers[step.id]}
            answers={app.answers}
            errors={shownErrors}
            onChange={onChange}
            app={app}
            orgId={orgId}
            appId={appId}
            flush={flush}
            onConnections={onConnections}
          />
          </Suspense>
          </form>
        ) : null}
        {step.id === 'team' ? <TeamStep orgId={orgId} smallEvents={isSmallEventsSite(app.answers)} onOwnersNeeded={onOwnersNeeded} /> : null}
        {step.id === 'review' ? (
          <ReviewStep
            app={app}
            answers={app.answers}
            errors={app.errors}
            ownersNeeded={app.ownersNeeded}
            refusedSteps={refused}
            orgId={orgId}
            appId={appId}
          />
        ) : null}
        {step.id === 'agreement' ? (
          <AgreementStep
            app={app}
            orgId={orgId}
            appId={appId}
            onRefresh={reload}
            onAccepted={(result) => {
              clearRequestKeptAnswers(scope);
              navigate(statusPath(orgId, appId), { state: { copyFailed: result.copySent === false } });
            }}
          />
        ) : null}
        </fieldset>
        <div className="console-feedback-actions" ref={actionArea} tabIndex={-1} aria-label="Save and continue">
          <div ref={saveMessage} tabIndex={-1} role="group" aria-label="Save status">
          {saveStatus === 'error' || saveStatus === 'unsaved' ? (
            <ActionFeedback kind="error">{saveStatusText(saveStatus, saveError)}</ActionFeedback>
          ) : <p className="save-status" role="status" aria-live="polite">{saveStatus === 'saved' && Object.keys(shownErrors).length > 0
            // A bare "Saved." beside a shown error reads as if the step were done.
            ? 'Saved. Some answers still need attention.' : saveStatusText(saveStatus, saveError)}</p>}
          </div>
          {recoveryError ? <ActionFeedback kind="error">{recoveryError}</ActionFeedback> : null}
          <div className="step-actions">
            {previous ? <button type="button" className="button" disabled={navigating} onClick={() => go(setupPath(orgId, appId, previous), 'leave')}>Back</button> : null}
            {continueStep ? <button type={View ? 'submit' : 'button'} form={View ? formId : undefined}
              className="button primary" disabled={navigating} onClick={View ? undefined : continueSetup}>
              {fromReview ? 'Back to Review' : `Next: ${continueStep.title}`}</button> : null}
            {saveStatus === 'error' && failure?.status === 401 ? (
              <button type="button" className="button" disabled={recovering || navigating} onClick={signInAgain}>Sign in again</button>
            ) : saveStatus === 'error' && ([0, 408, 429].includes(failure?.status) || failure?.status >= 500) ? (
              <button type="button" className="button" disabled={navigating} onClick={async () => { saveMessage.current?.focus(); await flush(); saveMessage.current?.focus(); }}>Save again</button>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
