// Who gets the mail that people send to the site's own address: config/mail,
// which only the team reads. It saves on its own, because config/event, the
// document behind the rest of Event settings, is public.
import { useEffect, useMemo, useState } from 'react';
import { validateSiteMail } from 'shared/siteMail';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { useSnapshotOrder } from '../adminWriteClock.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import AdminPendingSave, { useAdminSaveState } from './AdminPendingSave.jsx';
import { Notice, TextAreaField, secondaryButtonClass } from './formControls.jsx';

const LABELS = { recipients: 'Mail recipients' };
const listOf = (text) => text.split(/[\s,;]+/).filter(Boolean);
const textOf = (doc) => (doc?.recipients ?? []).join('\n');
const sameList = (a, b) => JSON.stringify(listOf(a)) === JSON.stringify(listOf(b));
/** The server and the shared check name the field in front of each reason. */
const plainReasons = (errors) => errors.map((error) => error.replace(/^recipients: /, '')).join('. ');

export default function SiteMailRecipients({ address, onUnsaved }) {
  const call = useAdminApi();
  const { showToast } = useToast();
  // undefined until the list is read; null when none is saved.
  const [stored, setStored] = useState(undefined);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const edit = useEditConflict();
  const { reopen, adopt } = edit;
  const { action, set: setAction, begin, capture, unconfirmed, offline } = useAdminSaveState(null);
  const isNewer = useSnapshotOrder();
  useEffect(() => subscribeAdminDoc('config/mail', (doc) => {
    if (isNewer(doc?.updatedAt)) setStored(doc);
    setFailed(false);
  }, () => setFailed(true)), [isNewer]);

  const loaded = stored !== undefined;
  const saved = useMemo(() => ({ recipients: stored?.recipients ?? [] }), [stored]);
  const text = draft ?? textOf(saved);
  const unsaved = draft !== null && (unconfirmed || !sameList(draft, textOf(saved)));
  const busy = action !== null;
  useEffect(() => { onUnsaved(unsaved || busy); }, [onUnsaved, unsaved, busy]);
  useEffect(() => { if (loaded && !unsaved) reopen(saved); }, [loaded, saved, unsaved, reopen]);

  async function save() {
    if (!unsaved || busy) return;
    const sent = { recipients: listOf(draft) };
    const { errors } = validateSiteMail(sent);
    if (errors.length) { setError(plainReasons(errors)); return; }
    if (!begin('save')) return;
    setError(null);
    try {
      const answer = await call('updateSiteMail', { mail: sent, expected: edit.expectedWhole(sent, saved) }, { alreadyDone: 'unconfirmed' });
      edit.clear();
      if (isNewer(answer.updatedAt)) setStored(answer.saved);
      setDraft((now) => (now === null || sameList(now, sent.recipients.join('\n')) ? null : now));
      showToast('Mail recipients saved.');
    } catch (err) {
      edit.noteLost(err, sent);
      if (edit.capture(err) || capture(err)) return;
      setError(plainReasons(String(err.message).split('; ')));
    } finally {
      setAction(null);
    }
  }

  return (
    <div className="admin-settings-field--wide flex flex-col gap-sm">
      <TextAreaField
        label={`Mail to ${address} goes to`}
        hint="One email address on each line. Leave it empty to send this mail to every Owner of the site. Only your team sees this list."
        rows={3}
        value={text}
        onChange={(value) => { setDraft(value); setError(null); }}
        error={error}
        disabled={!loaded || busy}
      />
      {failed ? <Notice tone="error" message="The saved list did not load. Check your connection and try again." /> : null}
      <AdminPendingSave busy={busy} to="." unconfirmed={unconfirmed} offline={offline} />
      <EditConflictNotice conflict={edit.conflict} latest={stored} labels={LABELS} busy={busy}
        onSaveMine={() => { edit.overrule(stored); save(); }}
        onDiscardMine={() => { adopt(saved); setDraft(null); }} />
      <div>
        <button type="button" className={secondaryButtonClass} onClick={save} disabled={!unsaved || busy} aria-busy={busy || undefined}>
          <BusyLabel busy={busy} pending="Saving recipients…">Save recipients</BusyLabel>
        </button>
      </div>
    </div>
  );
}
