// /admin/web-address: current address and connection status. The team sets
// up custom domains; clients can check an existing connection.
//
// One panel holds both facts as label and value rows: the address the site
// uses now and, when the team has started one, the client's own domain with
// its state and its Check now. A check's result stays beside its action.
// Times are on the event's clock with the zone named.
import { useEffect, useRef, useState } from 'react';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { formatPublishedAt } from '../versionHistory.js';
import AdminPageHeader, { AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import { Notice, Panel, secondaryButtonClass } from '../components/formControls.jsx';

const STATE_WORDS = {
  records: { tone: 'caution', label: 'Waiting for the records' },
  switch: { tone: 'info', label: 'Ready to switch' },
  done: { tone: 'ok', label: 'In use' },
};

function checkedWords(iso, timeZone) {
  const when = iso ? formatPublishedAt(Date.parse(iso), timeZone) : null;
  if (!when) return 'Not checked yet. The site checks every hour.';
  return `Last checked ${when}. The site also checks every hour.`;
}

/** One label and its value, in a row that stacks on a phone. */
function Fact({ label, children }) {
  return (
    <div className="admin-web-address__fact grid gap-2xs border-admin-rule-hairline py-sm sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-md [&+&]:border-t-admin-hairline">
      <dt className="text-admin-sm font-semibold text-admin-ink-secondary">{label}</dt>
      <dd className="flex min-w-0 flex-col gap-xs">{children}</dd>
    </div>
  );
}

export default function AdminWebAddress() {
  const call = useAdminApi();
  const { eventConfig } = useEventConfig();
  const [status, setStatus] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const busyRef = useRef(false);
  const outcomeRef = useRef(null);

  useEffect(() => {
    let active = true;
    setNotice(null);
    call('webAddress', { action: 'status' })
      .then((result) => { if (active) setStatus(result); })
      .catch((err) => { if (active) setNotice({ tone: 'error', message: err.message }); });
    return () => { active = false; };
  }, [call, loadAttempt]);

  useEffect(() => { if (notice) outcomeRef.current?.focus(); }, [notice]);

  async function check() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('check');
    setNotice(null);
    try {
      const next = await call('webAddress', { action: 'check' });
      setStatus(next);
      setNotice({ tone: 'ok', message: `Address checked. ${STATE_WORDS[next.state]?.label ?? 'The current status is shown below'}.` });
    } catch (err) {
      setNotice({ tone: 'error', message: err.message });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const words = STATE_WORDS[status?.state];
  const hasDomain = status && status.state !== 'none';
  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Web address"
        description="Your site's current web address and connection status."
      />
      {!status && notice ? (
        <div ref={outcomeRef} tabIndex={-1}>
          <Notice tone={notice.tone} message={`${notice.message} `}>
            <button type="button" className={secondaryButtonClass} onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Try again</button>
          </Notice>
        </div>
      ) : null}
      {!status && !notice ? <AdminLoadingState label="Loading the web address…" rows={2} /> : null}
      {status ? (
        <Panel title="Your web address">
          <dl className="flex flex-col">
            <Fact label="Address in use">
              <p className="font-admin-data text-admin-base text-admin-ink wrap-anywhere">{status.currentAddress ?? 'Not set'}</p>
            </Fact>
            {hasDomain ? (
              <Fact label="Your own domain">
                <section aria-label={status.domain} className="flex min-w-0 flex-col gap-xs">
                  <p className="flex flex-wrap items-center gap-xs">
                    <span className="font-admin-data text-admin-base text-admin-ink wrap-anywhere">{status.domain}</span>
                    {words ? <StatusBadge tone={words.tone}>{words.label}</StatusBadge> : null}
                  </p>
                  {status.state === 'records' ? (
                    <p className="text-admin-sm text-admin-ink">Your domain is being connected. Contact us if you need help.</p>
                  ) : null}
                  {status.state === 'switch' ? (
                    <p className="text-admin-sm text-admin-ink">The domain works and sign-in accepts it. The last step is to switch the site to it, which the hosting team does. Ask them to switch the site to {status.domain}.</p>
                  ) : null}
                  {status.state === 'done' ? <p className="text-admin-sm text-admin-ink">The site uses this address.</p> : null}
                  <p className="text-admin-sm text-admin-ink-secondary">{checkedWords(status.lastCheckedAt, eventConfig.timezone)}</p>
                  {status.state !== 'done' ? (
                    <div>
                      <button type="button" className={secondaryButtonClass} onClick={check} aria-busy={busy === 'check' ? 'true' : undefined} aria-disabled={busy ? 'true' : undefined}>
                        <BusyLabel busy={busy === 'check'} pending="Checking the address…">Check now</BusyLabel>
                      </button>
                    </div>
                  ) : null}
                  {notice ? <div ref={outcomeRef} tabIndex={-1}><Notice tone={notice.tone} message={notice.message} /></div> : null}
                </section>
              </Fact>
            ) : null}
          </dl>
          <p className="mt-sm text-admin-sm text-admin-ink-secondary">Want to use your own domain? Contact us and we'll set it up.</p>
        </Panel>
      ) : null}
    </div>
  );
}
