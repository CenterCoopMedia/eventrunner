// Saved announcement messages (issue #496), listed beside the email
// composer on the Announcements page.
//
// A saved message is reusable content: a name, a subject, a message and an
// optional link. The server keeps it in a private store and checks it with
// the composer's own draft check (functions/src/announcements/messages.cjs).
// Each message has its own id; the name is a label, so two may share one,
// and the list says when each changed.
//
// LOAD copies the content into the composer as a new, unsent draft. The
// audience stays as it is, and any preview or confirmation is dropped, so
// the next send needs a new preview. When the draft has edits, a
// confirmation asks first; "Keep my draft" changes nothing. A later change
// to the saved message does not change the copy, and the copy does not
// change the saved message until staff select Update.
//
// Nothing here previews, sends, or changes the site.
import { useCallback, useEffect, useRef, useState } from 'react';
import AdminPendingSave, { useAdminSaveState } from './AdminPendingSave.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import AdminIconControl from './AdminIconControl.jsx';
import { RemoveItemButton } from './listItemControls.jsx';
import { communicationsError } from './communicationsErrors.js';
import {
  Notice,
  Panel,
  ServerErrorSummary,
  TextField,
  dangerButtonClass,
  linkButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';
import { AdminLoadingState } from './adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';

const MAX_NAME_LENGTH = 80;
const CONTENT_FIELDS = ['subject', 'message', 'linkUrl', 'linkLabel', 'spanishSubject', 'spanishMessage', 'spanishLinkLabel'];
const FIELD_LABELS = {
  name: 'Name for this message',
  subject: 'Subject',
  message: 'Email message',
  linkUrl: 'Button link (optional)',
  linkLabel: 'Button label (optional)',
  spanishSubject: 'Spanish subject',
  spanishMessage: 'Spanish message',
  spanishLinkLabel: 'Spanish button label',
};

/** One open question in a row: replace the draft, rename, or remove. */
function RowQuestion({ title, children, headingRef }) {
  return (
    <section
      aria-label={title}
      className="mt-xs flex flex-col gap-xs rounded-admin-panel border-admin-strong border-admin-rule-strong px-md py-sm"
    >
      <h3 ref={headingRef} tabIndex={-1} className="text-admin-base font-bold text-admin-ink focus:outline-none">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * @param {{
 *   draft: { subject: string, message: string, linkUrl: string, linkLabel: string,
 *     spanishSubject: string, spanishMessage: string, spanishLinkLabel: string },
 *   dirty: boolean,
 *   loaded: { id: string, name: string } | null,
 *   onLoad: (message: { id: string, name: string, draft: object }) => void,
 *   onSaved: (message: { id: string, name: string }, stored?: object | null) => void,
 *   onRenamed: (message: { id: string, name: string }) => void,
 *   onRemoved: (id: string) => void,
 *   formatTime: (ms: number) => string | null,
 *   draftBody: (draft: object) => object,
 * }} props
 */
export default function AnnouncementSavedMessages({
  draft, dirty, loaded, onLoad, onSaved, onRenamed, onRemoved, formatTime, draftBody,
}) {
  const call = useAdminApi();
  const { showToast } = useToast();
  const [list, setList] = useState(null); // { messages, max }
  const [listError, setListError] = useState(null);
  const [name, setName] = useState('');
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState(null);
  // A new message has no id until the server answers, and a rename does not say which name it replaces,
  // so after either loses its answer nothing here saves again.
  const [mayRepeat, setMayRepeat] = useState(true);
  const held = unconfirmed && !mayRepeat;
  const [error, setError] = useState(null);
  // The one open question: { kind: 'replace'|'rename'|'remove', id, name }.
  const [question, setQuestion] = useState(null);
  const [newName, setNewName] = useState('');
  const [focus, setFocus] = useState(null); // { id, control } or { heading: true }

  const wrapRef = useRef(null);
  const errorRef = useRef(null);
  const questionRef = useRef(null);
  const renameRef = useRef(null);
  const controls = useRef(new Map());
  const listRead = useRef(0);
  // The saved message as this editor opened it, in the stored fields' flat
  // shape, so a refusal's field names find their values.
  const edit = useEditConflict();

  const loadList = useCallback(async () => {
    const id = ++listRead.current;
    setListError(null);
    try {
      const response = await call('announcementMessages', { action: 'list' });
      if (id !== listRead.current) return;
      setList({
        messages: Array.isArray(response?.messages) ? response.messages : [],
        max: Number.isInteger(response?.max) ? response.max : null,
      });
      setListError(null);
    } catch (err) {
      if (id === listRead.current) setListError(err);
    }
  }, [call]);

  useEffect(() => { loadList(); }, [loadList]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useEffect(() => {
    if (question?.kind === 'rename') renameRef.current?.querySelector('input')?.focus();
    else if (question) questionRef.current?.focus();
  }, [question]);
  useEffect(() => {
    if (!focus) return;
    if (focus.heading) {
      const heading = wrapRef.current?.querySelector('h2');
      if (heading) {
        heading.setAttribute('tabindex', '-1');
        heading.focus();
      }
    } else {
      controls.current.get(`${focus.control}:${focus.id}`)?.focus();
    }
    setFocus(null);
  }, [focus, list]);

  const controlRef = (control, id) => (node) => {
    const key = `${control}:${id}`;
    if (node) controls.current.set(key, node);
    else controls.current.delete(key);
  };

  async function save(id) {
    if (held || !beginSave(id ? 'update' : 'save')) return;
    setMayRepeat(Boolean(id));
    setError(null);
    const sentName = name;
    const sending = flat(name, draftBody(draft));
    try {
      const response = await call('announcementMessages', {
        action: 'save',
        ...(id ? { id } : {}),
        name,
        draft: draftBody(draft),
        ...(id ? { expected: openedExpected(sending) } : {}),
      }, { alreadyDone: 'unconfirmed' });
      const saved = response.message;
      const sent = flat(saved.name, draftBody(draft));
      // An update keeps someone else's change to a field this editor left
      // alone. When the stored message differs from what was sent, or cannot
      // be read back, the composer keeps the person's text (they may still be
      // typing) and stays marked unsaved; Load shows the stored version. What
      // was sent becomes the opened version, so the next save keeps their
      // change to a field this editor still has not touched.
      const stored = id ? await call('announcementMessages', { action: 'load', id: saved.id })
        .then((loadedBack) => loadedBack.message, () => null) : null;
      const same = !id || (stored && JSON.stringify(flat(stored.name, stored.draft)) === JSON.stringify(sent));
      edit.adopt(sent);
      // A name typed while the save and its readback ran stays as typed.
      setName((current) => (current === sentName ? saved.name : current));
      // An update passes the content read back (null when the read failed),
      // so the composer compares the draft with what is stored.
      onSaved({ id: saved.id, name: saved.name }, id ? (stored ? flat(stored.name, stored.draft) : null) : undefined);
      showToast(same ? `Saved "${saved.name}".`
        : stored ? `Saved "${saved.name}". Someone else's change to another part of it was kept. Load it again to see the whole message.`
          : `Saved "${saved.name}". Load it again to see the saved version.`);
      loadList();
    } catch (err) {
      if (edit.capture(err)) {
        edit.readLatest(() => call('announcementMessages', { action: 'load', id })
          .then(({ message }) => ({ ...message, ...flat(message.name, message.draft) })));
        return;
      }
      if (id) edit.noteLost(err, sending);
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  function flat(messageName, content) {
    return { name: messageName, ...Object.fromEntries(CONTENT_FIELDS.map((field) => [field, content?.[field] ?? ''])) };
  }

  function openedExpected(sending) {
    const opened = edit.expected(['name', ...CONTENT_FIELDS], sending);
    return opened && { name: opened.name, draft: draftBody(opened) };
  }

  function adoptMessage(message) {
    edit.adopt(message ? flat(message.name, draftBody(message.draft)) : null);
  }

  function discardMine() {
    const { latest } = edit.read;
    if (!latest) return;
    setName(latest.name);
    onLoad(latest);
    adoptMessage(latest);
  }

  async function load(message) {
    setQuestion(null);
    setBusy(`load:${message.id}`);
    setError(null);
    try {
      const response = await call('announcementMessages', { action: 'load', id: message.id });
      setName(response.message.name);
      onLoad(response.message);
      adoptMessage(response.message);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  function askLoad(message) {
    if (busy) return;
    if (dirty) setQuestion({ kind: 'replace', id: message.id, name: message.name });
    else load(message);
  }

  function closeQuestion(control) {
    const { id } = question;
    setQuestion(null);
    setFocus({ id, control });
  }

  function askRename(message) {
    if (busy) return;
    setNewName(message.name);
    setQuestion({ kind: 'rename', id: message.id, name: message.name });
  }

  async function rename(event) {
    event.preventDefault();
    if (busy) return;
    const { id } = question;
    if (held || !beginSave(`rename:${id}`)) return;
    setMayRepeat(false);
    setError(null);
    try {
      const response = await call('announcementMessages', { action: 'rename', id, name: newName }, { alreadyDone: 'unconfirmed' });
      const renamed = response.message;
      setList((current) => ({
        ...current,
        messages: current.messages.map((m) => (m.id === id ? { ...m, ...renamed } : m)),
      }));
      if (loaded?.id === id) setName(renamed.name);
      if (loaded?.id === id && edit.expected(['name'])) edit.merge({ name: renamed.name });
      onRenamed({ id, name: renamed.name });
      setQuestion(null);
      setFocus({ id, control: 'rename' });
    } catch (err) {
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    const { id, name: removedName } = question;
    setBusy(`remove:${id}`);
    setError(null);
    try {
      // The version the list showed: a message changed since is not removed.
      const shown = list?.messages?.find((m) => m.id === id);
      await call('announcementMessages', { action: 'remove', id, expectedVersion: shown?.confirmationVersion }, { alreadyDone: 'unconfirmed' });
      setList((current) => ({ ...current, messages: current.messages.filter((m) => m.id !== id) }));
      onRemoved(id);
      setQuestion(null);
      showToast(`Removed "${removedName}".`);
      setFocus({ heading: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  const messages = list?.messages ?? [];
  const full = list?.max != null && messages.length >= list.max;
  const saving = busy === 'save' || busy === 'update' || Boolean(busy?.startsWith('rename:'));

  return (
    <div ref={wrapRef}>
      <Panel
        title="Saved messages"
        description="Save messages you send often and reuse them in a new email."
      >
        <div className="flex flex-col gap-sm">
          <AdminPendingSave busy={saving} unconfirmed={unconfirmed} offline={offline} startOver={held ? 'reload this page' : undefined} />
          <EditConflictNotice
            conflict={edit.conflict}
            read={edit.read}
            labels={FIELD_LABELS}
            busy={Boolean(busy)}
            onSaveMine={() => { const { latest } = edit.read; edit.overrule(latest); save(loaded?.id ?? latest.id); }}
            onDiscardMine={discardMine}
          />
          <ServerErrorSummary error={error ? { code: error.code, status: error.status, message: communicationsError(error, 'The message could not be saved. Check the message and try again.') } : null} errorRef={errorRef} refusedTitle="This message was not saved" />
          {loaded ? (
            <p className="text-admin-sm text-admin-ink">
              {`Using “${loaded.name}”. Save changes to update the saved message.`}
            </p>
          ) : null}
          <TextField
            label="Name for this message"
            value={name}
            maxLength={MAX_NAME_LENGTH}
            onChange={setName}
          />
          <div className="flex flex-wrap gap-xs">
            <button
              type="button"
              className={secondaryButtonClass}
              aria-busy={busy === 'save' ? 'true' : undefined}
              aria-disabled={busy || held || full ? 'true' : undefined}
              onClick={() => { if (!full) save(null); }}
            >
              <BusyLabel busy={busy === 'save'} pending="Saving the new message…">Save new message</BusyLabel>
            </button>
            {loaded ? (
              <button
                type="button"
                className={secondaryButtonClass}
                aria-busy={busy === 'update' ? 'true' : undefined}
                aria-disabled={busy || held ? 'true' : undefined}
                onClick={() => save(loaded.id)}
              >
                <BusyLabel busy={busy === 'update'} pending="Saving the message…">Save changes</BusyLabel>
              </button>
            ) : null}
          </div>
          {full ? (
            <Notice
              tone="caution"
              message={`You have ${list.max} saved messages. Remove one to save a new message.`}
            />
          ) : null}

          {list === null && !listError ? <AdminLoadingState label="Loading the saved messages…" onRetry={loadList} /> : null}
          {listError ? <Notice tone="error" message={communicationsError(listError, 'Saved messages could not be loaded. Refresh the page to try again.')} /> : null}
          {list && messages.length === 0 ? (
            <p className="text-admin-sm text-admin-ink-secondary">No saved messages yet. Write a message, name it, then save it.</p>
          ) : null}
          {messages.length > 0 ? (
            <ul className="flex flex-col border-t-admin-hairline border-admin-rule-hairline">
              {messages.map((message) => {
                const when = formatTime(message.updatedAt);
                const open = question?.id === message.id ? question : null;
                return (
                  <li key={message.id} className="flex flex-col gap-3xs border-b-admin-hairline border-admin-rule-hairline py-sm last:border-b-0">
                    <span className="font-semibold text-admin-ink">{message.name}</span>
                    <span className="text-admin-sm text-admin-ink">{message.subject}</span>
                    {when ? <span className="text-admin-sm tabular-nums text-admin-ink-secondary">{`Changed ${when}`}</span> : null}
                    <div className="flex flex-wrap gap-xs">
                      <button
                        type="button"
                        ref={controlRef('load', message.id)}
                        className={linkButtonClass}
                        aria-busy={busy === `load:${message.id}` ? 'true' : undefined}
                        onClick={() => askLoad(message)}
                      >
                        Load
                      </button>
                      <AdminIconControl ref={controlRef('rename', message.id)} className={linkButtonClass} onClick={() => askRename(message)} label="Rename" icon="edit" />
                      <RemoveItemButton ref={controlRef('remove', message.id)} name={`Remove ${message.name}`} onClick={() => { if (!busy) setQuestion({ kind: 'remove', id: message.id, name: message.name }); }} />
                    </div>
                    {open?.kind === 'replace' ? (
                      <RowQuestion title={`Replace your draft with "${open.name}"?`} headingRef={questionRef}>
                        <p className="text-admin-sm text-admin-ink">
                          Your unsaved changes will be replaced by this saved message.
                        </p>
                        <div className="flex flex-wrap gap-xs">
                          <button type="button" className={secondaryButtonClass} onClick={() => load(message)}>
                            Replace draft
                          </button>
                          <button type="button" className={secondaryButtonClass} onClick={() => closeQuestion('load')}>
                            Keep my draft
                          </button>
                        </div>
                      </RowQuestion>
                    ) : null}
                    {open?.kind === 'rename' ? (
                      <form ref={renameRef} className="mt-xs flex flex-col gap-xs" onSubmit={rename}>
                        <TextField label="New name" value={newName} maxLength={MAX_NAME_LENGTH} onChange={setNewName} />
                        <div className="flex flex-wrap gap-xs">
                          <button type="submit" className={secondaryButtonClass} aria-busy={busy === `rename:${message.id}` ? 'true' : undefined}>
                            <BusyLabel busy={busy === `rename:${message.id}`} pending="Saving the name…">Save name</BusyLabel>
                          </button>
                          <button type="button" className={secondaryButtonClass} onClick={() => closeQuestion('rename')}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}
                    {open?.kind === 'remove' ? (
                      <RowQuestion title={`Remove "${open.name}"?`} headingRef={questionRef}>
                        <p className="text-admin-sm text-admin-ink">
                          This removes the saved message. Emails already sent are kept. This cannot be undone.
                        </p>
                        <div className="flex flex-wrap gap-xs">
                          <button
                            type="button"
                            className={dangerButtonClass}
                            aria-busy={busy === `remove:${message.id}` ? 'true' : undefined}
                            onClick={remove}
                          >
                            {`Remove "${open.name}"`}
                          </button>
                          <button type="button" className={secondaryButtonClass} onClick={() => closeQuestion('remove')}>
                            Keep it
                          </button>
                        </div>
                      </RowQuestion>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
