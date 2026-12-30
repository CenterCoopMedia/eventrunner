import PageHeading from '../../PageHeading.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { isBareEmailAddress } from 'shared/email';
import { newKey } from 'shared/requestIntent';
import { callApi } from '../../api.js';
import ActionFeedback, { ActionResult } from '../../ActionFeedback.jsx';
import { LINK_STATUS_LABELS, formatDateTime } from '../../reviewText.js';
import { ORGANIZATION_NAME_ERROR, cleanOrganizationName, formatDate } from '../../text.js';
import HostingOnly, { isNotOperator } from './HostingOnly.jsx';
import ViewOnlyLine from '../../ViewOnlyLine.jsx';
import LoadingState from '../../LoadingState.jsx';
import IconControl from '../../IconControl.jsx';
import BusyButton from '../../BusyButton.jsx';
import useLatestRead from '../../useLatestRead.js';

/** The new link. The server gives it once, so it lives only in this page's memory. */
function NewLink({ created }) {
  const [copied, setCopied] = useState(null);
  const title = useRef(null);

  useEffect(() => { title.current?.focus(); }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="note stack" aria-labelledby="new-link-title">
      <p className="note-title" id="new-link-title" tabIndex={-1} ref={title}>The link for {created.link.organizationName}</p>
      <p>{created.emailAccepted ? 'The mail provider accepted the signup email.' : 'Email delivery could not be confirmed. You can copy and share the link.'}</p>
      <p>Save this link before leaving. It works once and expires on {formatDate(created.link.expiresAt)}.</p>
      <div className="field">
        <label htmlFor="new-link-url">Signup link</label>
        <output id="new-link-url" className="break">{created.url}</output>
      </div>
      <div><IconControl icon="copy" label="Copy signup link" onClick={copy} /></div>
      <p role="status">
        {copied === true ? 'Copied.' : null}
        {copied === false ? 'The link was not copied. Select the link and copy it.' : null}
      </p>
    </section>
  );
}

/** Revoke asks once, in place. Cancel returns the focus to Revoke. */
function Revoke({ name, onRevoke, disabled }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = useRef(null);
  if (!asking) {
    return <IconControl icon="disconnect" label={`Revoke link for ${name}`} className="danger" ref={button} disabled={disabled} onClick={() => setAsking(true)} />;
  }
  return (
    <div className="confirm" role="group" aria-label={`Revoke the link for ${name}`}>
      <span>Revoke this link? It stops working, and you cannot undo this.</span>
      <BusyButton className="button danger" busy={busy} disabled={disabled && !busy} pending="Revoking…"
        onClick={async () => {
          if (busy || disabled) return;
          setBusy(true);
          try { if (await onRevoke()) setAsking(false); } finally { setBusy(false); }
        }}>
        Revoke
      </BusyButton>
      <button type="button" className="button" autoFocus disabled={busy || disabled} onClick={() => { setAsking(false); setTimeout(() => button.current?.focus(), 0); }}>
        Cancel
      </button>
    </div>
  );
}

/** Signup links: one per client whose invoice is paid. Hosting team only. */
export default function SignupLinks() {
  const [links, setLinks] = useState(null);
  const [viewOnly, setViewOnly] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [created, setCreated] = useState(null);
  const [name, setName] = useState('');
  const [recipient, setRecipient] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [emailError, setEmailError] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState('');
  const [results, setResults] = useState({});
  const [refreshing, setRefreshing] = useState('');
  const [loading, setLoading] = useState(false);
  const fieldRef = useRef(null);
  const emailRef = useRef(null);
  const resultRefs = useRef({});
  // One id until the server says the link exists, so a press after a lost
  // answer cannot make a second link and send a second email (#1790).
  const createId = useRef(null);
  const beginRead = useLatestRead();

  useEffect(() => {
    if (!busy) {
      if (fieldError) fieldRef.current?.focus();
      else if (emailError) emailRef.current?.focus();
    }
  }, [fieldError, emailError, busy]);

  const load = useCallback(async () => {
    const isCurrent = beginRead();
    if (!isCurrent) return null;
    setLoading(true);
    try {
      const { links: next, viewOnly: reader } = await callApi('listSignupLinks', {});
      if (!isCurrent()) return null;
      setLinks(next);
      setViewOnly(reader === true);
      setLoadError(null);
      return '';
    } catch (err) {
      if (!isCurrent()) return null;
      setLoadError(err);
      return err.message;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRead]);

  useEffect(() => { load(); }, [load]);

  async function onSubmit(event) {
    event.preventDefault();
    if (busy || pending) return;
    setError(null);
    const clean = cleanOrganizationName(name);
    if (!clean) {
      setFieldError(ORGANIZATION_NAME_ERROR);
      fieldRef.current?.focus();
      return;
    }
    setFieldError('');
    const recipientEmail = recipient.trim();
    if (!isBareEmailAddress(recipientEmail)) {
      setEmailError('Enter one email address.');
      emailRef.current?.focus();
      return;
    }
    setEmailError('');
    setBusy(true);
    try {
      createId.current ||= newKey();
      const body = await callApi('createSignupLink', { organizationName: clean, recipientEmail, createId: createId.current });
      createId.current = null;
      await load();
      setCreated(body);
      setName('');
      setRecipient('');
    } catch (err) {
      if (err.field === 'organizationName') {
        setFieldError(err.message);
      } else if (err.field === 'recipientEmail') {
        setEmailError(err.message);
      } else {
        if (err.code === 'already-created') {
          createId.current = null;
          await load();
        } else if (err.code === 'link-open') {
          // The open link is in the list; the typed values stay (#2413).
          await load();
        }
        setError(err);
      }
    }
    setBusy(false);
  }

  async function revoke(link) {
    if (busy || pending) return false;
    setPending(link.id);
    setResults((current) => ({ ...current, [link.id]: null }));
    try {
      await callApi('revokeSignupLink', { linkId: link.id, expectedVersion: link.confirmationVersion });
      if (created?.link.id === link.id) setCreated(null);
      // The server confirmed revocation. A failed read must not offer it again.
      setLinks((current) => current.map((item) => item.id === link.id ? { ...item, status: 'revoked' } : item));
      const problem = await load();
      setResults((current) => ({ ...current, [link.id]: { kind: 'success', message: `You revoked the link for ${link.organizationName}.`,
        refreshError: problem ? `The link is revoked, but we could not refresh the list. ${problem}` : '' } }));
      setTimeout(() => resultRefs.current[link.id]?.current?.focus(), 0);
      return true;
    } catch (err) {
      setResults((current) => ({ ...current, [link.id]: { kind: 'error', message: err.message } }));
      return false;
    } finally {
      setPending('');
    }
  }

  async function refreshLink(id) {
    setRefreshing(id);
    const problem = await load();
    if (problem !== null) setResults((current) => ({ ...current, [id]: { ...current[id], refreshError: problem ? `We could not refresh the list. ${problem}` : '' } }));
    setRefreshing('');
  }

  if (isNotOperator(loadError)) return <HostingOnly />;

  const heading = (
    <>
      <div className="directory-heading">
        <PageHeading id="links-title" tabIndex={-1}>Signup links</PageHeading>
        <IconControl icon="refresh" label="Refresh links" busy={loading} disabled={(busy || Boolean(pending)) && !loading} onClick={load} />
      </div>
      <p className="folio">Hosting team</p>
      <p>Create a signup link after the client's invoice is paid. Each link can be used once within 30 days. Anyone with the link can use it.</p>
    </>
  );
  // The answer says who may create a link, so the form waits for it.
  if (!links && !loadError) {
    return (
      <section aria-labelledby="links-title" className="links-loading">
        {heading}
        <LoadingState onRetry={load}>Loading the links.</LoadingState>
      </section>
    );
  }

  return (
    <section aria-labelledby="links-title">
      {heading}

      {viewOnly ? <ViewOnlyLine /> : <form noValidate onSubmit={onSubmit} className="stack section">
        <div className="field">
          <label htmlFor="link-org-name">Organization name</label>
          <input
            id="link-org-name"
            ref={fieldRef}
            type="text"
            autoCapitalize="words"
            maxLength={100}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={fieldError ? 'true' : undefined}
            aria-describedby={fieldError ? 'link-org-name-error' : undefined}
          />
          {fieldError ? <p id="link-org-name-error" className="field-error">{fieldError}</p> : null}
        </div>
        <div className="field">
          <label htmlFor="link-recipient">Recipient email</label>
          <input id="link-recipient" ref={emailRef} type="email" autoComplete="off" required maxLength={254}
            value={recipient} disabled={busy} onChange={(event) => setRecipient(event.target.value)}
            aria-invalid={emailError ? 'true' : undefined} aria-describedby={emailError ? 'link-recipient-error' : undefined} />
          {emailError ? <p id="link-recipient-error" className="field-error">{emailError}</p> : null}
        </div>
        <div><BusyButton type="submit" className="button primary" busy={busy} disabled={Boolean(pending) && !busy} pending="Creating…">Create link</BusyButton></div>
        {error ? <ActionFeedback kind="error" revealKey={error.message}>
          {error.code === 'signups-closed' ? <>Sign-ups are closed. <Link to="/review/settings">Save hosting settings and an agreement</Link> to open them.</> : error.message}
        </ActionFeedback> : null}
      </form>}

      <p className="section"><Link to="/review">Go to the review queue</Link></p>

      <h2 id="links-list-title" tabIndex={-1} className="section">Links</h2>
      {loadError && !Object.values(results).some((result) => result?.refreshError) ? <ActionFeedback kind="error">
        <p>{loadError.message}</p>
        {!links ? <BusyButton busy={loading} pending="Loading the links…" onClick={load}>Try again</BusyButton> : null}
      </ActionFeedback> : null}
      {links && links.length === 0 ? <div className="directory-empty">{viewOnly ? <p>No signup links yet.</p> : <><p>Create a signup link to invite your first client.</p><button type="button" className="button" onClick={() => fieldRef.current?.focus()}>Invite a client</button></>}</div> : null}
      {links && links.length > 0 ? (
        <ul className="cards" aria-labelledby="links-list-title">
          {links.map((link) => (
            <li key={link.id} className="card console-feedback-row" aria-label={link.organizationName}>
              <span className="card-title">{link.organizationName}</span>
              <span className="tag">{LINK_STATUS_LABELS[link.status] || 'Unavailable'}</span>
              <span className="muted">Created {formatDate(link.createdAt)}</span>
              {link.status === 'open' ? <span className="muted">Expires {formatDate(link.expiresAt)}</span> : null}
              {link.status === 'used' ? <span className="muted break">Used by {link.usedEmail}, {formatDateTime(link.usedAt)}</span> : null}
              {link.appId ? <Link to={`/review/${link.appId}`}>Open the request</Link> : null}
              {link.status === 'open' && !viewOnly ? <Revoke name={link.organizationName} onRevoke={() => revoke(link)} disabled={busy || Boolean(pending)} /> : null}
              <ActionResult result={results[link.id]} focusRef={resultRefs.current[link.id] ||= { current: null }}
                onRefresh={() => refreshLink(link.id)} refreshing={refreshing === link.id} refreshLabel="Refresh links" />
            </li>
          ))}
        </ul>
      ) : null}

      {created ? <NewLink key={created.link.id} created={created} /> : null}
    </section>
  );
}
