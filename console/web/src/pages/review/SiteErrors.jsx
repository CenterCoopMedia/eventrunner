import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { callApi } from '../../api.js';
import PageHeading from '../../PageHeading.jsx';
import LoadingState from '../../LoadingState.jsx';
import useLatestRead from '../../useLatestRead.js';
import { formatDateTime } from '../../reviewText.js';
import HostingOnly, { isNotOperator } from './HostingOnly.jsx';

const errors = (n) => `${n} error${n === 1 ? '' : 's'}`;

/** Why the numbers are missing or old, or null when the last check worked. */
function problemOf(site) {
  if (site.state === 'ok') return site.late ? `The check has not run since ${formatDateTime(site.triedAt)}.` : null;
  const reason = site.state === 'too-old' ? 'Not available: this site needs a newer version.' : 'Could not check this site.';
  return `${reason} Last tried ${formatDateTime(site.triedAt)}.${site.checkedAt ? ' The numbers below are from the last check that worked.' : ''}`;
}

function Site({ site }) {
  const problem = problemOf(site);
  return <li className="card">
    <h2>{site.appId ? <Link to={`/review/${site.appId}`}>{site.name}</Link> : site.name}</h2>
    {problem ? <p className={site.state === 'too-old' && !site.checkedAt ? 'muted' : 'message error'}>{problem}</p> : null}
    {site.checkedAt ? <>
      <p>{site.newInLastDay > 0 ? <strong>{errors(site.newInLastDay)} new in 24 hours</strong> : 'No new errors in 24 hours'} · {site.open} open</p>
      <p className="muted">Checked {formatDateTime(site.checkedAt)}</p>
      {site.groups.length ? <details>
        <summary>Errors by kind and page</summary>
        {site.open > site.listed ? <p>Counts cover the newest {site.listed} open errors.</p> : null}
        <ul>{site.groups.map((group) => <li key={`${group.kind} ${group.route}`}>
          {group.count} × {group.kind} on {group.route || 'no page'}{group.lastSeenAt ? ` · Last seen ${formatDateTime(group.lastSeenAt)}` : ''}
        </li>)}</ul>
        <p>An asterisk stands for a part of the address that could name a person or a page.</p>
      </details> : null}
    </> : null}
  </li>;
}

export default function SiteErrors() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const beginRead = useLatestRead();
  const load = useCallback(async () => {
    const isCurrent = beginRead();
    if (!isCurrent) return;
    try {
      const result = await callApi('listSiteErrors', {});
      if (!isCurrent()) return;
      setData(result);
      setError(null);
      if (!result.waiting) setNotice('');
    } catch (err) {
      if (isCurrent()) setError(err);
    }
  }, [beginRead]);
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load]);
  async function checkNow() {
    if (inFlight.current) return;
    inFlight.current = true;
    setAsking(true);
    setNotice('');
    try {
      await callApi('checkSiteErrors', {});
      setError(null);
      setNotice('Checking every site. New numbers can take up to 10 minutes.');
    } catch (err) { setError(err); }
    finally { inFlight.current = false; setAsking(false); }
  }
  if (isNotOperator(error)) return <HostingOnly />;
  const waiting = notice || (data?.waiting ? 'Checking every site. New numbers can take up to 10 minutes.' : '');
  return <section aria-labelledby="site-errors-title">
    <PageHeading id="site-errors-title" tabIndex={-1}>Site errors</PageHeading>
    <p className="folio">Hosting team</p>
    <p>Open errors on each client site. Sites are checked about every 30 minutes. To read or resolve an error, open System errors in that site’s admin panel.</p>
    <p><Link to="/review">Review requests</Link></p>
    {error ? <p className="message error" role="alert">{error.message}</p> : null}
    <div role="status">{waiting ? <p>{waiting}</p> : null}</div>
    <button type="button" className="button" disabled={asking || !data} onClick={checkNow}>{asking ? 'Starting…' : 'Check now'}</button>
    {!data && !error ? <LoadingState onRetry={load}>Loading site errors.</LoadingState> : null}
    {data?.sites.length === 0 ? <p>No client site has been checked yet.</p> : null}
    {data?.sites.length ? <ul className="cards site-errors">{data.sites.map((site) => <Site key={site.id} site={site} />)}</ul> : null}
  </section>;
}
