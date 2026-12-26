import PageHeading from '../PageHeading.jsx';
import { CONSOLE_BUILD_PHASES, CONSOLE_REQUEST_GROUPS } from 'shared/consoleRequest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { callApi } from '../api.js';
import LoadingState from '../LoadingState.jsx';
import WaitingBuddy from '../WaitingBuddy.jsx';
import IconControl from '../IconControl.jsx';
import ConnectionPanel, { ConnectionNotice } from '../setup/ConnectionPanel.jsx';
import { PROVIDER_COPY } from '../setup/connections.js';
import { ANSWER_STEPS, BUILD_FAILED_LABEL, STATUS_LABELS, TICKET_CHOICES, isSmallEventsSite, requestTitle, setupPath, statusPath, stepById } from '../setup/steps.js';
import { formatDate, hostName } from '../text.js';
import BusyButton from '../BusyButton.jsx';
import { ViewOnlyLine } from './review/HostingOnly.jsx';

const REFRESH_MS = 30000;
const BUILD_REFRESH_MS = 5000;
const BUILD_PHASE_ENDS = CONSOLE_BUILD_PHASES.map((_, index) =>
  CONSOLE_BUILD_PHASES.slice(0, index + 1).reduce((count, phase) => count + phase.steps.length, 0));

/** The plain steps (ADR 0007), and the statuses that reach each one. */
const STAGES = [
  { label: 'Answer the setup questions and accept the agreement', reached: CONSOLE_REQUEST_GROUPS.editable },
  { label: 'We are building your site', reached: CONSOLE_REQUEST_GROUPS.building },
  { label: 'Your site is ready', reached: CONSOLE_REQUEST_GROUPS.built },
];

function Stages({ app }) {
  const at = STAGES.findIndex((stage) => stage.reached.includes(app.status));
  // The last stage is an end state: once reached, the whole list is done.
  const finished = at === STAGES.length - 1;
  return (
    <ol className="stages">
      {STAGES.map((stage, i) => {
        const stopped = i === at && app.build?.failed && ((!app.build.needsHelp && app.build.needsReconnect) || app.operator || app.viewOnly);
        let state = 'Not started';
        if (i < at) state = 'Done';
        if (i === at) state = stopped ? 'Did not finish' : app.build?.waiting ? 'Waiting' : 'Now';
        if (finished && i === at) state = 'Done';
        const now = i === at && !finished;
        return (
          <li key={stage.label} className={`stage ${now ? 'now' : ''} ${state === 'Done' ? 'done' : ''}`.trim()}
            aria-current={i === at ? 'step' : undefined}>
            <svg className="stage-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <circle cx="12" cy="12" r="9" />
              {state === 'Done' ? <path d="m8 12 3 3 5-6" /> : null}
              {now ? <circle className="stage-current-dot" cx="12" cy="12" r="3" /> : null}
            </svg>
            <span className="stage-label">{stopped ? 'We started building your site' : stage.label}</span>
            <span className="tag">{state}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** A first Stripe connection from the site's own admin (console/functions/src/siteStripe.cjs), until the site sells with Stripe. */
const STRIPE_START = {
  moving: 'Stripe is connected. We are moving the site from spreadsheet tickets to Stripe. Until that is done, the site goes on with spreadsheet tickets.',
  changing: 'Stripe is connected. The site is changing from spreadsheet tickets to Stripe now.',
  saved: 'Stripe is connected and saved. The site changes from spreadsheet tickets to Stripe with its next update.',
  failed: 'Stripe is connected, but we could not finish. The site goes on with spreadsheet tickets. An Owner can try again on the Ticketing page of the site.',
};

function elapsedBuildTime(minutes) {
  if (minutes === 0) return 'less than a minute';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : '', rest ? `${rest} ${rest === 1 ? 'minute' : 'minutes'}` : '']
    .filter(Boolean).join(' ');
}

/** Show the provisioner's progress and the next build stage. */
function BuildUnderway({ app, restarted }) {
  const current = app.build?.current;
  const at = current ? CONSOLE_BUILD_PHASES.findIndex((phase) => phase.steps.includes(current)) : -1;
  const now = CONSOLE_BUILD_PHASES[at]?.label || 'Starting the build';
  const next = !current || at >= 0 ? CONSOLE_BUILD_PHASES[at + 1]?.label : null;
  const total = CONSOLE_BUILD_PHASES.length;
  const done = BUILD_PHASE_ENDS.filter((end) => (app.build?.done ?? 0) >= end).length;
  const step = at + 1;
  const elapsed = app.build?.elapsedMinutes;
  let update = 'If something goes wrong, the Event Runner team gets the details right away.';
  if (app.build?.waiting) update = 'Your web address needs more time. The Event Runner team will check it again.';
  if (app.build?.delayed) update = 'We are still working on your site. Some builds take longer.';
  if (app.build?.retrying) update = 'We hit a problem and are trying again automatically. The Event Runner team already has the details.';
  return (
    <aside className="note build-note" role="note">
      <WaitingBuddy />
      <div className="stack">
        <p className="note-title">You can close this page</p>
        <p>Builds usually take about an hour. {app.myRole === 'owner' ? 'We will email you' : 'We will email your team owners'} when your site is ready.</p>
        {restarted ? <p>The build started again. Completed setup is being checked again, so the count starts again.</p> : null}
        <p role="status" aria-atomic="true">{step > 0 ? `Step ${step} of ${total}. ` : `0 of ${total} steps done. `}Now: {now}.{next ? ` Next: ${next}.` : ''}</p>
        <progress className="build-progress" aria-label="Build progress" value={done} max={total} />
        {elapsed !== undefined ? <p>Time since setup started: {elapsedBuildTime(elapsed)}.</p> : null}
        <p className="build-update" aria-live="polite">{update}</p>
        <ol className="build-steps" aria-label="Build steps">
          {CONSOLE_BUILD_PHASES.map((phase, i) => {
            const state = i < done ? 'done' : i === at ? 'now' : 'later';
            return (
              <li key={phase.label} className={`build-step ${state}`} aria-current={state === 'now' ? 'step' : undefined}>
                <svg className="build-step-mark" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                  <circle cx="10" cy="10" r="7.5" />
                  {state === 'done' ? <path d="m6.5 10 2.5 2.5 4.5-5" /> : null}
                  {state === 'now' ? <circle className="build-step-dot" cx="10" cy="10" r="3" /> : null}
                </svg>
                <span>{phase.label}<span className="visually-hidden">{state === 'done' ? ', done' : state === 'now' ? ', happening now' : ''}</span></span>
              </li>
            );
          })}
        </ol>
      </div>
    </aside>
  );
}

const PROVIDERS = TICKET_CHOICES.filter((choice) => choice.connect).map((choice) => choice.value);

/** A result stays at its action; recovery only refreshes the current record. */
function ActionNotice({ result, onRefresh, refreshing, focus = false }) {
  const element = useRef(null);
  useEffect(() => {
    if (!result || !element.current) return;
    if (focus && result.kind === 'success') element.current.focus();
    const box = element.current.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) element.current.scrollIntoView?.({ block: 'nearest' });
  }, [result, focus]);
  if (!result) return null;
  return (
    <div className={`message ${result.kind}`} role={result.kind === 'error' ? 'alert' : 'status'} ref={element} tabIndex={-1}>
      <p>{result.message}</p>
      {result.refreshError ? <>
        <p>{result.refreshError}</p>
        <IconControl icon="refresh" label="Refresh request" busy={refreshing} onClick={onRefresh} />
      </> : null}
    </div>
  );
}

/** Withdraw asks once, in place. Cancel returns the focus to Withdraw. */
function Withdraw({ onWithdraw }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = useRef(null);
  if (!asking) {
    return <button type="button" className="button danger" ref={button} onClick={() => setAsking(true)}>Withdraw the request</button>;
  }
  return (
    <div className="confirm" role="group" aria-label="Withdraw the request">
      <span>Withdraw this request? We will not build the site, the web address becomes free, and your signup link stops working. To start again, you need a new link from {hostName()}.</span>
      <BusyButton className="button danger" busy={busy} pending="Withdrawing…"
        onClick={async () => {
          if (busy) return;
          setBusy(true);
          try { if (await onWithdraw()) setAsking(false); } finally { setBusy(false); }
        }}>
        Yes, withdraw
      </BusyButton>
      <button type="button" className="button" disabled={busy} autoFocus onClick={() => { setAsking(false); setTimeout(() => button.current?.focus(), 0); }}>
        Cancel
      </button>
    </div>
  );
}

/**
 * A waiting or failed build, in plain words (#608). Never the error text:
 * the client gets the next step, and the hosting team reads the record.
 * Reconnect comes first when the ticket account is why, so a retry that
 * cannot work does not use up the Owner's daily retries. `reconnect` is the
 * account panel an Owner reconnects with; it sits above Retry.
 */
function BuildRecovery({ app, provider, reconnect, retrying, onRetry, disabled }) {
  const waiting = app.build?.waiting === true;
  const name = provider ? PROVIDER_COPY[provider].name : null;
  const needsHostingTeam = waiting || app.build?.needsHelp === true;
  const mayRetry = app.operator || (!needsHostingTeam && Boolean(provider) && app.myRole === 'owner');
  const waitsForAccount = Boolean(provider) && !app.connections[provider].connected;
  const reconnected = app.build?.reconnected === true;
  let words = waiting
    ? 'Your web address needs more time. Select Check again to look for an update.'
    : 'Your site setup did not finish. Select Retry to continue.';
  if (provider) {
    if (needsHostingTeam) words = `Reconnect your ${name} account so the Event Runner team can continue setup.`;
    else if (reconnected) words = `You reconnected your ${name} account. Retry the build to continue.`;
    else words = waitsForAccount
      ? `We did not finish building your site, because we could not use your ${name} account. Reconnect the account below. You can then retry the build.`
      : `We did not finish building your site, because we could not use your ${name} account. Reconnect the account below, then retry the build.`;
  }
  if (app.viewOnly) words = waiting ? 'The web address needs more time.' : 'The site setup did not finish.';
  return (
    <aside className="note stack" role="note">
      <p className="note-title">{provider && needsHostingTeam ? 'Your ticket account needs attention' : waiting ? 'Waiting for your web address' : 'The build did not finish'}</p>
      <p>{words}</p>
      {reconnect}
      {mayRetry && !waitsForAccount ? (
        <div>
          <BusyButton className={reconnect && !reconnected ? 'button' : 'button primary'} busy={retrying} disabled={disabled && !retrying} pending="Starting…" onClick={onRetry}>
            {waiting ? 'Check again' : 'Retry'}
          </BusyButton>
        </div>
      ) : null}
      {!mayRetry && !app.viewOnly && app.myRole !== 'owner' ? <p className="muted">Only an Owner can reconnect an account or retry the build. Ask an Owner on your team to open this page.</p> : null}
    </aside>
  );
}

/** The live state of one request, with the note from the hosting team. */
export default function ApplicationStatus() {
  const { orgId, appId } = useParams();
  const { state } = useLocation();
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [withdrawResult, setWithdrawResult] = useState(null);
  const [retryResult, setRetryResult] = useState(null);
  const [connectionResults, setConnectionResults] = useState({});
  const [refreshing, setRefreshing] = useState('');
  const [retrying, setRetrying] = useState(false);
  const readSequence = useRef(0);
  const observedRun = useRef(null);
  const [restarted, setRestarted] = useState(false);

  const load = useCallback(async ({ quiet = false } = {}) => {
    const sequence = ++readSequence.current;
    try {
      const next = (await callApi('getApplication', { orgId, appId })).application;
      if (sequence === readSequence.current) {
        setApp(next);
        setError('');
      }
      return '';
    } catch (err) {
      if (!quiet && sequence === readSequence.current) setError(err.message);
      return err.message;
    }
  }, [orgId, appId]);

  useEffect(() => {
    load();
    return () => { readSequence.current += 1; };
  }, [load]);

  const status = app?.status;
  const buildFailed = app?.build?.failed === true;
  const buildWaiting = app?.build?.waiting === true;
  // Paused or failed builds can resume externally; only terminal statuses stop.
  useEffect(() => {
    if (!status || [...CONSOLE_REQUEST_GROUPS.built, ...CONSOLE_REQUEST_GROUPS.closed, 'archived'].includes(status)) return undefined;
    const delay = !buildFailed && !buildWaiting && CONSOLE_REQUEST_GROUPS.building.includes(status) ? BUILD_REFRESH_MS : REFRESH_MS;
    let live = true;
    let timer;
    const wait = () => {
      clearTimeout(timer);
      if (live && document.visibilityState === 'visible') timer = setTimeout(poll, delay);
    };
    const poll = async () => {
      await load();
      wait();
    };
    // A hidden tab reads nothing. A person who comes back sees the current step at once.
    const seen = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') poll();
    };
    wait();
    document.addEventListener('visibilitychange', seen);
    return () => { live = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [load, status, buildFailed, buildWaiting]);

  const runStartedAt = app?.build?.startedAt;
  const hasBuildProgress = Boolean(app?.build?.current || app?.build?.done);
  const requestId = app?.id;
  useEffect(() => {
    if (observedRun.current?.id !== requestId) {
      observedRun.current = null;
      setRestarted(false);
    }
    if (!runStartedAt || (!observedRun.current && !hasBuildProgress)) return;
    if (observedRun.current && observedRun.current.startedAt !== runStartedAt) setRestarted(true);
    observedRun.current = { id: requestId, startedAt: runStartedAt };
  }, [requestId, runStartedAt, hasBuildProgress]);

  async function withdraw() {
    if (withdrawResult?.kind === 'success') return false;
    setWithdrawResult(null);
    try {
      await callApi('withdrawApplication', { orgId, appId, expectedVersion: app?.confirmationVersion });
      setApp((current) => ({ ...current, status: 'withdrawn', canWithdraw: false, canEdit: false, canAccept: false }));
      setWithdrawResult({ kind: 'success', message: 'You withdrew the request.' });
      const problem = await load({ quiet: true });
      setWithdrawResult({ kind: 'success', message: 'You withdrew the request.',
        refreshError: problem ? `The request is withdrawn, but we could not refresh its details. ${problem}` : '' });
      return true;
    } catch (err) {
      setWithdrawResult({ kind: 'error', message: err.message });
      return false;
    }
  }

  async function retry() {
    if (retrying || retryResult?.refreshError) return;
    setRetryResult(null);
    setRetrying(true);
    try {
      const { started, stillBuilding, needsHelp } = await callApi('retryBuild', { orgId, appId });
      const problem = await load({ quiet: true });
      let message = 'The build did not start. Try again in a few minutes.';
      if (started) message = 'We started the build again.';
      if (stillBuilding) message = 'Still building. You can close this page and check back later.';
      if (needsHelp) message = 'The hosting team is working on your site.';
      setRetryResult({ kind: started || stillBuilding || needsHelp ? 'success' : 'error', message,
        refreshError: problem ? `We could not refresh the request. ${problem}` : '' });
    } catch (err) {
      setRetryResult({ kind: 'error', message: err.message });
    } finally {
      setRetrying(false);
    }
  }

  async function refreshResult(key) {
    setRefreshing(key);
    const problem = await load({ quiet: true });
    const update = (current) => current ? { ...current, refreshError: problem ? `We could not refresh the request. ${problem}` : '' } : current;
    if (key === 'withdraw') setWithdrawResult(update);
    else if (key === 'retry') setRetryResult(update);
    else setConnectionResults((current) => ({ ...current, [key]: update(current[key]) }));
    setRefreshing('');
  }

  async function refreshConnection(provider) {
    const problem = await load({ quiet: true });
    if (problem) setConnectionResults((current) => ({ ...current, [provider]: {
      ...(current[provider] || { kind: 'success', message: 'The account change is saved.' }),
      refreshError: `The change is saved, but we could not refresh the request. ${problem}`,
    } }));
  }

  if (!app) return error ? <div className="console-workspace"><p className="message error" role="alert">{error}</p><IconControl icon="refresh" label="Refresh request" onClick={() => load()} /></div> : <LoadingState long className="console-workspace" onRetry={load}>Loading your request.</LoadingState>;

  const title = requestTitle(app.answers) || 'New event site';
  const closed = [...CONSOLE_REQUEST_GROUPS.closed, 'archived'].includes(app.status);
  // A site for small events sells no tickets, whatever was chosen before the client changed the kind.
  const choice = isSmallEventsSite(app.answers) ? 'none' : app.answers.tickets.choice;
  const accounts = PROVIDERS.filter((provider) => connectionResults[provider] || app.connections[provider].connected || app.connections[provider].unfinished || (provider === choice && !closed));
  const recoverable = buildFailed || buildWaiting;
  const reconnectProvider = recoverable && app.build.needsReconnect && PROVIDERS.includes(choice) ? choice : null;
  const hostingTeam = app.operator || app.viewOnly;
  const hostingTeamHandling = buildFailed && !reconnectProvider && !hostingTeam;
  const showPlatformStatus = buildFailed && (hostingTeamHandling || (app.build.needsHelp && !hostingTeam));
  const canReconnect = Boolean(reconnectProvider) && app.myRole === 'owner';
  const accountPanel = (provider) => (
    <div className="section" key={provider}>
      <fieldset className="application-account-controls" disabled={Boolean(connectionResults[provider]?.refreshError)}>
      <ConnectionPanel
        provider={provider}
        orgId={orgId}
        appId={appId}
        connections={app.connections}
        errors={provider === choice ? app.errors : {}}
        // Once the answers are frozen, only the account they chose can connect, and only to recover a failed build.
        canConnect={(app.connections.canChange && app.canEdit && (provider === choice || app.connections[provider].connected || app.connections[provider].unfinished)) || (canReconnect && provider === reconnectProvider)}
        connectLabel={provider === reconnectProvider && canReconnect ? 'Reconnect' : undefined}
        needsReconnect={provider === reconnectProvider && app.build.needsReconnect === true && app.build.reconnected !== true}
        myRole={app.myRole}
        returnPath={statusPath(orgId, appId)}
        onConnections={() => refreshConnection(provider)}
        onNotice={(message) => setConnectionResults((current) => ({ ...current, [provider]: { kind: 'success', message } }))}
      />
      </fieldset>
      {provider === 'stripe' && app.connections.stripe.connected && STRIPE_START[app.stripeStart]
        ? <p className={app.stripeStart === 'failed' ? 'message error' : 'message'}>{STRIPE_START[app.stripeStart]}</p> : null}
      <ActionNotice result={connectionResults[provider]} onRefresh={() => refreshResult(provider)} refreshing={refreshing === provider} />
    </div>
  );
  const underway = CONSOLE_REQUEST_GROUPS.building.includes(app.status) && !recoverable;
  const waitingForTeam = buildWaiting && !hostingTeam && !reconnectProvider;
  const live = CONSOLE_REQUEST_GROUPS.built.includes(app.status);
  const webUrl = app.publicBase === undefined && app.address ? `https://${app.address}` : app.publicBase;
  const webAddress = app.publicBase ? app.publicBase.slice('https://'.length) : app.address;
  return (
    <section aria-labelledby="status-title" className="console-workspace application-workspace">
      <div className={`application-layout${closed ? ' application-closed' : ''}`}>
        <div className="application-summary">
          <header className="workspace-heading">
            <PageHeading id="status-title" tabIndex={-1}>{title}</PageHeading>
            <p className="lead application-state">{showPlatformStatus ? 'Setting up your site' : buildWaiting ? 'Waiting for your web address' : buildFailed ? BUILD_FAILED_LABEL : STATUS_LABELS[app.status]}</p>
          </header>
          {/* The address shows once the site answers there, so nobody opens it to a hosting error page mid-build. */}
          {live && webUrl ? (
            <p className="application-address"><span>Web address</span><strong><a href={webUrl}>{webAddress}</a></strong></p>
          ) : null}

          {app.viewOnly ? <ViewOnlyLine /> : null}
          <ConnectionNotice message={state?.connectionMessage} />
          {error ? <p className="message error" role="alert">{error}</p> : null}

          {state?.copyFailed ? <p className="message error">We could not email your copy of the agreement. Your acceptance is saved, and you can read it below.</p> : null}
          {hostingTeamHandling ? <p className="message" role="status">We are still setting up your site. There is nothing you need to do.</p> : null}
          {recoverable && !hostingTeamHandling && !waitingForTeam ? <BuildRecovery app={app} provider={reconnectProvider} reconnect={canReconnect ? accountPanel(reconnectProvider) : null} retrying={retrying} onRetry={retry} disabled={Boolean(retryResult?.refreshError)} /> : null}
          <ActionNotice result={retryResult} onRefresh={() => refreshResult('retry')} refreshing={refreshing === 'retry'} />
          {underway || waitingForTeam ? <BuildUnderway app={app} restarted={restarted} /> : null}
          {app.status === 'declined' && app.note ? (
            <aside className="note" role="note">
              <p className="note-title">Note from {hostName()}</p>
              <p className="pre">{app.note}</p>
            </aside>
          ) : null}

          {closed ? (
            <p>{app.status === 'withdrawn' ? `This request is withdrawn. We will not build this site. To start again, ask ${hostName()} for a new signup link.` : 'This request is closed.'}</p>
          ) : null}

          <div className="application-actions">
            {live && webUrl ? (
              <p><a className="button primary" href={new URL('admin', app.publicBase || `${webUrl}/`).href}>Open your admin panel</a></p>
            ) : null}
            {app.canEdit ? (
              <p><Link className="button primary" to={setupPath(orgId, appId, stepById(ANSWER_STEPS.find((id) => !app.progress[id]) || 'review'))}>Continue the setup</Link></p>
            ) : null}
            <p><Link className="button" to={`/organizations/${orgId}`}>Back to your event sites</Link></p>
          </div>
          <p className="muted">Questions? Email <a href="mailto:info@eventrunner.org">info@eventrunner.org</a>.</p>
        </div>
        {closed ? null : (
          <aside className="application-progress" aria-labelledby="progress-title">
            <h2 id="progress-title">Setup progress</h2>
            <Stages app={app} />
          </aside>
        )}
        <div className="application-details">
          {app.acceptance ? (
            <section className="application-agreement" aria-labelledby="accepted-agreement-title">
              <h2 id="accepted-agreement-title">Agreement</h2>
              <p className="muted">{app.acceptance.name} accepted the agreement on {formatDate(app.acceptance.at)}. <Link to={`${statusPath(orgId, appId)}/accepted-agreement`}>Read the agreement</Link>.</p>
            </section>
          ) : null}
          {accounts.filter((provider) => !(canReconnect && provider === reconnectProvider)).map(accountPanel)}
          {((app.canWithdraw && withdrawResult?.kind !== 'success') || withdrawResult) ? <div className="section">
            {app.canWithdraw && withdrawResult?.kind !== 'success' ? <Withdraw onWithdraw={withdraw} /> : null}
            <ActionNotice result={withdrawResult} onRefresh={() => refreshResult('withdraw')} refreshing={refreshing === 'withdraw'} focus />
          </div> : null}
        </div>
      </div>
    </section>
  );
}
