// The design of the site's emails, config/email (#2343). The choice starts
// with the next email after a save. The preview and the test are rendered on
// the server (functions/src/admin/emailDesign.cjs) by the code that sends, in
// the design on this screen, saved or not.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { EMAIL_OVERRIDE_KEYS, EMAIL_WORD_KEYS, validateEmailDesign } from 'shared/emailDesign';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';
import { observeSize } from '../../lib/observeSize.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { useSnapshotOrder } from '../adminWriteClock.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';
import { buildPreviewDoc } from '../emailPreview.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import EmailLookFields from '../components/EmailLookFields.jsx';
import EmailWordsFields from '../components/EmailWordsFields.jsx';
import PictureChoice from '../components/PictureChoice.jsx';
import TestRecipientField from '../components/TestRecipientField.jsx';
import { ControlGroup, PreviewLanguageControl, usePreviewLanguage } from '../components/ThemeProof.jsx';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import { Notice, Panel, SelectField, ServerErrorSummary, primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';
import { isFieldRefusal } from '../contentError.js';

const DESIGNS = [
  { value: 'color', name: 'Color header', summary: 'The title on a band of your brand color.' },
  { value: 'picture', name: 'Picture header', summary: 'A picture above the title. An email with no picture uses the color header.' },
  { value: 'ticket', name: 'Detail card', summary: 'The details on a white card, on a page tinted with your color.' },
];
const SAMPLES = {
  signup: 'Event sign-up', order: 'Ticket order', announcement: 'Announcement', code: 'Sign-in code',
};
// The widths an email is read at: a phone, and the message pane of a laptop.
const WIDTHS = { phone: 390, laptop: 680 };

const LABELS = {
  design: 'Design', headerImage: 'Header picture', alt: 'Picture description', brandColor: 'Main color',
  buttonColor: 'Button color', headingFont: 'Title font', bodyFont: 'Text font', logo: 'Logo',
  ...Object.fromEntries(EMAIL_WORD_KEYS.map((key) => {
    const [, language, field] = key.split('_');
    return [key, `${{ subject: 'Subject', opening: 'Opening words', closing: 'Closing words' }[field]}${language === 'es' ? ' in Spanish' : ''}`];
  })),
};
// A drag in a color picker changes the draft many times a second.
const PREVIEW_DELAY_MS = 250;

/** config/email without its stamps and without blank fields, in one key order. Empty when nothing is chosen. */
function emailChoice(doc) {
  return Object.fromEntries(['design', ...EMAIL_OVERRIDE_KEYS, ...EMAIL_WORD_KEYS].filter((key) => doc?.[key]).map((key) => [key, doc[key]]));
}
const sameChoice = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** "must be a hex color" → "Must be a hex color.", as a field shows it. */
const sentence = (message) => `${message[0].toUpperCase()}${message.slice(1)}${/[.!?]$/.test(message) ? '' : '.'}`;

/** The message for each field that cannot be saved. */
function choiceErrors(email) {
  return Object.fromEntries(validateEmailDesign(email).errors.map((line) => {
    const at = line.indexOf(': ');
    return [line.slice(0, at), sentence(line.slice(at + 2))];
  }));
}

/**
 * A refusal of the server that names the fields of the choice (#2616), each
 * segment in the words its field shows, so ServerErrorSummary links it. The
 * server joins the shared check's `key: message` lines, and adminApi puts
 * the key's label first; the field already says which it is.
 */
function refusalOf(err) {
  // The design choice marks no field, so its segment keeps its label.
  const keys = new Set([...EMAIL_OVERRIDE_KEYS, ...EMAIL_WORD_KEYS]);
  if (!isFieldRefusal(err) || !err.fieldErrors.some((segment) => keys.has(segment.field))) return null;
  return {
    status: err.status,
    message: err.message,
    fieldErrors: err.fieldErrors.map((segment) => (keys.has(segment.field)
      ? { field: segment.field, message: sentence(segment.message.replace(/^[^:]+:\s*/, '')) }
      : segment)),
  };
}

// Until the site's colors are read, a picture draws in the admin's own.
const GROUND = 'rgb(var(--admin-ground-raised-rgb))';
const INK = 'rgb(var(--admin-ink-secondary-rgb))';
const PLAIN = Object.fromEntries(DESIGNS.map(({ value }) => [value, {
  head: { ground: value === 'color' ? INK : GROUND, text: value === 'color' ? GROUND : INK },
  body: { ground: GROUND, text: INK }, card: { ground: GROUND }, rule: INK,
  date: { ground: INK, lead: GROUND }, button: { ground: INK, text: GROUND }, foot: { ground: INK, text: GROUND },
}]));

/** One design as a small drawing of an email, in the site's own colors. */
function DesignPicture({ design, look }) {
  const c = (look ?? PLAIN)[design];
  const bar = (x, y, width, height, fill) => <rect x={x} y={y} width={width} height={height} rx={height / 2} fill={fill} />;
  const button = (x, y, width) => (
    <>
      <rect x={x} y={y} width={width} height="7" rx="1" fill={c.button.ground} />
      {bar(x + width / 2 - 10, y + 2.75, 20, 1.5, c.button.text)}
    </>
  );
  return (
    <svg viewBox="0 0 96 72" className="admin-picture-choice__picture" aria-hidden="true" focusable="false">
      <rect width="96" height="72" fill={look?.canvas ?? 'rgb(var(--admin-ground-soft-rgb))'} />
      <rect x="12" y="6" width="72" height="54" fill={c.body.ground} />
      {design === 'color' ? (
        <>
          <rect x="12" y="6" width="72" height="22" fill={c.head.ground} />
          {bar(17, 10, 16, 2, c.head.text)}
          {bar(17, 18, 46, 4, c.head.text)}
          <rect x="17" y="32" width="10" height="10" fill={c.date.ground} />
          {bar(19, 36, 6, 2, c.date.lead)}
          {bar(31, 33.5, 34, 2, c.body.text)}
          {bar(31, 38.5, 24, 2, c.body.text)}
          {button(17, 47, 62)}
        </>
      ) : design === 'picture' ? (
        <>
          {bar(17, 8.5, 16, 2, c.head.text)}
          <rect x="12" y="13" width="72" height="19" fill={c.date.ground} />
          <circle cx="68" cy="19" r="3" fill={c.date.lead} />
          <path d="M12 32 30 19l13 9 9-6 32 10z" fill={c.date.lead} opacity="0.6" />
          {bar(17, 36, 46, 4, c.body.text)}
          {bar(17, 43, 34, 2, c.body.text)}
          {button(17, 49, 62)}
        </>
      ) : (
        <>
          {bar(17, 10, 46, 4, c.body.text)}
          <rect x="17" y="18" width="62" height="38" fill={c.card.ground} />
          {bar(21, 22, 34, 3, c.body.text)}
          <path d="M17 30h62" stroke={c.rule} strokeDasharray="2 1.5" />
          {bar(21, 34, 28, 2, c.body.text)}
          {bar(21, 39, 20, 2, c.body.text)}
          {button(21, 45, 54)}
        </>
      )}
      <rect x="12" y="60" width="72" height="8" fill={c.foot.ground} />
      {bar(17, 63, 30, 2, c.foot.text)}
    </svg>
  );
}

/** The email at one reading width, scaled down to the room there is. */
function EmailFrame({ html, width, busy }) {
  const boxRef = useRef(null);
  const [room, setRoom] = useState(null);
  const srcDoc = useMemo(() => (html ? buildPreviewDoc(html, { remoteImages: true }) : null), [html]);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = () => setRoom({ width: box.clientWidth, height: box.clientHeight });
    measure();
    const observer = observeSize(box, measure);
    return () => observer.disconnect();
  }, []);
  const scale = room?.width ? Math.min(1, room.width / width) : 1;
  return (
    <div ref={boxRef} aria-busy={busy} className="h-[36rem] overflow-hidden rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-soft">
      {srcDoc && room ? (
        <iframe
          sandbox=""
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          title="Email preview"
          className="mx-auto block max-w-none [color-scheme:light]"
          style={{
            width, height: room.height / scale,
            ...(scale < 1 ? { marginInline: 0, transform: `scale(${scale})`, transformOrigin: '0 0' } : {}),
          }}
        />
      ) : null}
    </div>
  );
}

export default function AdminEmailDesign() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const { features } = useEventConfig();
  const hasEvents = features?.events === true;
  // undefined until the choice is read; null when none is saved.
  const [stored, setStored] = useState(undefined);
  const [failed, setFailed] = useState(false);
  // The whole choice as the organizer changed it, or null when nothing is unsaved.
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  // A refused save that names fields (refusalOf). Each field shows its
  // reason until it changes; ServerErrorSummary alone announces it.
  const [refused, setRefused] = useState(null);
  const formRef = useRef(null);
  const refusedRef = useRef(null);
  // Counts refusals as they arrive: only a new one takes the focus, not a
  // field that drops its reason while the person corrects it.
  const [refusals, setRefusals] = useState(0);
  useEffect(() => { if (refusals) refusedRef.current?.focus(); }, [refusals]);
  const [chosenSample, setSample] = useState(null);
  // The one email of this site whose words an organizer writes here.
  const written = hasEvents ? 'signup' : 'order';
  const sample = chosenSample ?? written;
  const [width, setWidth] = useState('phone');
  const [language, setLanguage] = usePreviewLanguage();
  const [preview, setPreview] = useState({ key: null, email: null, error: null });
  // What a blank words field sends. An answer about another sample has none, so the last ones stay.
  const [blankWords, setBlankWords] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [test, setTest] = useState({ busy: false, note: null, error: null });
  const [testTo, setTestTo] = useState('');
  const testKey = useRef(null);
  const edit = useEditConflict();
  const { adopt, reopen } = edit;
  const { action, set: setAction, begin, capture, unconfirmed, offline } = useAdminSaveState(null);
  const saving = action !== null;

  // The listener and the reply to a save can cross; the newer one stays.
  const isNewer = useSnapshotOrder();
  useEffect(() => subscribeAdminDoc('config/email', (doc) => {
    if (isNewer(doc?.updatedAt)) setStored(doc);
    setFailed(false);
  }, () => setFailed(true)), [isNewer]);
  const loaded = stored !== undefined;
  const saved = useMemo(() => emailChoice(stored), [stored]);
  const email = draft ?? saved;
  const unsaved = draft !== null && (unconfirmed || !sameChoice(draft, saved));
  const errors = choiceErrors(email);
  const valid = Object.keys(errors).length === 0;
  const refusedErrors = Object.fromEntries((refused?.fieldErrors ?? []).filter((segment) => segment.field).map((segment) => [segment.field, segment.message]));
  const shownErrors = { ...refusedErrors, ...errors };
  const change = (fields) => {
    // A description goes away with its picture.
    const next = emailChoice({ ...email, ...fields, ...(fields.headerImage === '' ? { alt: '' } : {}) });
    setDraft(!unconfirmed && sameChoice(next, saved) ? null : next);
    // A changed field no longer shows the server's reason.
    setRefused((last) => {
      if (!last) return last;
      const left = last.fieldErrors.filter((segment) => !Object.hasOwn(fields, segment.field));
      if (left.length === last.fieldErrors.length) return last;
      return left.length ? { ...last, fieldErrors: left } : null;
    });
  };
  const leaveGuard = useUnsavedNavigation(unsaved, { blocked: action !== null });
  // The screen follows the saved choice until the organizer changes it. No
  // saved choice is an answer too: a first save must not replace one that
  // somebody else saved meanwhile.
  useEffect(() => { if (loaded && !unsaved) reopen(saved); }, [loaded, saved, unsaved, reopen]);

  // A picture shows before its description is written. Any other field that
  // is wrong, such as half a color, keeps the last preview.
  const previewed = email.headerImage && !email.alt?.trim() ? { ...email, alt: 'Picture' } : email;
  const previewKey = loaded && Object.keys(choiceErrors(previewed)).length === 0 ? JSON.stringify([previewed, sample, language, attempt]) : null;
  const firstPreview = useRef(true);
  useEffect(() => {
    if (!previewKey) return undefined;
    let current = true;
    const ask = () => call('emailDesignSample', { action: 'preview', email: previewed, sample, language }).then(
      (answer) => {
        if (!current) return;
        setPreview({ key: previewKey, email: answer, error: null });
        if (answer.words) setBlankWords(answer.words);
      },
      (err) => { if (current) setPreview((last) => ({ ...last, key: previewKey, error: err.message })); },
    );
    if (firstPreview.current) ask();
    const timer = firstPreview.current ? null : setTimeout(ask, PREVIEW_DELAY_MS);
    firstPreview.current = false;
    return () => { current = false; clearTimeout(timer); };
  }, [previewKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key holds every value the request reads

  async function save(event) {
    event?.preventDefault();
    if (saving || !unsaved || !valid || !begin('save')) return;
    setError(null);
    setRefused(null);
    const sent = draft;
    try {
      // The stored choice can hold a field that somebody else changed meanwhile.
      const answer = await call('updateEmailDesign', { email: sent, expected: edit.expectedWhole(sent, saved) }, { alreadyDone: 'unconfirmed' });
      edit.clear();
      if (isNewer(answer.updatedAt)) setStored(answer.saved);
      setDraft((now) => (sameChoice(now, sent) ? null : now));
      showToast('Changes saved. Every email uses them within five minutes.');
    } catch (err) {
      edit.noteLost(err, sent);
      if (edit.capture(err) || capture(err)) return;
      const named = refusalOf(err);
      if (named) {
        setRefused(named);
        setRefusals((count) => count + 1);
      } else setError(err.message);
    } finally {
      setAction(null);
    }
  }

  async function sendTest() {
    if (test.busy) return;
    // A lost reply keeps its key, so a second press for the same email cannot
    // send it twice. Another email gets a key of its own.
    const request = { email, sample, language, ...(testTo ? { to: testTo } : {}) };
    const about = JSON.stringify(request);
    if (testKey.current?.about !== about) testKey.current = { about, key: crypto.randomUUID() };
    setTest({ busy: true, note: null, error: null });
    try {
      const { sentTo } = await call('emailDesignSample', { action: 'test', ...request, submissionKey: testKey.current.key }, { alreadyDone: 'resend' }); // Never a reload, which drops the choice.
      testKey.current = null;
      setTest({ busy: false, note: `Test sent to ${sentTo}.`, error: null });
    } catch (err) {
      if (!isUnconfirmedError(err) && err.code !== 'send-pending') testKey.current = null;
      setTest({ busy: false, note: null, error: err.message });
    }
  }

  const nameOf = (value) => DESIGNS.find((item) => item.value === value)?.name;
  const status = failed ? 'The saved design did not load. Check your connection and try again.'
    : !loaded ? 'Loading the saved design…'
      : saved.design ? `Your emails use this design: ${nameOf(saved.design)}.`
        : 'Your emails keep their present look until you save a design.';
  const found = preview.email?.found;
  const missing = preview.key !== previewKey || !found || sample === 'code' ? null
    : email.logo && !found.logo ? 'The logo is not ready for email yet. A new upload takes about a minute.'
      : email.design !== 'picture' || found.picture ? null
        : email.headerImage ? 'The header picture is not ready for email yet. A new upload takes about a minute.'
          : 'Your home page has no picture that an email can show, so this email uses the color header. You can choose a header picture.';
  const samples = Object.keys(SAMPLES).filter((id) => id !== (hasEvents ? 'order' : 'signup'));

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Email design"
        description="Choose how your emails look. They take the colors, fonts and logo of your site, and follow it when it changes."
      />
      <div className="grid min-w-0 gap-md xl:grid-cols-2 xl:items-start">
        <Panel title="Design">
          <EditHold holdKey="config/email">
            <form ref={formRef} className="flex flex-col gap-md" onSubmit={save} aria-label="Email design">
              <p role="status" className="min-h-[3em] text-admin-sm text-admin-ink sm:min-h-0">{status}</p>
              <PictureChoice legend="Choose a design" value={email.design ?? null} onChange={(design) => change({ design })} choices={DESIGNS.map((item) => ({ ...item, picture: <DesignPicture design={item.value} look={preview.email?.look} /> }))} disabled={!loaded || saving} />
              <p className="text-admin-sm text-admin-ink-secondary">A sign-in code email stays short. It takes only your logo and colors.</p>
              {/* Which fields there are depends on the saved design, so they do not show before it is read. */}
              <div className={`flex min-w-0 flex-col gap-md${loaded ? '' : ' invisible'}`}>
                <EmailLookFields email={email} look={preview.email?.look} errors={shownErrors} disabled={!email.design || saving} onChange={change}
                  onReset={() => change(Object.fromEntries(EMAIL_OVERRIDE_KEYS.map((key) => [key, ''])))} changed={EMAIL_OVERRIDE_KEYS.some((key) => email[key])} />
                <EmailWordsFields kind={written} email={email} blank={blankWords} errors={shownErrors} disabled={!loaded || saving}
                  onChange={(fields, inLanguage) => { change(fields); setSample(written); setLanguage(inLanguage); }} />
                <p className="text-admin-sm text-admin-ink-secondary">
                  You write the words of other emails where you send them: <Link className="underline" to="/admin/announcements">Announcements</Link>
                  {hasEvents ? null : <> and <Link className="underline" to="/admin/reminders">Scheduled reminders</Link></>}.
                </p>
                <AdminPendingSave busy={action !== null} to="." unconfirmed={unconfirmed} offline={offline} />
                {error ? <Notice tone="error" message={error} /> : null}
                <ServerErrorSummary error={refused} errorRef={refusedRef} formRef={formRef} />
                <EditConflictNotice conflict={edit.conflict} latest={stored} labels={LABELS} busy={saving}
                  onSaveMine={() => { edit.overrule(stored); save(); }}
                  onDiscardMine={() => { adopt(saved); setDraft(null); }} />
                <div>
                  <button type="submit" className={primaryButtonClass} disabled={saving || !unsaved || !valid} aria-busy={action !== null || undefined}>
                    <BusyLabel busy={action !== null} pending="Saving changes…">Save changes</BusyLabel>
                  </button>
                </div>
              </div>
            </form>
          </EditHold>
        </Panel>
        {/* Under the form in one column, so it waits for the form's height. */}
        <Panel title="Preview" className={`xl:sticky xl:top-[var(--admin-header-scroll-padding,0px)]${loaded ? '' : ' max-xl:invisible'}`}>
          <div className="flex flex-col gap-sm">
            <div className="flex flex-wrap items-end gap-sm">
              <SelectField label="Email" value={sample} onChange={setSample} options={samples.map((id) => ({ value: id, label: SAMPLES[id] }))} />
              <ControlGroup label="Preview width" value={width} onChange={setWidth} options={[{ value: 'phone', label: 'Phone' }, { value: 'laptop', label: 'Laptop' }]} />
              <PreviewLanguageControl value={language} onChange={setLanguage} />
            </div>
            <p className="truncate text-admin-sm text-admin-ink"><span className="font-semibold">Subject:</span> {preview.email?.subject ?? '…'}</p>
            <EmailFrame html={preview.email?.html} width={WIDTHS[width]} busy={preview.key !== previewKey} />
            {preview.error ? (
              <Notice tone="error" message={preview.error}>
                {' '}<button type="button" className="underline" onClick={() => setAttempt((count) => count + 1)}>Try again</button>
              </Notice>
            ) : null}
            <div className="flex flex-wrap items-end gap-sm">
              <TestRecipientField value={testTo} onChange={setTestTo} />
              <button type="button" className={secondaryButtonClass} onClick={sendTest} disabled={!loaded || !valid} aria-busy={test.busy || undefined}>
                <BusyLabel busy={test.busy} pending="Sending the test…">Send a test</BusyLabel>
              </button>
              <p role="status" className="w-full text-admin-sm text-admin-ink-secondary wrap-anywhere">
                {test.error ?? test.note ?? 'The test email says who sent it.'}
              </p>
            </div>
            {missing ? (
              <Notice message={missing}>
                {' '}<button type="button" className="underline" onClick={() => setAttempt((count) => count + 1)}>Look again</button>
              </Notice>
            ) : null}
          </div>
        </Panel>
      </div>
      {leaveGuard.pending ? <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} /> : null}
    </div>
  );
}
