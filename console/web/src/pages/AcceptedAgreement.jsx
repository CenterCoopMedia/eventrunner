import PageHeading from '../PageHeading.jsx';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { callApi } from '../api.js';
import { statusPath } from '../setup/steps.js';
import { AgreementText } from './setup/AgreementStep.jsx';
import LoadingState from '../LoadingState.jsx';
import BusyButton from '../BusyButton.jsx';
import useLatestRead from '../useLatestRead.js';

/** The version this request accepted, to read again at any time. */
export default function AcceptedAgreement() {
  const { orgId, appId } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const beginRead = useLatestRead(statusPath(orgId, appId));
  const load = useCallback(async () => {
    const isCurrent = beginRead();
    if (!isCurrent) return;
    setReading(true);
    try {
      const body = await callApi('getAgreement', { orgId, appId });
      if (isCurrent()) {
        setData(body);
        setError('');
      }
    } catch (err) {
      if (isCurrent()) setError(err.message);
    } finally {
      if (isCurrent()) setReading(false);
    }
  }, [orgId, appId, beginRead]);
  useEffect(() => { load(); }, [load]);

  return (
    <section className="stack">
      <PageHeading tabIndex={-1}>Your agreement</PageHeading>
      <p><Link to={statusPath(orgId, appId)}>Back to your request</Link></p>
      {error ? <div className="stack">
        <p className="message error" role="alert">{error}</p>
        <p><BusyButton busy={reading} pending="Loading the agreement…" onClick={load}>Try again</BusyButton></p>
      </div> : null}
      {!data && !error ? <LoadingState onRetry={load}>Loading the agreement.</LoadingState> : null}
      {data?.accepted && data.agreement ? <section aria-labelledby="past-event-hosting-title" className="stack">
        <h2 id="past-event-hosting-title">After your event</h2>
        <p>Your public pages, schedule and archive stay online after the event at no extra cost. Ticket sales close when the event ends. The hosting team can make the past site read-only during handoff.</p>
        <p className="muted">This hosting policy applies to existing sites. The agreement below records the version you accepted.</p>
      </section> : null}
      {data?.accepted ? <p className="muted">{data.accepted.name}{data.accepted.title ? `, ${data.accepted.title},` : ''} accepted this version for {data.accepted.legalName || 'your organization'}.</p> : null}
      {data?.accepted && data.agreement ? <AgreementText agreement={data.agreement} /> : null}
      {data && !data.accepted ? <p>Open your request to read and accept the agreement.</p> : null}
    </section>
  );
}
