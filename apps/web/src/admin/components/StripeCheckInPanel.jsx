import { reasonOf } from '../userMessage.js';
import { plannerMessage } from '../plannerErrors.js';
import { useEffect, useRef, useState } from 'react';
import { askInTime, isUnsent, useDoorQueue } from '../doorQueue.js';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { addOnLabel, formatTicketTime, ticketArrivals, ticketStatusLabel, validOnText } from '../../lib/ticketingDetails.js';
import { StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, primaryButtonClass, secondaryButtonClass, ServerErrorSummary, TextAreaField, TextField } from './formControls.jsx';
import DoorCamera from './DoorCamera.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const RESULT_MESSAGES = {
  checked_in: 'Checked in. Admit this attendee.',
  already_checked_in: 'This attendee is already checked in for this event day.',
  wrong_day: 'Wrong day. This ticket is not valid today. Nobody is checked in yet.',
  invalid: 'Do not admit. This ticket is not valid.',
  saved: 'Saved on this phone, waiting for network. The ticket is not checked yet.',
  corrected: 'Check-in undone. The ticket can be checked in again if it remains valid.',
};

// The server's reason for a ticket it refuses. The words are short, for reading in a queue.
const REFUSED = {
  cancelled: 'This ticket was canceled.',
  refunded: 'This ticket was refunded.',
  unpaid: 'The order for this ticket is not paid.',
  pending_info: 'This ticket still waits for a payment or for the attendee’s details.',
  revoked: 'This person’s registration was withdrawn. Ask a member of staff.',
};

// A write whose answer was lost and that the server already ran. The door asks
// again instead of reloading the page, so staff learn who to admit.
const ALREADY_RAN = 'already-done';
// No ticket has the typed text as its code, so it can be a name.
const UNKNOWN_CODE = Symbol('unknown code');
const NOBODY = 'No ticket has this name or code. Check the spelling, or type only the last name.';
const NOT_A_TICKET = 'This QR code is not a ticket for this event. Nobody is checked in.';
const NAME_NEEDS_NETWORK = 'Finding a name needs the network. This phone can save a ticket code.';
const UNDO_NO_ANSWER = 'No answer came back. Close this and find the person by name to see if the check-in is undone. Do not scan the ticket: that checks the person in again.';
// Without a network nobody can look up a name, so only a text that can be a code is saved.
// Every code sold here has a digit; for an imported code without one, the volunteer says that it is a code.
const LOOKS_LIKE_CODE = /\d/;

/** A scan this soon after a saved one is the same visit. Later, only the server can tell the event day (#2769):
 * an evening event can start minutes after the main day ends. */
const SAME_VISIT_MS = 60 * 1000;
// What a ticket code can be: the server's rule (ticketing/index.cjs isSafeDocId).
// eslint-disable-next-line no-control-regex
const CAN_BE_CODE = /^[^/\u0000-\u001f\u007f]{1,200}$/;

/** What the server said later about a check-in this phone had saved. */
function problemText({ result, why, arrivedAt, message }, timezone) {
  if (result === 'already_checked_in') return `This ticket was already checked in${arrivedAt ? ` at ${arrivalTime(arrivedAt, timezone)}` : ''}. Two people may have used it.`;
  if (result === 'corrected') return 'It was recorded, and then someone undid this check-in.';
  const cause = message || (result === 'wrong_day' ? 'This ticket was not valid on that day.' : why ? REFUSED[why] || 'This ticket is not valid.' : 'No ticket has this code.');
  return `${cause} This check-in is not recorded.`;
}

/** A card whose saved check-in was sent since. */
function sentText({ again, sameVisit }) {
  if (!again) return 'Sent. The check-in is recorded.';
  return sameVisit ? RESULT_MESSAGES.already_checked_in : 'Sent. A ticket counts once for each event day.';
}

/** How many check-ins this phone still holds. */
function WaitingCheckIns({ queue }) {
  const count = queue.waiting.length;
  return <div role="status">{count ? <div className={`mb-sm space-y-xs rounded-admin border-admin-strong p-md ${CARD_TONES.caution}`}>
    <p className="text-admin-base font-bold">{count === 1 ? '1 check-in is' : `${count} check-ins are`} saved on this phone, waiting for network.</p>
    <p className="text-admin-sm">{queue.blocked || 'This phone sends them by itself. Keep this page open and stay signed in.'}</p>
    {queue.stored ? null : <p className="text-admin-sm">This phone cannot store them. Do not close or reload this page.</p>}
  </div> : null}</div>;
}

/** The saved check-ins that the server refused later, below the field so that they never push it away. */
function RefusedCheckIns({ queue, timezone, onClear }) {
  return queue.problems.length ? <ul role="alert" className="mt-md space-y-sm">{queue.problems.map((entry) => <li key={entry.id} className="space-y-xs rounded-admin border-admin-strong border-admin-state-error bg-admin-ground-proof p-md text-admin-ink">
    <p className="wrap-anywhere text-admin-lg font-bold">{entry.problem.name || entry.body.ticketId}</p>
    <p className="wrap-anywhere text-admin-sm">You scanned this ticket at {arrivalTime(entry.at, timezone)} without a network. {problemText(entry.problem, timezone)} Tell a member of staff.</p>
    <button type="button" className={secondaryButtonClass} aria-label={`Clear the notice about ${entry.problem.name || entry.body.ticketId}`} onClick={() => onClear(entry)}>Clear</button>
  </li>)}</ul> : null;
}

// The whole card has one color, so a person two steps away can read the result.
const CARD_TONES = {
  ok: 'border-admin-state-ok bg-admin-state-ok text-admin-ink-inverse',
  caution: 'border-admin-state-caution bg-admin-ground-proof text-admin-ink',
  error: 'border-admin-state-error bg-admin-state-error text-admin-ink-inverse',
  neutral: 'border-admin-rule-hairline bg-admin-ground-raised text-admin-ink',
};

const sameDate = (a, b, timezone) => {
  const { format } = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: timezone });
  return format(new Date(a)) === format(new Date(b));
};

/** The time alone for a check-in today, with the date for any other day. */
function arrivalTime(at, timezone) {
  const when = new Date(at);
  return sameDate(when, new Date(), timezone) ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: timezone }).format(when) : formatTicketTime(at, timezone);
}

/** One row for each person, with everything staff need to tell two people with one name apart. */
function FoundPeople({ found, busy, timezone, onCheckIn }) {
  const clock = (at) => new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: timezone }).format(new Date(at));
  const looks = (person) => JSON.stringify([person.firstName, person.lastName, person.ticketClass, person.emailStart]);
  const shared = (person) => found.people.filter((other) => looks(other) === looks(person)).length > 1;
  return <div className="mt-md">
    <p role="status" className="text-admin-sm text-admin-ink-secondary">{found.more ? `The first ${found.people.length} people. Type more of the name to find the others.`
      : `${found.people.length} ${found.people.length === 1 ? 'person' : 'people'} found.`}</p>
    <ul className="mt-xs">{found.people.map((person) => {
      const name = `${person.firstName} ${person.lastName}`.trim() || 'No name';
      // Two rows that read the same show their ticket codes, which are on the person's ticket.
      const code = shared(person) ? person.id : '';
      return <li key={person.id} className="flex items-center justify-between gap-sm border-t-admin-hairline border-admin-rule-hairline py-sm">
        <div className="min-w-0">
          <p className="wrap-anywhere text-admin-lg font-bold">{name}</p>
          <p className="wrap-anywhere text-admin-sm text-admin-ink-secondary">{[person.ticketClass, person.emailStart && `${person.emailStart}…`].filter(Boolean).join(' · ')}</p>
          {code ? <p className="wrap-anywhere font-admin-data text-admin-sm">{code}</p> : null}
          {person.status === 'valid' && !person.arrivedAt && !person.validToday ? <p className="text-admin-sm text-admin-ink-secondary">Not valid today</p> : null}
        </div>
        {person.status !== 'valid' ? <StatusBadge tone="caution">{ticketStatusLabel(person.status)}</StatusBadge>
          : person.arrivedAt ? <StatusBadge tone="ok">In at {clock(person.arrivedAt)}</StatusBadge>
            : <button type="button" className={`${primaryButtonClass} shrink-0`} aria-label={`Check in ${[name, person.ticketClass, code].filter(Boolean).join(', ')}`} aria-disabled={busy} onClick={() => onCheckIn(person.id)}>Check in</button>}
      </li>;
    })}</ul>
  </div>;
}

export default function StripeCheckInPanel({ call, timezone, days = [], volunteer = false, uid = '' }) {
  const queue = useDoorQueue({ call, uid });
  const [ticketId, setTicketId] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  // A refusal of the code itself (issue #2622): it marks the box, and the summary links to it.
  const [codeRefusal, setCodeRefusal] = useState(null);
  // The people whose name holds the typed words.
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [correction, setCorrection] = useState(null);
  const [reason, setReason] = useState('');
  const [wrongDayReason, setWrongDayReason] = useState('');
  const [wrongDayError, setWrongDayError] = useState('');
  // The event day the server counts now: undefined while it is read, null when it could not be read.
  const [today, setToday] = useState(undefined);
  const [camera, setCamera] = useState(false);
  // Why the camera did not open.
  const [cameraNote, setCameraNote] = useState('');
  // A word typed without a network that can be a name or a code.
  const [maybeCode, setMaybeCode] = useState(null);
  const busyRef = useRef(false);
  const formRef = useRef(null);
  const wrongDayRef = useRef(null);
  const severalDays = days.length > 1;
  // Each refused check-in moves focus to the ticket code (issue #2020).
  const [refusedCheck, setRefusedCheck] = useState(0);
  useFocusFirstError(formRef, refusedCheck);
  const [refusedReason, setRefusedReason] = useState(0);
  useFocusFirstError(wrongDayRef, refusedReason);

  // A scanner types into the field, so it is ready when the page opens.
  useEffect(() => { formRef.current?.querySelector('input')?.focus(); }, []);

  // A door phone can stay on this page overnight, so the day is read again
  // when the page comes back into view.
  useEffect(() => {
    if (!severalDays) return undefined;
    let active = true;
    const read = () => {
      if (document.visibilityState === 'hidden') return;
      call('ticketingCheckIn', { action: 'today' }).then(
        (answer) => { if (active) setToday(answer?.today ?? null); },
        () => { if (active) setToday((known) => known ?? null); },
      );
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => { active = false; document.removeEventListener('visibilitychange', read); };
  }, [call, severalDays]);

  const clearWrongDay = () => { setWrongDayReason(''); setWrongDayError(''); };
  const codeField = () => formRef.current?.querySelector('input');
  // The wrong-day controls go away after they are used, so focus goes back to the code.
  const focusCode = () => { codeField()?.focus(); codeField()?.select(); };

  /** Send one check-in, or keep it on this phone when no answer comes. The same id makes a repeat safe. */
  async function send(body, { typed = false, entry = queue.start(body) } = {}) {
    const earlier = queue.waiting.filter((saved) => saved.body.ticketId === body.ticketId);
    const last = earlier.at(-1);
    if (last) {
      // The time between two scans is right also on a phone whose clock is wrong.
      const sameVisit = Math.abs(entry.at - last.at) < SAME_VISIT_MS;
      // Behind the first one, so the server gets them in the order of the scans.
      if (!sameVisit) queue.save({ ...entry, earlier: earlier.map(({ id }) => id) });
      queue.flush();
      return { result: 'saved', again: true, sameVisit, id: sameVisit ? last.id : entry.id, at: last.at, code: body.ticketId };
    }
    try {
      return await queue.send(entry).catch((err) => {
        if (err.code === ALREADY_RAN) return queue.send(entry);
        throw err;
      });
    } catch (err) {
      if (!isUnsent(err)) throw err;
      if (typed && !LOOKS_LIKE_CODE.test(body.ticketId)) throw Object.assign(new Error(NAME_NEEDS_NETWORK), { code: 'name-offline', entry });
      queue.save(entry);
      return { result: 'saved', id: entry.id, at: entry.at, code: body.ticketId };
    }
  }

  function refuseCode(status, message) {
    setCodeRefusal({ status, message, fieldErrors: [{ field: 'ticketId', message }] });
    setRefusedCheck((count) => count + 1);
  }

  /** Show the people whose name, email or code holds this text. */
  async function find(search) {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setCodeRefusal(null);
    setResult(null);
    setFound(null);
    clearWrongDay();
    try {
      const answer = await askInTime(call, { action: 'findAtDoor', search });
      if (answer.people.length) setFound(answer);
      else refuseCode(404, NOBODY);
      return true;
    } catch (err) {
      const refused = err.fieldErrors?.find((segment) => segment.field === 'ticketId');
      if (refused) refuseCode(err.status, reasonOf(refused));
      else setError(isUnsent(err) ? NAME_NEEDS_NETWORK : plannerMessage(err.message));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function run(request, { lookup = false } = {}) {
    busyRef.current = true;
    setBusy(true);
    setError('');
    setCodeRefusal(null);
    setMaybeCode(null);
    try {
      const response = await request();
      if (lookup && response.result === 'invalid' && !response.ticket) return UNKNOWN_CODE;
      setResult(response);
      setFound(null);
      if (response.today) setToday(response.today);
      setCorrection(null);
      setReason('');
      clearWrongDay();
      return true;
    } catch (err) {
      const refused = err.fieldErrors?.find((segment) => segment.field === 'ticketId');
      if (refused && lookup) return UNKNOWN_CODE;
      if (refused && !correction) {
        setResult(null);
        clearWrongDay();
        refuseCode(err.status, reasonOf(refused));
      } else if (err.code === 'stale-confirmation' && !correction) {
        setResult(null);
        clearWrongDay();
        setError('This ticket changed after you checked it. Check it again.');
      } else if (err.code === 'name-offline') setMaybeCode(err.entry);
      else setError(isUnsent(err) && correction ? UNDO_NO_ANSWER : plannerMessage(err.message));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  }

  /** @returns {Promise<boolean>} whether the server answered */
  async function check(code = ticketId.trim()) {
    if (busyRef.current) return false;
    if (!code) {
      setCodeRefusal(null);
      setError('Enter a name, or scan a ticket code.');
      setRefusedCheck((count) => count + 1);
      return false;
    }
    if (/\s/.test(code)) return find(code);
    const answered = await run(() => send({ ticketId: code }, { typed: true }), { lookup: true });
    if (answered === UNKNOWN_CODE) return find(code);
    if (answered) codeField()?.select();
    return answered;
  }

  /** A code from the camera is never a name, and the picture stays open for the next person. */
  async function checkSeen(code) {
    if (busyRef.current) return;
    // The last person's green card must not stand for this one.
    setResult(null);
    setTicketId('');
    setFound(null);
    clearWrongDay();
    const answered = CAN_BE_CODE.test(code) ? await run(() => send({ ticketId: code }), { lookup: true }) : UNKNOWN_CODE;
    if (answered === UNKNOWN_CODE) setError(NOT_A_TICKET);
  }

  // The field comes back on the next paint, and takes the focus then.
  const [typing, setTyping] = useState(0);
  useEffect(() => { if (typing) codeField()?.focus(); }, [typing]);
  function closeCamera(message = '') {
    setCamera(false);
    setError('');
    setCameraNote(message);
    setTyping((count) => count + 1);
  }

  async function checkPerson(id) {
    if (busyRef.current) return;
    if (await run(() => send({ ticketId: id }))) { setTicketId(''); focusCode(); }
  }

  async function checkOther() {
    if (busyRef.current) return;
    setTicketId(result.otherTicket.id);
    if (await check(result.otherTicket.id)) focusCode();
  }

  async function admitWrongDay() {
    if (busyRef.current) return;
    if (!wrongDayReason.trim()) {
      setWrongDayError('Enter a reason to admit this person on the wrong day.');
      setRefusedReason((count) => count + 1);
      return;
    }
    const { ticket } = result;
    if (await run(() => send({
      ticketId: ticket.externalId || ticket.id, reason: wrongDayReason.trim(), expectedVersion: ticket.confirmationVersion,
    }))) focusCode();
  }

  async function undo() {
    if (busyRef.current) return;
    const own = correction.undo === 'own';
    if (!own && !reason.trim()) { setError('Enter a reason for the check-in correction.'); return; }
    await run(() => call('ticketingCheckIn', {
      ticketId: correction.externalId || correction.id, action: 'undo', ...(own ? {} : { reason: reason.trim() }), confirmed: true, expectedVersion: correction.confirmationVersion,
    }));
  }

  function clearRefused(entry) {
    queue.dismiss(entry.id);
    // Without the notice, its card would read as recorded.
    if (result?.result === 'saved' && result.id === entry.id) setResult(null);
    focusCode();
  }

  const wrongDay = result?.result === 'wrong_day';
  // The saved check-in on the card was sent since: the card says so, or the refusal takes its place.
  // A second scan of a saved ticket stays a warning.
  const again = Boolean(result?.again);
  const sent = result?.result === 'saved' && !queue.waiting.some((entry) => entry.id === result.id);
  const sentRefused = sent && queue.problems.some((entry) => entry.id === result.id);
  const tone = result?.result === 'invalid' ? 'error' : result?.result === 'corrected' ? 'neutral'
    : wrongDay || result?.result === 'already_checked_in' || (result?.result === 'saved' && (again || !sent)) ? 'caution' : 'ok';
  const todayText = today ? validOnText([today], days) : null;
  return <Panel title="Check in a person" description="Scan a ticket, or type a name. The camera picture stays on this phone and is never saved.">
    {severalDays ? <p className="mb-sm text-admin-sm text-admin-ink-secondary">{today === null
      ? 'Today’s event day could not be loaded. Check-in still uses the event’s own clock.'
      : <>Today counts as <span className="font-semibold text-admin-ink">{todayText || '…'}</span>.</>}</p> : null}
    <WaitingCheckIns queue={queue} />
    {camera ? <DoorCamera busy={busy} paused={busy || Boolean(correction) || Boolean(wrongDayReason)} onCode={checkSeen} onClose={() => closeCamera()} onRefused={closeCamera} />
    : <form ref={formRef} className="space-y-sm" onSubmit={(event) => { event.preventDefault(); check(); }}>
      <TextField label="Name or ticket code" value={ticketId} autoComplete="off" autoCapitalize="none" spellCheck={false} error={codeRefusal?.message ?? (error && !correction && !ticketId.trim() ? error : undefined)} onChange={(value) => { setTicketId(value); setResult(null); setFound(null); setCodeRefusal(null); setMaybeCode(null); setCameraNote(''); clearWrongDay(); }} />
      <div className="flex flex-wrap gap-sm">
        <button type="submit" className={primaryButtonClass} aria-busy={busy} aria-disabled={busy}>{busy ? 'Checking the ticket…' : 'Check in or find'}</button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => { setCamera(true); setCameraNote(''); setResult(null); setFound(null); setError(''); setCodeRefusal(null); setMaybeCode(null); clearWrongDay(); }}>Scan with the camera</button>
      </div>
    </form>}
    {cameraNote ? <div className="mt-sm"><Notice tone="error" message={cameraNote} /></div> : null}
    {codeRefusal ? <div className="mt-sm"><ServerErrorSummary error={codeRefusal} title="The ticket was not checked in" formRef={formRef} /></div> : null}
    {error && !correction ? <div className="mt-sm"><Notice tone="error" message={error} /></div> : null}
    {maybeCode ? <div className="mt-sm space-y-sm">
      <Notice tone="error" message={NAME_NEEDS_NETWORK} />
      <button type="button" className={`${secondaryButtonClass} wrap-anywhere`} aria-disabled={busy} onClick={async () => { if (!busyRef.current && await run(() => send(maybeCode.body, { entry: maybeCode }))) focusCode(); }}>Save “{maybeCode.body.ticketId}” as a ticket code</button>
    </div> : null}
    {found ? <FoundPeople found={found} busy={busy} timezone={timezone} onCheckIn={checkPerson} /> : null}
    {result && !sentRefused ? <div className="mt-md space-y-sm">
      <div className={`space-y-xs rounded-admin border-admin-strong p-md ${CARD_TONES[tone]}`}>
        <p role={tone === 'error' ? 'alert' : 'status'} className="text-admin-base font-bold">{(sent && sentText(result)) || (result.result === 'invalid' && REFUSED[result.why] && `Do not admit. ${REFUSED[result.why]}`) || RESULT_MESSAGES[result.result] || 'Check the ticket status before admitting this attendee.'}</p>
        {result.result === 'saved' ? <>
          {again ? <p className="text-admin-lg">This phone already saved this ticket at {arrivalTime(result.at, timezone)}. Do not admit a second person with it{severalDays && !result.sameVisit ? ' on the same event day' : ''}.</p> : null}
          <p className="wrap-anywhere font-admin-data text-admin-sm">{result.code}</p>
        </> : null}
        {result.ticket ? <>
          <p className="wrap-anywhere text-admin-title font-bold">{result.ticket.firstName} {result.ticket.lastName}</p>
          <p className="wrap-anywhere text-admin-lg font-semibold">{result.ticket.ticketClass}</p>
          {ticketArrivals(result.ticket).map((at) => {
            const wrong = result.ticket.wrongDays?.find((entry) => entry.at === at);
            return <div key={at}>
              <p className="text-admin-lg">Checked in {arrivalTime(at, timezone)}</p>
              {wrong ? <p className="wrap-anywhere text-admin-sm">Wrong day. Reason: {wrong.reason}</p> : null}
            </div>;
          })}
          {wrongDay || result.ticket.dayIds ? <dl className="grid gap-xs text-admin-sm sm:grid-cols-2">
            <div><dt className="font-semibold">Valid on</dt><dd>{validOnText(result.ticket.dayIds, days)}</dd></div>
            {wrongDay ? <div><dt className="font-semibold">Today</dt><dd>{validOnText([result.today], days)}</dd></div> : null}
          </dl> : null}
          {result.ticket.addOns?.length ? <div className="flex flex-wrap items-center gap-xs">
            <span className="text-admin-sm font-semibold">Add-ons</span>
            <ul className="flex flex-wrap gap-xs">{result.ticket.addOns.map((addOn) => <li key={addOn.id}><StatusBadge tone={addOn.status === 'valid' ? 'ok' : 'caution'}>{addOnLabel(addOn)}</StatusBadge></li>)}</ul>
          </div> : null}
          <p className="wrap-anywhere font-admin-data text-admin-sm">{result.ticket.externalId || result.ticket.id}</p>
        </> : null}
      </div>
      {result.ticket?.undo ? <button type="button" className={secondaryButtonClass} onClick={() => { setCorrection({ ...result.ticket }); setReason(''); setError(''); }}>Undo check-in</button> : null}
      {wrongDay ? <div ref={wrongDayRef} className="space-y-md">
        {result.otherTicket ? <div className="space-y-sm">
          <Notice message={`This person also has a ticket that is valid today: ${result.otherTicket.ticketClass}.`} />
          <button type="button" className={primaryButtonClass} aria-busy={busy} aria-disabled={busy} onClick={checkOther}>Check in with {result.otherTicket.ticketClass}</button>
        </div> : null}
        {volunteer ? <Notice message="To admit this person today, ask a member of staff." /> : <><TextAreaField label="Reason to admit on the wrong day" hint="Saved with your name and the time. Admins can see it on the order." value={wrongDayReason} error={wrongDayError || undefined} onChange={(value) => { setWrongDayReason(value); setWrongDayError(''); }} required maxLength={500} />
        <div className="flex flex-wrap gap-sm">
          <button type="button" className={secondaryButtonClass} aria-busy={busy} aria-disabled={busy} onClick={admitWrongDay}>Admit with this reason</button>
          <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => { setResult(null); clearWrongDay(); setError(''); focusCode(); }}>Do not admit</button>
        </div></>}
      </div> : null}
    </div> : null}
    <RefusedCheckIns queue={queue} timezone={timezone} onClear={clearRefused} />
    {correction ? <TicketingConfirmation title="Undo this check-in?" confirmLabel="Undo recorded check-in" busyLabel="Undoing the check-in…" destructive busy={busy} error={error} onClose={() => setCorrection(null)} onConfirm={undo}>
      <p>{correction.firstName} {correction.lastName} — {correction.ticketClass}.</p>
      <p className="wrap-anywhere font-admin-data text-admin-sm">Ticket: {correction.externalId || correction.id}</p>
      <p>This removes only the check-in recorded at {formatTicketTime(correction.checkedInAt, timezone)}. A valid ticket can then be admitted again. It does not refund or change ticket ownership.</p>
      {correction.undo === 'own' ? null : <TextAreaField hint="The reason stays in the ticket history." label="Reason for check-in correction" value={reason} onChange={setReason} required maxLength={500} />}
    </TicketingConfirmation> : null}
  </Panel>;
}
