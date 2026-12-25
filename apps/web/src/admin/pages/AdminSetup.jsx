// "Set up your event" (ADR 0007): client tasks and read-only hosting status.
// One step shows at a time, at its own address (/admin/setup/<slug>), with a
// list of every step beside it and Back and Next under it. /admin/setup
// opens the first step that is not done.
//
// THE STATE COMES FROM THE SERVER. The page calls webMcpCheckEventReadiness
// (functions/src/admin/webMcpDiagnostics.cjs), which runs the same policy as
// `init-event.cjs --check` (shared/readiness). The page never decides that a
// row is met. It only says what each row means and where to go
// (../setupSteps.js). `init-event.cjs --check` stays the launch gate.
// The mailing-address status is advisory and does not enter that gate.
//
// TWO WRITES on this page. The placeholder step hides starter blocks and the
// pages they leave empty (SetupPlaceholderBlocks.jsx). The legal sign-off: an
// operator confirms
// that counsel approved the privacy policy and terms, and the page saves
// `legal.reviewRequired: false` through updateEventConfig, the endpoint the
// Event settings form uses. config/event merges, so the save changes only
// that field.
//
// THE STEPPER PARTS are shared with the public forms
// (components/forms/Stepper.jsx, ADR 0008 §1).
//
// ONE FILLED ACTION: Next is the step's filled control, except on the legal
// step for an operator, where Approve is the work and Next steps back to the
// secondary style. The status line under the title holds its place from the
// first frame ("Checking the setup…", then "2 of 6 steps done").
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { StepHeading, StepList, StepPager, resolveStep, useStepHeadingFocus } from '../../components/forms/Stepper.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useMediaQuery } from '../../lib/viewport.js';
import { useAdminApi } from '../adminApi.js';
import { settingsConflict } from '../settingsChanges.js';
import { ADMIN_DESKTOP_VIEWPORT } from '../AdminLayout.jsx';
import { OWNER_WORDS, firstOpenStep, joinSetupSteps } from '../setupSteps.js';
import {
  CheckboxField,
  FieldError,
  Notice,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, { AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import SetupPlaceholderBlocks from '../components/SetupPlaceholderBlocks.jsx';

const stepPath = (step) => `/admin/setup/${step.slug}`;

/** The legal sign-off: a confirmation box and one save. Operators only. */
function LegalSignOff({ onSaved }) {
  const call = useAdminApi();
  const { eventConfig, liveEventConfig } = useEventConfig();
  const [confirmed, setConfirmed] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const busyRef = useRef(false);

  const save = async () => {
    if (busyRef.current) return;
    if (!confirmed) {
      setMissing(true);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const reviewRequired = (liveEventConfig ?? eventConfig)?.legal?.reviewRequired ?? null;
      await call('updateEventConfig', {
        event: {
          changes: { legal: { reviewRequired: false } },
          expected: { legal: { reviewRequired } },
        },
      });
      await onSaved();
    } catch (err) {
      setError(settingsConflict(err) ?? new Error('The legal review could not be approved. Try again.'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-xs">
      <CheckboxField
        label="Our counsel reviewed and approved the privacy policy and the terms."
        checked={confirmed}
        onChange={(next) => {
          setConfirmed(next);
          if (next) setMissing(false);
        }}
        aria-invalid={missing || undefined}
        aria-errormessage={missing ? 'setup-legal-missing' : undefined}
      />
      <FieldError id="setup-legal-missing" message={missing ? 'Tick the box to confirm the review first.' : null} />
      <div>
        <button
          type="button"
          className={primaryButtonClass}
          onClick={save}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
        >
          <BusyLabel busy={busy} pending="Saving the approval…">Approve</BusyLabel>
        </button>
      </div>
      {error ? <Notice tone="error" message={error.message} /> : null}
    </div>
  );
}

/** One step: its place, title, state, owner, what to do, and where to go. */
function SetupStep({ steps, index, isOperator, onSaved, headingRef }) {
  const step = steps[index];
  const previous = steps[index - 1];
  const next = steps[index + 1];
  const links = step.links.filter((link) => !link.operator || isOperator);
  const signOff = !step.ready && step.id === 'legal' && isOperator;
  return (
    <section className="admin-setup-detail admin-panel rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md" aria-labelledby="setup-step-heading">
      <StepHeading index={index} total={steps.length} title={step.title} headingRef={headingRef} headingId="setup-step-heading" tier="admin" />
      <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
        <StatusBadge tone={step.ready ? 'ok' : 'caution'}>{step.ready ? 'Done' : 'To do'}</StatusBadge>
        <p className="text-admin-sm text-admin-ink-secondary">Who does this: {OWNER_WORDS[step.owner] ?? OWNER_WORDS.host}</p>
      </div>
      <p className="text-admin-base text-admin-ink">{step.ready ? step.done : step.todo}</p>
      {!step.ready && step.links.length > 0 && links.length === 0 ? (
        <p className="text-admin-sm text-admin-ink-secondary">An operator completes this step.</p>
      ) : null}
      {!step.ready && links.length > 0 ? (
        <div className="flex flex-wrap gap-xs">
          {links.map((link) => <Link key={link.to} to={link.to} className={secondaryButtonClass}>{link.label}</Link>)}
        </div>
      ) : null}
      {signOff ? <LegalSignOff onSaved={onSaved} /> : null}
      {!step.ready && step.id === 'seeded' ? <SetupPlaceholderBlocks onChanged={onSaved} /> : null}
      <StepPager
        previous={previous}
        next={next}
        hrefFor={stepPath}
        backClass={secondaryButtonClass}
        nextClass={signOff ? secondaryButtonClass : primaryButtonClass}
        tier="admin"
      />
    </section>
  );
}

export default function AdminSetup() {
  const call = useAdminApi();
  const { isOperator } = useAuth();
  const organization = useEventConfig().features.events === true;
  const { stepSlug } = useParams();
  const wide = useMediaQuery(ADMIN_DESKTOP_VIEWPORT);
  const [checks, setChecks] = useState(null);
  const [mailingAddressReady, setMailingAddressReady] = useState(null);
  const [error, setError] = useState(null);
  // What the placeholder step left out. The step drops its list when it is done.
  const [leftOut, setLeftOut] = useState(null);
  // Busy from the first frame, so the status line says so before the mount
  // effect starts the check.
  const [busy, setBusy] = useState(true);
  const busyRef = useRef(false);
  const headingRef = useStepHeadingFocus(stepSlug);
  // A successful Try again removes itself; the focus then goes to Check again.
  const checkButton = useRef(null);
  const refocus = useRef(false);

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await call('webMcpCheckEventReadiness', {});
      setChecks([result?.checks?.items, result?.setup].flatMap((rows) => (Array.isArray(rows) ? rows : [])));
      setMailingAddressReady(typeof result?.mailingAddressReady === 'boolean' ? result.mailingAddressReady : null);
      setError(null);
    } catch {
      setError(new Error('The setup could not be checked. Try again.'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [call]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // Only when the focus fell to the page with the removed button; a person
    // who moved on to another control keeps their place.
    const dropped = !document.activeElement || document.activeElement === document.body;
    if (checks && dropped) checkButton.current?.focus();
  }, [busy, checks]);

  const rows = checks ? joinSetupSteps(checks, organization) : [];
  const steps = rows.filter((row) => row.owner === 'you');
  const hosting = rows.filter((row) => row.owner === 'host');
  if (checks) hosting.push({
    id: 'mailing-address',
    title: 'Email mailing address',
    ready: mailingAddressReady === true,
    done: 'A mailing address is set for announcement and reminder emails.',
    todo: mailingAddressReady === null
      ? 'The mailing address could not be checked. Select Check again.'
      : 'Announcements and reminders need your mailing address in the email footer. Contact the Event Runner team to set it.',
  });
  const doneCount = steps.filter((step) => step.ready).length;
  const clientDone = steps.length > 0 && doneCount === steps.length;
  const allDone = rows.length > 0 && rows.every((row) => row.ready) && !error && !busy;
  const { index: current, unknown } = resolveStep(steps, stepSlug, firstOpenStep(steps));
  const listed = steps.map((step) => ({ ...step, state: step.ready ? 'done' : 'todo' }));

  if (checks && unknown) return <Navigate to="/admin/setup" replace />;

  return (
    <div className="admin-setup flex flex-col gap-md">
      <AdminPageHeader
        title={organization ? 'Set up your site' : 'Set up your event'}
        identifiers={checks ? `${doneCount} of ${steps.length} steps done` : error ? 'The setup could not be checked.' : 'Checking the setup…'}
        description="Finish these steps before you share your site."
        actions={
          <button
            ref={checkButton}
            type="button"
            className={secondaryButtonClass}
            onClick={refresh}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
          >
            <BusyLabel busy={busy} pending="Checking the setup…">Check again</BusyLabel>
          </button>
        }
      />

      {!checks && !error ? <AdminLoadingState label="Checking the setup steps…" rows={6} /> : null}
      {error && checks ? (
        <Notice tone="caution" message="The setup could not be checked. Showing the last results; check your connection and try again." />
      ) : null}
      {error && !checks ? (
        <Notice tone="error" message={`${error.message} `}>
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => {
              if (!busyRef.current) refocus.current = true;
              refresh();
            }}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
          >
            <BusyLabel busy={busy} pending="Checking the setup…">Try again</BusyLabel>
          </button>
        </Notice>
      ) : null}
      {leftOut ? <Notice tone="ok" message={leftOut} /> : null}
      {allDone ? (
        <Notice tone="ok" message="Your setup tasks and launch checks are ready. Your site is ready to share." />
      ) : null}
      {clientDone && !allDone && !error && !busy ? (
        <Notice tone="caution" message="Your setup tasks are done. Awaiting Event Runner setup before you share your site." />
      ) : null}

      {checks && current !== -1 ? (
        <div className="admin-setup-layout">
          <StepList steps={listed} current={current} hrefFor={stepPath} wide={wide} label="Setup steps" tier="admin" />
          <SetupStep
            steps={steps}
            index={current}
            isOperator={isOperator}
            onSaved={(message) => {
              setLeftOut(message ?? null);
              return refresh();
            }}
            headingRef={headingRef}
          />
        </div>
      ) : null}
      {hosting.length > 0 ? (
        <section className="admin-panel flex min-w-0 flex-col rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-md" aria-labelledby="setup-hosting-heading">
          <div className="border-admin-rule-hairline border-b-admin-hairline pb-sm">
            <h2 id="setup-hosting-heading" className="font-admin-ui text-admin-lg font-bold text-admin-ink">Hosting status</h2>
            <p className="mt-3xs text-admin-sm text-admin-ink-secondary">The Event Runner team manages these checks.</p>
          </div>
          <ul className="flex flex-col" aria-label="Hosting checks">
            {hosting.map((check) => (
              <li key={check.id} className="admin-setup-hosting-row flex flex-col gap-2xs border-admin-rule-hairline py-sm [&+&]:border-t-admin-hairline">
                <div className="flex flex-wrap items-center justify-between gap-xs">
                  <h3 className="text-admin-base font-semibold text-admin-ink">{check.title}</h3>
                  <StatusBadge tone={check.ready ? 'ok' : 'caution'}>{check.ready ? 'Ready' : 'Awaiting Event Runner setup'}</StatusBadge>
                </div>
                <p className="text-admin-base text-admin-ink">{check.ready ? check.done : check.todo}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
