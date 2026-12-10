import { useCallback, useEffect, useRef, useState } from 'react';
import { callApi } from '../api.js';
import ActionFeedback from '../ActionFeedback.jsx';
import { formatDate, hostName } from '../text.js';
import { PROVIDER_COPY, canDisconnectWords, isProviderUrl, rememberConnectReturn } from './connections.js';
import { fieldId } from './Field.jsx';
import { leavePage } from './leavePage.js';
import LoadingState from '../LoadingState.jsx';
import IconControl from '../IconControl.jsx';
import BusyButton from '../BusyButton.jsx';

const NOT_SAVED = 'We could not save your last change. Try again.';
const CONNECTION_FIELD = 'tickets.connection';
const EVENT_FIELD = 'tickets.event';

/** The result of coming back from a provider's page, as the return page hands it over. */
export function ConnectionNotice({ message }) {
  if (!message) return null;
  if (message.kind === 'error') return <p className="message error" role="alert">{message.text}</p>;
  return <p className={message.kind === 'success' ? 'message success' : 'message'} role="status">{message.text}</p>;
}

/** What a built site's Stripe disconnect would interrupt, read when the Owner asks to disconnect. */
function StripeOrderContext({ orgId, appId }) {
  const [context, setContext] = useState(undefined);
  useEffect(() => {
    let current = true;
    callApi('stripeDisconnectContext', { orgId, appId })
      .then((reply) => { if (current) setContext(reply); })
      .catch(() => { if (current) setContext(null); });
    return () => { current = false; };
  }, [orgId, appId]);
  if (context === undefined) return <p role="status">Checking recent Stripe orders…</p>;
  const checkouts = context?.checkouts;
  const parts = [];
  if (!checkouts) parts.push('We could not read recent Stripe orders. Check your Stripe dashboard before you disconnect.');
  else {
    const paid = checkouts.more ? `${checkouts.paid} or more paid orders` : `${checkouts.paid} paid ${checkouts.paid === 1 ? 'order' : 'orders'}`;
    parts.push(`Recent Stripe orders: ${paid}${checkouts.lastPaidAt ? `, the latest on ${formatDate(checkouts.lastPaidAt)}` : ''}.`);
    parts.push(`Buyers paying now: ${checkouts.openMore ? `${checkouts.open} or more` : checkouts.open}.`);
  }
  if (context?.nextEventDay) parts.push(`Next event day: ${formatDate(`${context.nextEventDay}T12:00:00Z`)}.`);
  return <p role="status">{parts.join(' ')}</p>;
}

/** Disconnect asks once, in place. Cancel returns the focus to Disconnect. */
function Disconnect({ name, warning, requireConfirmation, orderContext, onDisconnect, disabled }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const button = useRef(null);
  const blocked = busy || disabled || (requireConfirmation && confirmation !== 'DISCONNECT');
  if (!asking) {
    return <button type="button" className="button danger" ref={button} disabled={disabled} onClick={() => setAsking(true)}>Disconnect</button>;
  }
  return (
    <div className="confirm" role="group" aria-label={`Disconnect your ${name} account`}>
      <span>Disconnect your {name} account?{warning ? ` ${warning}` : ''}</span>
      {orderContext}
      {requireConfirmation ? <label>
        Type DISCONNECT to confirm
        <input type="text" value={confirmation} autoComplete="off" spellCheck={false} autoFocus disabled={busy || disabled} onChange={(event) => setConfirmation(event.target.value)} />
      </label> : null}
      <BusyButton
        className="button danger"
        busy={busy}
        disabled={blocked && !busy}
        pending="Disconnecting…"
        onClick={async () => {
          if (blocked) return;
          setBusy(true);
          try {
            if (await onDisconnect(requireConfirmation ? confirmation : undefined)) {
              setAsking(false);
              setConfirmation('');
            }
          } finally { setBusy(false); }
        }}
      >
        Disconnect
      </BusyButton>
      <button type="button" className="button" disabled={busy || disabled} autoFocus={!requireConfirmation} onClick={() => { setAsking(false); setConfirmation(''); setTimeout(() => button.current?.focus(), 0); }}>
        Cancel
      </button>
    </div>
  );
}

/** The provider's side ended, or was kept because another event site uses the account. */
function disconnectedWords(name, { revoked, shared }, built) {
  if (revoked && built) return `You disconnected your ${name} account. Your site no longer sells paid tickets through it.`;
  if (revoked) return `You disconnected your ${name} account.`;
  if (shared) return `You disconnected your ${name} account from this request. Another event site still uses this account, so it stays connected there.`;
  return `You disconnected your ${name} account, and we deleted our access to it.`;
}

function eventLabel({ name, start }) {
  const date = start ? formatDate(start) : '';
  return date ? `${name}, ${date}` : name;
}

/** The client's Eventbrite events, to pick from. Nothing here is typed. */
function EventPicker({ orgId, appId, chosen, error, onConnections, disabled }) {
  const [events, setEvents] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // Each failed read gets a new alert, so the same message is announced again.
  const [failures, setFailures] = useState(0);
  const id = fieldId(EVENT_FIELD);
  const readSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++readSequence.current;
    setBusy(true);
    // A failed read keeps its message and the focused refresh until this one answers.
    try {
      const { events: next } = await callApi('listEventbriteEvents', { orgId, appId });
      if (sequence === readSequence.current) {
        setEvents(next);
        setProblem('');
      }
    } catch (err) {
      if (sequence === readSequence.current) {
        setProblem(err.message);
        setFailures((count) => count + 1);
      }
    } finally {
      if (sequence === readSequence.current) setBusy(false);
    }
  }, [orgId, appId]);

  useEffect(() => {
    load();
    return () => { readSequence.current += 1; };
  }, [load]);

  async function choose(eventId) {
    if (!eventId || busy || disabled) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      onConnections(await callApi('chooseEventbriteEvent', { orgId, appId, eventId }));
      setNotice('We saved your Eventbrite event.');
    } catch (err) {
      setProblem(err.message);
    }
    setBusy(false);
  }

  const loadError = !events && problem;
  const loadErrorId = `${id}-load-error`;
  const again = <IconControl id={loadError ? id : undefined} icon="refresh" label="Refresh Eventbrite events"
    busy={busy} onClick={load} aria-describedby={loadError ? loadErrorId : undefined} />;
  if (loadError) {
    return <div className="stack">
      <p key={failures} id={loadErrorId} className="message error" role="alert">{loadError}</p>
      <p>{again}</p>
    </div>;
  }
  if (!events) return <div data-loading-field={id}><LoadingState onRetry={load}>Loading your Eventbrite events.</LoadingState></div>;
  if (events.length === 0 && !chosen) {
    return (
      <div className="stack">
        {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
        <p>Create an upcoming event on Eventbrite, then refresh this list.</p>
        <p>{again}</p>
      </div>
    );
  }
  // A chosen event stays in the list, even after it has started.
  const options = chosen && !events.some((event) => event.id === chosen.id) ? [chosen, ...events] : events;
  const describedBy = [`${id}-hint`, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>Your Eventbrite event</label>
      <select
        id={id}
        name={EVENT_FIELD}
        value={chosen?.id || ''}
        disabled={busy || disabled}
        onChange={(e) => choose(e.target.value)}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
      >
        <option value="">Choose one</option>
        {options.map((event) => <option key={event.id} value={event.id}>{eventLabel(event)}</option>)}
      </select>
      <p id={`${id}-hint`} className="hint">Your site shows the tickets for this event.</p>
      {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
      {problem ? <ActionFeedback kind="error" revealKey={problem}>{problem}</ActionFeedback> : null}
      {notice ? <ActionFeedback revealKey={notice}>{notice}</ActionFeedback> : null}
    </div>
  );
}

/**
 * One provider's account: connect it, see it, disconnect it, and for
 * Eventbrite pick the event. Used by the tickets step and the status page.
 *
 * `onConnections({ connections, errors })` gets the server's new state.
 * `beforeLeave` saves pending answers before the browser leaves for the
 * provider, and returns false when it could not. `returnPath` is where the
 * client comes back to. `connectLabel` names the connect button when the
 * button means something narrower than a first connection. `needsReconnect`
 * says the connected account is the one a build could not use.
 */
export default function ConnectionPanel({
  provider, orgId, appId, connections, errors = {}, canConnect = connections.canChange, myRole,
  beforeLeave, returnPath, onConnections, onNotice, connectLabel, needsReconnect = false, preserveResult = false, onResult,
}) {
  const copy = PROVIDER_COPY[provider];
  const account = connections[provider];
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [notice, setNotice] = useState('');
  const title = useRef(null);
  const connectError = errors[CONNECTION_FIELD];
  const connectId = fieldId(CONNECTION_FIELD);
  const connectErrorId = `${connectId}-error`;
  // A reconnect after the answers froze keeps the chosen event; it asks only when the new account lost it.
  const showPicker = canConnect && (connections.canChange || !account.event);
  const mayDisconnect = connections.canDisconnect || account.canEnd;
  const requireConfirmation = connections.built && provider === 'stripe';
  let warning = '';
  if (connections.canChange) warning = 'If your ticket choice uses this account, you will need to connect one again or choose another way to run tickets before we can build your site.';
  if (requireConfirmation) warning = `Open and scheduled paid ticket sales stop when you disconnect Stripe. Reconnecting is not guaranteed. Ask ${hostName()} about recovery before you disconnect. Check whether any buyers are still paying in Stripe.`;

  async function connect() {
    if (leaving || disconnecting) return;
    setError('');
    setNotice('');
    setLeaving(true);
    if (beforeLeave && !(await beforeLeave())) {
      setError(NOT_SAVED);
      setLeaving(false);
      return;
    }
    try {
      const { url } = await callApi('startConnection', { orgId, appId, provider });
      if (!isProviderUrl(url, provider)) throw new Error(`We could not open the ${copy.name} page. Try again.`);
      rememberConnectReturn(returnPath);
      leavePage(url);
    } catch (err) {
      setError(err.message);
      setLeaving(false);
    }
  }

  async function disconnect(confirmation) {
    if (leaving || disconnecting) return false;
    setError('');
    setNotice('');
    setDisconnecting(true);
    try {
      const reply = await callApi('disconnectAccount', { orgId, appId, provider, ...(confirmation === undefined ? {} : { confirmation }) });
      if (preserveResult) onResult?.();
      onConnections(reply);
      const message = disconnectedWords(copy.name, reply, connections.built);
      if (preserveResult) setNotice(message);
      else onNotice?.(message);
      setTimeout(() => title.current?.focus(), 0);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <section className="note stack" aria-labelledby={`account-${provider}`}>
      <p className="note-title" id={`account-${provider}`} tabIndex={-1} ref={title}>Your {copy.name} account</p>

      {account.connected ? (
        <>
          {needsReconnect ? (
            <p><strong>We could not use this account: {account.displayName || copy.name}</strong></p>
          ) : (
            <p>
              <strong>Connected: {account.displayName || copy.name}</strong>
              {account.connectedAt ? <span className="muted"> since {formatDate(account.connectedAt)}</span> : null}
            </p>
          )}
          {connections.canChange && connections.canDisconnect ? <p>{canDisconnectWords(provider)}</p> : null}
          {connections.built && provider === 'eventbrite' ? <p>To disconnect this account, ask {hostName()} to remove it from your site.</p> : null}
          {provider === 'eventbrite' && showPicker ? (
            <EventPicker
              orgId={orgId}
              appId={appId}
              chosen={account.event}
              error={errors[EVENT_FIELD]}
              onConnections={onConnections}
              disabled={leaving || disconnecting}
            />
          ) : null}
          {provider === 'eventbrite' && !showPicker ? (
            <p>Event: {account.event ? eventLabel(account.event) : <span className="muted">Not chosen yet</span>}</p>
          ) : null}
          {canConnect && copy.consent ? <p>{copy.consent}</p> : null}
          {canConnect || mayDisconnect ? (
            <div className="step-actions">
              {canConnect ? <BusyButton className={needsReconnect ? 'button primary' : 'button'} busy={leaving} disabled={disconnecting} pending="Opening account provider…" onClick={connect}>{connectLabel || 'Connect again'}</BusyButton> : null}
              {mayDisconnect ? <Disconnect name={copy.name} warning={warning} requireConfirmation={requireConfirmation} orderContext={requireConfirmation ? <StripeOrderContext orgId={orgId} appId={appId} /> : null} onDisconnect={disconnect} disabled={leaving} /> : null}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {account.unfinished && mayDisconnect ? (
            <>
              <p>An earlier change to this account did not finish, so we may still have access to it. Disconnect to end that access.</p>
              <div className="step-actions"><Disconnect name={copy.name} warning={warning} requireConfirmation={requireConfirmation} orderContext={requireConfirmation ? <StripeOrderContext orgId={orgId} appId={appId} /> : null} onDisconnect={disconnect} disabled={leaving} /></div>
            </>
          ) : null}
          {connections.built && !canConnect ? (
            account.unfinished ? null : <p>No account is connected, so your site does not sell paid tickets or receive ticket updates through {copy.name}. To connect one, ask {hostName()}.</p>
          ) : account.available ? (
            <>
              <p>{copy.explain}</p>
              {canConnect && copy.consent ? <p>{copy.consent}</p> : null}
              {connectError ? <p id={connectErrorId} className="field-error">{connectError}</p> : null}
              {canConnect ? (
                <p>
                  <BusyButton
                    className="button primary"
                    busy={leaving}
                    disabled={disconnecting}
                    pending="Opening account provider…"
                    id={connectError ? connectId : undefined}
                    aria-describedby={connectError ? connectErrorId : undefined}
                    onClick={connect}
                  >
                    {connectLabel || copy.button}
                  </BusyButton>
                </p>
              ) : null}
            </>
          ) : (
            <p>Connecting a {copy.name} account is not available yet. You can choose another way to run tickets, or come back later.</p>
          )}
        </>
      )}

      {error ? <ActionFeedback kind="error" revealKey={error}>{error}</ActionFeedback> : null}
      {notice ? <ActionFeedback revealKey={notice}>{notice}</ActionFeedback> : null}

      {myRole !== 'owner' && !canConnect && !mayDisconnect ? (
        <p className="muted">Only an Owner can change this account.</p>
      ) : null}
    </section>
  );
}
