import PageHeading from '../../PageHeading.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { callApi } from '../../api.js';
import { ROLE_LABELS, formatDate } from '../../text.js';
import { STATUS_LABELS, TICKET_LABELS, formatDateTime } from '../../reviewText.js';
import { isSmallEventsSite, requestTitle } from '../../setup/steps.js';
import HostingOnly, { isNotOperator } from './HostingOnly.jsx';
import ViewOnlyLine from '../../ViewOnlyLine.jsx';
import ReviewActions from './ReviewActions.jsx';
import ReviewAnswers from './ReviewAnswers.jsx';
import ReviewHistory from './ReviewHistory.jsx';
import LoadingState from '../../LoadingState.jsx';
import useLatestRead from '../../useLatestRead.js';
import IconControl from '../../IconControl.jsx';

/** What the page says after a decision, with the email result. */
const DECIDED = Object.freeze({
  closeApplication: 'You closed the request. Its web address is free again if site setup never began.',
  declineApplication: 'You declined the request. Its web address is free again.',
  launchApplication: 'You marked the site as launched.',
});

function decidedMessage(name, result) {
  const done = DECIDED[name];
  return result.mailFailed ? `${done} Some owners did not receive the email. Contact them another way.` : `${done} The owners received an email.`;
}

function Team({ team }) {
  return (
    <>
      <ul className="cards" aria-labelledby="team-title">
        {team.members.map((member) => (
          <li key={member.uid} className="card">
            <span className="card-title break">{member.email}</span>
            <span className="tag">{ROLE_LABELS[member.role] || 'Team member'}</span>
          </li>
        ))}
      </ul>
      {team.invites.length > 0 ? (
        <>
          <h3 id="review-invites-title">Invites waiting for an answer</h3>
          <ul className="cards" aria-labelledby="review-invites-title">
            {team.invites.map((invite) => (
              <li key={invite.id} className="card">
                <span className="card-title break">{invite.email}</span>
                <span className="tag">{ROLE_LABELS[invite.role] || 'Team member'}</span>
                <span className="muted">Link expires {formatDate(invite.expiresAt)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

const BUILD_STATE_LABELS = Object.freeze({
  queued: 'Waiting',
  running: 'In progress',
  waiting: 'Waiting',
  done: 'Finished',
  failed: 'Needs attention',
});

const SETUP_STEP_LABELS = Object.freeze({
  project: 'Hosting',
  firebase: 'Site services',
  'deploy-identity': 'Site access',
  'web-address': 'Web address',
  'sign-in': 'Sign-in',
  email: 'Email',
  tickets: 'Tickets',
  environment: 'Site settings',
  'first-deploy': 'Initial site',
  'mail-webhooks': 'Email delivery',
  'ticket-webhook': 'Ticket delivery',
  seed: 'Content and team',
  certificate: 'Web address certificate',
  'full-deploy': 'Complete site',
  'public-site': 'Public site check',
  ready: 'Team notification',
});

/** The build record, in full. Only the hosting team sees it. */
function BuildRecord({ build, canRetry, viewOnly }) {
  if (!build && !canRetry) return null;
  return (
    <>
      <h2 id="build-title">Site setup</h2>
      {build ? (
        <>
          <p>
            <span className="tag">{BUILD_STATE_LABELS[build.state] || 'In progress'}</span>
            {build.testMode ? <span className="tag">Test mode</span> : null}
          </p>
          {build.error ? (
            <aside className="note" role="note">
              <p className="note-title">Site setup stopped</p>
              <p className="break">{build.error}</p>
              {viewOnly ? null : <p>Review the setup details, correct the problem, then retry.</p>}
            </aside>
          ) : null}
          <ol className="stack" aria-labelledby="build-title">
            {build.steps.map((step) => (
              <li key={step.id}>
                <strong>{SETUP_STEP_LABELS[step.id] || 'Site setup'}</strong>: {BUILD_STATE_LABELS[step.state] || 'In progress'}
                {step.at ? `, ${formatDateTime(step.at)}` : ''}
                {step.detail ? <span className="muted break"> {step.detail}</span> : null}
              </li>
            ))}
          </ol>
          {build.runUrl ? <p><a href={build.runUrl}>View setup details</a></p> : null}
        </>
      ) : null}
      <p><Link to="/review/deployments">Open Deployments{canRetry ? ' to retry the build' : ''}</Link></p>
    </>
  );
}

/** The current acceptance, as the server recorded it. */
function Acceptance({ acceptance }) {
  if (!acceptance) return null;
  return (
    <>
      <h2 id="agreement-title">Agreement</h2>
      <dl className="answers">
        <div className="answer"><dt>Accepted by</dt><dd>{acceptance.name}{acceptance.title ? `, ${acceptance.title}` : ''} ({acceptance.email}), {formatDateTime(acceptance.at)}</dd></div>
        {acceptance.legalName ? <div className="answer"><dt>Legal name</dt><dd>{acceptance.legalName}</dd></div> : null}
        <div className="answer"><dt>Agreement text</dt><dd>{acceptance.kind === 'smallEvents' ? 'Small events' : 'Conference'}</dd></div>
        <div className="answer"><dt>Agreement version</dt><dd>{acceptance.version}</dd></div>
        <div className="answer"><dt>Text fingerprint (SHA-256)</dt><dd className="break">{acceptance.sha256}</dd></div>
        <div className="answer"><dt>Acceptance record</dt><dd className="break">{acceptance.id}</dd></div>
      </dl>
    </>
  );
}

/** One request for review: answers, team, history and the decisions. Hosting team only. */
export default function ReviewApplication() {
  const { appId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [decisionResult, setDecisionResult] = useState(null);
  const [working, setWorking] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);
  // A header refresh can fail before any decision or retry has a result to carry it.
  const [refreshError, setRefreshError] = useState('');
  const inFlight = useRef(false);
  const beginRead = useLatestRead(appId);

  const load = useCallback(async () => {
    const isCurrent = beginRead();
    if (!isCurrent) return null;
    try {
      const result = await callApi('getApplicationForReview', { appId });
      if (!isCurrent()) return null;
      setData(result);
      setLoadError(null);
      return '';
    } catch (err) {
      if (!isCurrent()) return null;
      setLoadError(err);
      return err.message;
    }
  }, [appId, beginRead]);

  useEffect(() => {
    load();
  }, [load]);

  const decide = useCallback(async (name, body) => {
    if (inFlight.current || stale) return false;
    inFlight.current = true;
    setWorking('decision');
    setDecisionResult(null);
    try {
      // The revision ties the decision to the version on this page.
      // The version confirms the record as this page shows it (#1790).
      const revision = name === 'deleteSpamApplication' ? {} : { revision: data?.application.revision };
      const result = await callApi(name, { appId, ...revision, expectedVersion: data?.application.confirmationVersion, ...body });
      if (name === 'deleteSpamApplication') {
        navigate('/review', { state: { notice: 'The request is deleted. Its web address is free again if site setup never began.' } });
        return true;
      }
      const problem = await load();
      if (problem !== null) setStale(Boolean(problem));
      setDecisionResult({ kind: 'success', message: decidedMessage(name, result),
        refreshError: problem ? `The decision is saved, but we could not refresh the request. ${problem}` : '' });
      return true;
    } catch (err) {
      setDecisionResult({ kind: 'error', message: err.message });
      return err;
    } finally {
      inFlight.current = false;
      setWorking('');
    }
  }, [appId, data, load, navigate, stale]);

  async function refresh() {
    setRefreshing(true);
    const problem = await load();
    setRefreshing(false);
    if (problem === null) return;
    setStale(Boolean(problem));
    const message = problem ? `We could not refresh the request. ${problem}` : '';
    setRefreshError(message);
    const update = (current) => current ? { ...current, refreshError: message } : current;
    setDecisionResult(update);
  }

  if (isNotOperator(loadError)) return <HostingOnly />;
  if (!data) {
    return loadError ? <div className="stack"><p className="message error" role="alert">{loadError.message}</p><IconControl icon="refresh" label="Refresh request" busy={refreshing} onClick={refresh} /></div> : <LoadingState onRetry={load}>Loading the request.</LoadingState>;
  }

  const { application: app, organization, team, connection } = data;
  return (
    <section aria-labelledby="review-title">
      <div className="directory-heading">
        <PageHeading id="review-title" tabIndex={-1}>{requestTitle(app.answers) || 'Request'}</PageHeading>
        <IconControl icon="refresh" label="Refresh request" disabled={Boolean(working) || refreshing} onClick={refresh} />
      </div>
      <p className="folio">{organization.name}</p>
      {data.viewOnly ? <ViewOnlyLine /> : null}
      <p><span className="tag">{STATUS_LABELS[app.status] || 'In progress'}</span></p>
      {refreshError && !decisionResult ? <p className="message error" role="alert">{refreshError}</p> : null}

      {app.buildStart?.state === 'unresolved' ? (
        <aside className="note" role="note">
          <p className="note-title">GitHub has yet to confirm this build</p>
          <p>The console will look for the run. It can resend the same request while GitHub confirms the build.</p>
        </aside>
      ) : null}
      {app.buildStart?.state === 'failed' && data.build?.state !== 'failed' ? (
        <aside className="note" role="note">
          <p className="note-title">Site setup needs attention</p>
          {data.viewOnly ? null : <p>Check the build and function logs, then retry after you fix the cause.</p>}
        </aside>
      ) : null}
      <BuildRecord build={data.build} canRetry={data.canRetryBuild} viewOnly={data.viewOnly} />

      {data.viewOnly && !app.review?.note ? null : <h2 id="decision-title">Decision</h2>}
      {app.review?.note ? (
        <aside className="note" aria-labelledby="last-note-title">
          <p id="last-note-title" className="note-title">Last note to the client</p>
          <p className="history-note">{app.review.note}</p>
        </aside>
      ) : null}
      {data.viewOnly ? null : <ReviewActions key={app.status} status={app.status} canClose={data.canRetryBuild} onDecide={decide}
        busy={working === 'decision'} disabled={stale || Boolean(working) || refreshing}
        result={decisionResult} onRefresh={refresh} refreshing={refreshing} />}

      <h2 id="answers-title">Answers</h2>
      {app.acceptance ? <p className="muted">Details confirmed by the client.</p> : null}
      <ReviewAnswers answers={app.answers} />

      <Acceptance acceptance={app.acceptance} />

      {isSmallEventsSite(app.answers) ? null : (
        <>
          <h2 id="tickets-title">Ticket sales</h2>
          <dl className="answers">
            <div className="answer"><dt>Choice</dt><dd>{TICKET_LABELS[app.ticketChoice] || 'Not given'}</dd></div>
            <div className="answer"><dt>Account</dt><dd>{connection.label}</dd></div>
          </dl>
        </>
      )}

      <h2 id="team-title">Team</h2>
      <Team team={team} />

      <h2 id="history-title">History</h2>
      <ReviewHistory history={app.history} />

      <p className="section"><Link to="/review">Go to the review queue</Link></p>
    </section>
  );
}
