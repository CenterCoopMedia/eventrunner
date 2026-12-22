// The design of the site's emails, config/email (#2343). The choice starts
// with the next email after a save. The preview and the test are rendered on
// the server (functions/src/admin/emailDesign.cjs) by the code that sends, in
// the design on this screen, saved or not.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';
import { observeSize } from '../../lib/observeSize.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';
import { buildPreviewDoc } from '../emailPreview.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import PictureChoice from '../components/PictureChoice.jsx';
import { ControlGroup, PreviewLanguageControl, usePreviewLanguage } from '../components/ThemeProof.jsx';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import { Notice, Panel, SelectField, primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';

const DESIGNS = [
  { value: 'color', name: 'Color header', summary: 'The title on a band of your brand color.' },
  { value: 'picture', name: 'Picture header', summary: 'A picture above the title. An email with no picture uses the color header.' },
  { value: 'ticket', name: 'Ticket card', summary: 'The details on a white card, on a page tinted with your color.' },
];
const SAMPLES = {
  signup: 'Event sign-up', order: 'Ticket order', announcement: 'Announcement', code: 'Sign-in code',
};
// The widths an email is read at: a phone, and the message pane of a laptop.
const WIDTHS = { phone: 390, laptop: 680 };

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
  // What the organizer picked and has not saved.
  const [picked, setPicked] = useState(null);
  const [error, setError] = useState(null);
  const [chosenSample, setSample] = useState(null);
  const sample = chosenSample ?? (hasEvents ? 'signup' : 'order');
  const [width, setWidth] = useState('phone');
  const [language, setLanguage] = usePreviewLanguage();
  const [preview, setPreview] = useState({ key: null, email: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const [test, setTest] = useState({ busy: false, note: null, error: null });
  const testKey = useRef(null);
  const edit = useEditConflict();
  const { adopt } = edit;
  const { action, set: setAction, begin, capture, unconfirmed, offline } = useAdminSaveState(null);
  const saving = action !== null || unconfirmed;

  useEffect(() => subscribeAdminDoc('config/email', (doc) => { setStored(doc); setFailed(false); }, () => setFailed(true)), []);
  const loaded = stored !== undefined;
  const saved = stored?.design ?? null;
  const unsaved = picked !== null && picked !== saved;
  const design = picked ?? saved;
  const leaveGuard = useUnsavedNavigation(unsaved, { blocked: action !== null });
  // The screen follows the saved choice until the organizer picks one. No
  // saved choice is an answer too: a first save must not replace one that
  // somebody else saved meanwhile.
  useEffect(() => { if (loaded && picked === null) adopt(stored ?? {}); }, [loaded, stored, picked, adopt]);

  const previewKey = loaded ? JSON.stringify([design, sample, language, attempt]) : null;
  useEffect(() => {
    if (!previewKey) return undefined;
    let current = true;
    call('emailDesignSample', { action: 'preview', design, sample, language }).then(
      (email) => { if (current) setPreview({ key: previewKey, email, error: null }); },
      (err) => { if (current) setPreview((last) => ({ ...last, key: previewKey, error: err.message })); },
    );
    return () => { current = false; };
  }, [previewKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key holds every value the request reads

  async function save(event) {
    event?.preventDefault();
    if (saving || !unsaved || !begin('save')) return;
    setError(null);
    const email = { design: picked };
    try {
      await call('updateEmailDesign', { email, expected: edit.expectedWhole(email) });
      adopt(email);
      setStored(email);
      setPicked((now) => (now === email.design ? null : now));
      showToast('Email design saved. Every email uses it within five minutes.');
    } catch (err) {
      if (edit.capture(err) || capture(err)) return;
      setError(err.message);
    } finally {
      setAction(null);
    }
  }

  async function sendTest() {
    if (test.busy) return;
    // A lost reply keeps its key, so a second press for the same email cannot
    // send it twice. Another email gets a key of its own.
    const email = { design, sample, language };
    const about = JSON.stringify(email);
    if (testKey.current?.about !== about) testKey.current = { about, key: crypto.randomUUID() };
    setTest({ busy: true, note: null, error: null });
    try {
      const { sentTo } = await call('emailDesignSample', { action: 'test', ...email, submissionKey: testKey.current.key }, { alreadyDone: 'resend' }); // Never a reload, which drops the choice.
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
      : saved ? `Your emails use this design: ${nameOf(saved)}.`
        : 'Your emails keep their present look until you save a design.';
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
            <form className="flex flex-col gap-md" onSubmit={save} aria-label="Email design">
              <p role="status" className="min-h-[3em] text-admin-sm text-admin-ink sm:min-h-0">{status}</p>
              <PictureChoice legend="Choose a design" value={design} onChange={setPicked} choices={DESIGNS.map((item) => ({ ...item, picture: <DesignPicture design={item.value} look={preview.email?.look} /> }))} disabled={!loaded || saving} />
              <p className="text-admin-sm text-admin-ink-secondary">A sign-in code email stays short. It takes only your logo and colors.</p>
              <AdminPendingSave busy={action !== null} to="." unconfirmed={unconfirmed} offline={offline} />
              {error ? <Notice tone="error" message={error} /> : null}
              <EditConflictNotice conflict={edit.conflict} latest={stored} labels={{ design: 'Design' }} busy={saving}
                onSaveMine={() => { edit.overrule(stored); save(); }}
                onDiscardMine={() => { adopt(stored); setPicked(null); }} />
              <div>
                <button type="submit" className={primaryButtonClass} disabled={saving || !unsaved} aria-busy={action !== null || undefined}>
                  <BusyLabel busy={action !== null} pending="Saving design…">Save design</BusyLabel>
                </button>
              </div>
            </form>
          </EditHold>
        </Panel>
        <Panel title="Preview" className="xl:sticky xl:top-[var(--admin-header-scroll-padding,0px)]">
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
            <div className="flex flex-wrap items-center gap-sm">
              <button type="button" className={secondaryButtonClass} onClick={sendTest} disabled={!loaded} aria-busy={test.busy || undefined}>
                <BusyLabel busy={test.busy} pending="Sending the test…">Send a test to yourself</BusyLabel>
              </button>
              <p role="status" className="min-w-0 text-admin-sm text-admin-ink-secondary wrap-anywhere">
                {test.error ?? test.note ?? 'The test goes only to the address you signed in with.'}
              </p>
            </div>
          </div>
        </Panel>
      </div>
      {leaveGuard.pending ? <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} /> : null}
    </div>
  );
}
