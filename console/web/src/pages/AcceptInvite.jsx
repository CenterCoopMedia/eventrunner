import PageHeading from '../PageHeading.jsx';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { callApi } from '../api.js';
import { useAuth } from '../auth.jsx';
import { withArticle } from '../text.js';
import BusyButton from '../BusyButton.jsx';
import LoadingState from '../LoadingState.jsx';

/** Refusals about the invite itself. Trying again cannot help; each message says what to do instead. */
const INVITE_REFUSALS = ['invite-invalid', 'invite-used', 'invite-replaced', 'invite-expired', 'wrong-email'];

/** The token sits after `#` in the link, so no server log holds it. */
export function tokenFrom(hash) {
  const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  return params.get('token') || '';
}

function Panel({ children }) {
  return (
    <section className="panel narrow" aria-labelledby="invite-title">
      <PageHeading id="invite-title" tabIndex={-1}>Join the team</PageHeading>
      {children}
    </section>
  );
}

/** /invite/:inviteId#token=… : the page the invite email opens. */
export default function AcceptInvite() {
  const { inviteId } = useParams();
  const location = useLocation();
  const auth = useAuth();
  const [token] = useState(() => tokenFrom(location.hash));
  const [invite, setInvite] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [joined, setJoined] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setRefusal(null);
    try {
      setInvite(await callApi('getInvite', { inviteId, token }));
    } catch (err) {
      setRefusal({ code: err.code, message: err.message });
    }
  }, [inviteId, token]);

  useEffect(() => {
    if (token) load();
  }, [token, load]);

  async function accept() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setJoined(await callApi('acceptInvite', { inviteId, token }));
    } catch (err) {
      // The invite died after the page read it: show the refusal in place of the offer.
      if (INVITE_REFUSALS.includes(err.code)) setRefusal({ code: err.code, message: err.message });
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <Panel>
        <p className="message error" role="alert">
          This invite link is not complete. Open the link in the invite email again.
        </p>
      </Panel>
    );
  }

  if (joined) {
    return (
      <Panel>
        <p className="message success" role="status">
          You joined {joined.organization.name} as {withArticle(joined.role)}.
        </p>
        {invite.member ? null : <p>If your event site is already built, your access to it starts in about 20 minutes.</p>}
        <p><Link to={`/organizations/${joined.organization.id}/team`}>Go to the team</Link></p>
      </Panel>
    );
  }

  if (refusal) {
    return (
      <Panel>
        <p>You are signed in as {auth.user?.email}.</p>
        <div className="stack">
          <p className="message error" role="alert">{refusal.message}</p>
          {refusal.code === 'wrong-email' ? (
            <div><button type="button" className="button" onClick={() => auth.signOut()}>Sign out</button></div>
          ) : null}
          {INVITE_REFUSALS.includes(refusal.code) ? null : (
            <div><button type="button" className="button" onClick={load}>Try again</button></div>
          )}
        </div>
      </Panel>
    );
  }

  if (!invite) return <LoadingState long>Checking your invite.</LoadingState>;

  return (
    <Panel>
      <p className="lead">{invite.member
        ? `You are already on the ${invite.organization.name} team as ${withArticle(invite.role)}. Joining keeps that role.`
        : `You are invited to join ${invite.organization.name} as ${withArticle(invite.role)}.`}</p>
      <p>You are signed in as {auth.user?.email}.</p>
      {error ? <p className="message error" role="alert">{error}</p> : null}
      <BusyButton className="button primary" busy={busy} pending="Joining…" onClick={accept}>Join team</BusyButton>
    </Panel>
  );
}
