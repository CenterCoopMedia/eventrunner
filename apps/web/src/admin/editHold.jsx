import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { registerEditHold } from '../lib/editHoldRegistry.js';
import { showHiddenAsk } from './hiddenAsks.js';
import { keyName } from '../lib/keyName.js';
import { observeSize } from '../lib/observeSize.js';
import { useMountedElement } from '../lib/useMountedElement.js';
import { claimsOnOpen } from './agentBrowser.js';
import { EditHoldContext, EditHoldSaveContext } from './editHoldContext.js';
import AdminIcon from './components/AdminIcon.jsx';
import { useFloatingBar } from './components/SaveBar.jsx';
import './editHold.css';
import {
  accountName, answerCheck, askHold, claimAdopts, claimHold, giveHold, holdOwner, isMine, keepHold, leaveHold, newInstance, openInstance, predatesClaim, sendHoldExit,
  subscribeHold,
} from './editHoldSource.js';

// One editor at a time (#1708). The first staff member to open a record
// holds it. Anyone else reads it and may ask to edit, or take it over at
// once after a confirmation, for a tab the holder left open or a browser
// that closed without letting go. Whoever loses the record is told in the
// hold bar, and what they typed stays in the form so it can be copied, but
// nothing in the form saves until they hold it again.
// The hold ends when its editor closes, the page is left or the person
// signs out. A holder whose tab is hidden is shown as away.
//
// A browser that crashed or lost its connection cannot let go (#2582). So
// the next person to open the record checks: their editor marks the hold,
// and the holder's open tab, which listens to it, removes the mark. A hold
// still marked after CHECK_WAIT_MS is over, and that person edits at once.
// If the silent tab comes back before they change anything, their editor
// gives the record back; after that the tab asks like anyone else. The
// outdated-save refusal (editConflict.jsx) still guards every save.
//
// Cost: one write on open, one on close and one listener on the open
// record's hold. Nothing runs while one person edits. Another person who
// opens the record costs two writes: a check and its answer. A hold stored without
// a name costs one read of the holder's account, once per page load.
//
// Two places show the hold (#1902). The hold line keeps one height above
// the fields from the first render, so nothing under it moves. Whenever
// this tab cannot edit, or the holder is asked for the record, the hold bar
// says who has it and what to do: it floats where the save bar would
// (over the header, or along the bottom on a phone), or takes the footer of
// a side panel. It renders in place, so it is hidden, inert or in a modal
// dialog's top layer exactly as its editor is. A press on a locked control
// brings focus to the bar.

const NO_HOLD = { key: null, hold: null, hadIt: false };
const NO_NAME = 'Another organizer';

// How long a check waits for the holder's tab. Measured with every byte to
// and from that tab delayed: 0.1 s with no delay, 0.6 s on Slow 4G (562 ms
// round trip) and 2.3 s after a minute idle there; on 3G (2 s round trip)
// 2.4 s, and 8.1 s after a minute idle. A wrong guess loses nothing: the tab
// is told, its save is refused and its text stays.
export const CHECK_WAIT_MS = 10_000;

/**
 * The hold on the record at `key` ('collection/recordId'), or none when
 * `key` is null (a record that does not exist yet).
 *
 * state: 'off' | 'checking' | 'mine' | 'held' | 'free' | 'taken' | 'failed'
 */
export function useEditHold(key) {
  const [seen, setSeen] = useState(NO_HOLD);
  const [pending, setPending] = useState(false);
  const [confirmedClaim, setConfirmedClaim] = useState(null);
  const [failed, setFailed] = useState(false);
  // Typed into the form before the hold was known: those words stay
  // selectable even if someone else turns out to hold the record.
  const [typedEarly, setTypedEarly] = useState(false);
  // An agent's browser reads until it asks to edit (agentBrowser.js). The
  // ref lets a back-forward-cache restore see an Edit pressed since.
  const [reader, setReader] = useState(() => !claimsOnOpen());
  const readerRef = useRef(reader);
  // Presses on locked controls, so the bar can answer each one.
  const [nudges, setNudges] = useState(0);
  // Account names for people a hold or ask names only by uid.
  const [names, setNames] = useState({});
  // The open editor: its record and its id in the hold. A write that lands
  // after that editor closed is taken back.
  const opened = useRef(null);
  // The editor this one is checking on: { instance } of the hold, or null.
  const [checking, setChecking] = useState(null);
  // The silent editor this one replaced, until something here is changed.
  const replaced = useRef(null);
  // Something here may have been changed since the editor opened, also while
  // the first check or the wait for an answer was still out.
  const touched = useRef(false);
  // Whether this editor is giving the record back to that one, unchanged.
  const gaveBack = useRef(false);
  // The hold line, where focus goes when the bar does.
  const lineId = useId();

  // Only a failed claim lets the person edit unchecked; a failed ask,
  // answer or give leaves the bar as it was.
  const run = useCallback((key, instance, write, { claim = false } = {}) => {
    setPending(true);
    Promise.resolve().then(write).then(
      (wrote) => {
        if (opened.current?.instance !== instance) {
          if (wrote === true) leaveHold(key, instance).catch(() => {});
          return;
        }
        if (claim && wrote === true) setConfirmedClaim(instance);
        if (wrote === 'checking') setChecking(instance);
        setPending(false);
      },
      () => {
        if (opened.current?.instance !== instance) return;
        setPending(false);
        if (claim) setFailed(true);
      },
    );
  }, []);

  // Before paint, so an editor never shows a hold state its listener has
  // already answered.
  useLayoutEffect(() => {
    if (!key) return undefined;
    // A new id each time the editor opens, even for the same mount (React
    // runs this twice in development), so the release from an earlier open
    // can end only that open's hold, never the one the next open claimed.
    const instance = newInstance();
    const closeInstance = openInstance(instance);
    opened.current = { key, instance };
    setFailed(false);
    setTypedEarly(false);
    setSeen(NO_HOLD);
    setChecking(null);
    replaced.current = null;
    touched.current = false;
    gaveBack.current = false;
    const reads = !claimsOnOpen();
    readerRef.current = reads;
    setReader(reads);
    if (!reads) run(key, instance, () => claimHold(key, instance), { claim: true });
    // A hidden tab keeps its hold; others see the holder away and may take
    // over from the notice. The mark follows this tab's visibility on every
    // change to either, so a hold this tab gets while hidden is marked, and
    // a mark that lands after the tab is shown again is cleared.
    let latest = null;
    const matchVisibility = () => {
      if (!isMine(latest, instance)) return;
      const hidden = document.visibilityState === 'hidden';
      if (hidden && latest.away !== true) sendHoldExit(key, instance, 'away');
      else if (!hidden && latest.away === true) sendHoldExit(key, instance, 'back');
    };
    // Whether a check is on the hold: its going is the holder's answer.
    let checked = false;
    let answering = false;
    // The hold this editor already asked to have back.
    const unsubscribe = subscribeHold(key, (hold) => {
      const lost = isMine(latest, instance) && hold && !isMine(hold, instance);
      latest = hold;
      if (checked && !hold?.check) setChecking(null);
      checked = Boolean(hold?.check);
      if (isMine(hold, instance)) {
        gaveBack.current = false;
        if (hold.check && !answering) {
          answering = true;
          answerCheck(key).catch(() => {}).then(() => { answering = false; });
        }
        if (hold.ask && !hold.answer && hold.ask.instance === replaced.current) {
          replaced.current = null;
          gaveBack.current = true;
          run(key, instance, () => giveHold(key, instance, hold.ask));
        }
      } else if (lost && hold.unanswered === true) {
        run(key, instance, () => askHold(key, instance));
      }
      // A hold given to this editor after its ask counts as Edit.
      if (isMine(hold, instance)) { readerRef.current = false; setReader(false); }
      matchVisibility();
      // A delivery that still shows a hold from before this claim does not end
      // the wait for it. Reopening a record used to read as "You are editing
      // this in another tab", with its fields locked, until the next delivery
      // (#1996, #2534).
      if (hold && !predatesClaim(hold)) setConfirmedClaim((confirmed) => (confirmed === instance ? null : confirmed));
      const returned = gaveBack.current;
      setSeen((previous) => ({
        key, instance, hold, hadIt: !(returned && !isMine(hold, instance)) && ((previous.instance === instance && previous.hadIt) || isMine(hold, instance)),
      }));
    }, () => setFailed(true));
    // Reads the hold itself, so a hold or ask that landed after the last
    // snapshot is taken back too.
    const leave = () => leaveHold(key, instance);
    const unregister = registerEditHold(leave);
    // A page that is going cannot wait for a transaction; the keepalive
    // request lands after it (#1949). The server ends only this editor's
    // hold or ask, so one that never had either changes nothing.
    const onHide = () => sendHoldExit(key, instance, 'release');
    // A page restored from the back-forward cache opens the editor again.
    const onShow = (event) => { if (event.persisted && !readerRef.current) run(key, instance, () => claimHold(key, instance), { claim: true }); };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', matchVisibility);
    return () => {
      closeInstance();
      opened.current = null;
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', matchVisibility);
      unregister();
      unsubscribe();
      leave().catch(() => {});
    };
  }, [key, run]);

  // No answer: that hold is over. The claim finds the check still there, or
  // writes nothing.
  const silent = checking && seen.instance === checking ? seen.hold?.instance : null;
  useEffect(() => {
    if (!checking || !silent) return undefined;
    const timer = setTimeout(() => {
      if (opened.current?.instance !== checking) return;
      if (!touched.current) replaced.current = silent;
      const over = () => {
        // Nothing was replaced, so a later ask from that person is an ordinary one.
        if (replaced.current === silent) replaced.current = null;
        setChecking((current) => (current === checking ? null : current));
      };
      // After a claim that landed, the listener ends the check together with
      // the bar. Ending it here would show the full bar again for a moment.
      run(key, checking, () => claimHold(key, checking, { unanswered: silent }).then(
        (wrote) => { if (wrote !== true) over(); return wrote; },
        (error) => { over(); throw error; },
      ));
    }, CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [checking, silent, key, run]);

  const current = seen.key === key ? seen : NO_HOLD;
  const { hold, hadIt, instance } = current;
  const uid = holdOwner()?.uid;

  // Someone else stored without a name: look up what the admin already
  // shows for their account.
  const unnamed = [hold, hold?.ask]
    .filter((entry) => entry?.uid && entry.uid !== uid && !entry.name && !(entry.uid in names))
    .map((entry) => entry.uid);
  const unnamedKey = [...new Set(unnamed)].join(' ');
  useEffect(() => {
    if (!unnamedKey) return undefined;
    let live = true;
    for (const who of unnamedKey.split(' ')) {
      accountName(who).then(
        (name) => { if (live) setNames((known) => ({ ...known, [who]: name })); },
        () => {},
      );
    }
    return () => { live = false; };
  }, [unnamedKey]);

  // Edit or take over: this editor holds from now on, also after a restore.
  const edits = () => { readerRef.current = false; setReader(false); };
  // A button acts for the editor open when it is pressed.
  const act = (write, options) => {
    const open = opened.current;
    if (open) run(open.key, open.instance, () => write(open.key, open.instance), options);
  };
  // The claim can commit before its listener update. Keep the editor enabled
  // while the listener still shows the record from before the claim: empty,
  // or this person's own earlier hold, which the claim writes over.
  const claimReplaces = !hold || (!hadIt && claimAdopts(hold));
  const awaitingClaim = claimReplaces && (pending || (!hadIt && confirmedClaim === instance));
  let state;
  if (!key) state = 'off';
  else if (failed) state = 'failed';
  else if (current.key === null || awaitingClaim) state = 'checking';
  else if (isMine(hold, instance)) state = 'mine';
  else if (hold) state = hadIt ? 'taken' : 'held';
  else state = 'free';

  const nameOf = (entry) => (entry?.uid === uid ? 'You' : entry?.name || names[entry?.uid] || NO_NAME);
  const asker = state === 'mine' && hold.ask && !hold.answer ? { name: nameOf(hold.ask) } : null;
  // Only the holder saves. Neither the first moment's check nor a failed
  // one locks anyone out, so a click while the page opens is not lost:
  // the outdated-save refusal still stands behind every save.
  // A reader that has not pressed Edit stays locked while the first check
  // is out, so it cannot save without a hold. A failed check unlocks it as
  // it does anyone; the outdated-save refusal still guards the save.
  const reading = reader && state === 'checking';
  const canSave = !reading && (state === 'off' || state === 'checking' || state === 'mine' || state === 'failed');
  const locked = reading || ((state === 'held' || (state === 'free' && !hadIt)) && !typedEarly);
  return {
    state,
    lineId,
    busy: pending,
    holder: hold ? {
      name: nameOf(hold), since: timeOf(hold.since), you: hold.uid === uid, given: hold.handedOver === true, away: hold.away === true,
    } : null,
    // An ask the holder has not answered, shown to the holder.
    asker,
    // This tab's own ask: 'waiting' for an answer, or 'kept' when the holder kept editing.
    asked: hold && !isMine(hold, instance) && isMine(hold.ask, instance) ? (hold.answer === 'keep' ? 'kept' : 'waiting') : null,
    canSave,
    // Whether the hold bar shows: this tab cannot save, or the holder is asked.
    barred: !canSave || Boolean(asker),
    // A reader's form is disabled. The person who lost the hold keeps
    // theirs enabled so the text can be selected and copied.
    locked,
    // The holder's tab is being asked whether it is still there.
    checking: state === 'held' && Boolean(checking),
    noteTyping: () => { if (state === 'checking') setTypedEarly(true); },
    // Anything done among the fields that may have changed the record.
    noteChange: () => {
      if (locked) return;
      touched.current = true;
      replaced.current = null;
      gaveBack.current = false;
    },
    nudges,
    nudge: () => setNudges((count) => count + 1),
    claim: () => { edits(); act(claimHold, { claim: true }); },
    takeOver: () => { edits(); act((at, id) => claimHold(at, id, { takeOver: true })); },
    ask: () => act(askHold),
    give: () => act((at, id) => giveHold(at, id, hold?.ask)),
    keep: () => act(keepHold),
  };
}

function timeOf(value) {
  const at = typeof value?.toDate === 'function' ? value.toDate() : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

function shownTime(at) {
  if (!at) return '';
  const today = new Date().toDateString() === at.toDateString();
  return at.toLocaleString('en-US', today
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// The hold line: one short sentence that fits its fixed height.
function lineFor(hold) {
  const { holder } = hold;
  switch (hold.state) {
    case 'checking': return 'Checking whether anyone else is editing this…';
    case 'mine': return hold.asker
      ? 'You are editing this.'
      : 'You are editing this. Anyone else who opens it can only read it.';
    case 'held': return holder.you
      ? 'Read only. You are editing this in another tab.'
      : `Read only. ${holder.name} is ${holder.away ? 'away' : 'editing this'}.`;
    case 'taken': return 'Read only. Your changes here are not saved.';
    case 'free': return 'Read only. No one is editing this now.';
    case 'failed': return 'Could not check who else is editing this.';
    default: return '';
  }
}

/**
 * What the hold bar says: a first sentence naming who has the record, a
 * second saying what this person can do, and its actions.
 */
function barFor(hold, confirming) {
  const { holder, asker } = hold;
  const since = shownTime(holder?.since);
  const them = holder?.you ? 'your other tab' : holder?.name;
  const Them = holder?.you ? 'Your other tab' : holder?.name;
  if (asker) {
    const who = asker.name === 'You' ? 'your other tab' : asker.name;
    return {
      title: `${asker.name === 'You' ? 'Your other tab' : asker.name} wants to edit this.`,
      detail: 'Give it to them, or keep editing and they will be told.',
      actions: [
        { label: `Give it to ${who}`, run: 'give', primary: true },
        { label: 'Keep editing', run: 'keep' },
      ],
    };
  }
  if (confirming) {
    return {
      title: `Take over from ${them}?`,
      detail: holder.you
        ? 'That tab stops saving at once. Anything typed there and not saved stays on that screen.'
        : `${holder.name}’s editor stops saving at once. Anything they typed and did not save stays on their screen for them to copy.`,
      actions: [
        { label: 'Take over', run: 'confirmTakeOver', primary: true },
        { label: 'Keep reading', run: 'cancel' },
      ],
    };
  }
  switch (hold.state) {
    case 'held': {
      let detail;
      // As long as the words it gives way to, so the bar keeps its height.
      if (hold.checking) detail = 'You can read it but not change it. Checking if they are still here…';
      else if (hold.asked === 'waiting') detail = `You asked to edit. Waiting for ${them} to answer.`;
      else if (hold.asked === 'kept') detail = `${Them} is still editing.`;
      else if (holder.away) detail = `${Them} is not on this page now. Take over to edit it; they will be told.`;
      else if (holder.you) detail = `This tab can only read it.${since ? ` That tab has had it open since ${since}.` : ''}`;
      else detail = `You can read it but not change it.${since ? ` They have had it open since ${since}.` : ''}`;
      return {
        title: holder.you ? 'You are editing this in another tab.' : `${holder.name} is ${holder.away ? 'away' : 'editing this'}.`,
        detail,
        actions: [
          ...(hold.asked ? [] : [{ label: 'Ask to edit', run: 'ask' }]),
          { label: 'Take over', run: 'startTakeOver', ...(holder.away ? { primary: true } : {}) },
        ],
      };
    }
    case 'taken':
      return {
        title: holder.given
          ? `You gave this to ${them}.`
          : `${Them} took over editing${since ? ` at ${since}` : ''}.`,
        detail: hold.asked === 'waiting'
          ? `You asked to edit. Waiting for ${them} to answer.`
          : 'Your changes here are not saved. Copy anything you need.',
        actions: [
          ...(hold.asked ? [] : [{ label: 'Ask to edit', run: 'ask' }]),
          { label: 'Take over', run: 'startTakeOver' },
        ],
      };
    case 'free':
      return { title: 'No one is editing this now.', detail: 'You can edit it.', actions: [{ label: 'Edit', run: 'claim', primary: true }] };
    default:
      return null;
  }
}

/**
 * The one line above the fields. It keeps one height in every state, from
 * the first render, so nothing under it moves.
 */
export function EditHoldStatus({ hold, notice }) {
  if (hold.state === 'off' && !notice) return null;
  const reading = hold.state === 'held' || hold.state === 'taken' || hold.state === 'free';
  return (
    <div
      className="admin-edit-hold flex h-10 items-center gap-xs text-admin-sm text-admin-ink-secondary"
      data-hold={hold.state}
    >
      {reading && !notice ? <AdminIcon name="lock" className="admin-edit-hold__lock shrink-0" /> : null}
      <p
        id={hold.lineId}
        tabIndex={-1}
        role={notice ? 'alert' : hold.state === 'failed' ? 'status' : undefined}
        className="line-clamp-2 min-w-0 flex-1 outline-none"
      >
        {notice ?? lineFor(hold)}
      </p>
    </div>
  );
}

/**
 * Who has the record and what to do, while this tab cannot save or the
 * holder is asked for it. `placement` 'float' lays it over the page where
 * the save bar would be; 'panel' fills a side panel's footer.
 */
export function EditHoldBar({ hold, onLeave, label, placement = 'float' }) {
  const [confirming, setConfirming] = useState(false);
  const barRef = useRef(null);
  const messageRef = useRef(null);
  const titleId = useId();
  const shown = hold.barred;
  useFloatingBar(barRef, shown && placement === 'float', '--admin-hold-bar-height', { stack: true });

  // A confirmation belongs to the state it was opened in.
  const reading = hold.state === 'held' || hold.state === 'taken';
  if (confirming && !reading) setConfirming(false);

  // A press on a locked control brings focus to the reason, so the screen
  // reader says it once; later presses only move the bar (editHold.css).
  const nudges = hold.nudges;
  const said = useRef(null);
  const words = shown ? barFor(hold, confirming) : null;
  const reason = words ? `${words.title} ${words.detail}` : null;
  useEffect(() => {
    if (nudges === 0 || said.current === reason) return;
    said.current = reason;
    messageRef.current?.focus();
  }, [nudges, reason]);
  // Opening or leaving the confirmation replaces the pressed button, so
  // focus goes to the words that changed.
  const toggled = useRef(false);
  useEffect(() => {
    if (toggled.current) messageRef.current?.focus();
    toggled.current = true;
  }, [confirming]);

  // When the bar goes, because this tab took the record or was given it,
  // focus moves to the hold line rather than dropping to the page.
  // The cleanup runs while the bar is still in the page when its panel
  // footer goes with it, and after it left when only the bar goes; so focus
  // counts as the bar's when it is in the bar or fell from it.
  const focusInside = useRef(false);
  const lineId = hold.lineId;
  useLayoutEffect(() => {
    if (!shown) return undefined;
    const bar = barRef.current;
    return () => {
      const active = document.activeElement;
      const dropped = !active || active === document.body || active.tagName === 'DIALOG';
      if (bar?.contains(active) || (focusInside.current && dropped)) document.getElementById(lineId)?.focus();
      focusInside.current = false;
    };
  }, [shown, lineId]);

  // A section kept mounted while another shows hides the bar with it. An
  // ask to the holder then shows in the admin shell (editHoldAsks.jsx), so
  // the holder sees it wherever they are on the page (#1910).
  const [hidden, setHidden] = useState(false);
  const element = useMountedElement(barRef);
  useLayoutEffect(() => {
    if (!shown || !element) return undefined;
    const measure = () => setHidden(element.getClientRects().length === 0);
    measure();
    const observer = observeSize(element, measure);
    return () => observer.disconnect();
  }, [shown, element]);
  const latest = useRef(hold);
  latest.current = hold;
  const asker = hold.asker?.name;
  const askedHidden = shown && hidden && Boolean(asker);
  const busy = Boolean(hold.busy);
  useEffect(() => {
    if (!askedHidden) return undefined;
    // `busy` disables both answers while one is being written.
    return showHiddenAsk({
      who: asker,
      label,
      busy,
      give: () => latest.current.give(),
      keep: () => latest.current.keep(),
    });
  }, [askedHidden, asker, label, busy]);

  const text = words;
  if (!text) return null;
  const runs = {
    give: hold.give,
    keep: hold.keep,
    ask: hold.ask,
    claim: hold.claim,
    startTakeOver: () => setConfirming(true),
    confirmTakeOver: () => { setConfirming(false); hold.takeOver(); },
    cancel: () => setConfirming(false),
  };
  // Losing the record, or being asked for it, is an alert; a confirmation this
  // person opened is not.
  const urgent = hold.asker || (hold.state === 'taken' && !hold.asked && !confirming);
  const bar = (
    <div
      ref={barRef}
      role="region"
      aria-labelledby={titleId}
      className={`admin-hold-bar admin-hold-bar--${placement} font-admin-ui${placement === 'float' ? ' admin-save-bar' : ''}`}
      data-hold={hold.state}
      data-nudge={nudges > 0 ? nudges % 2 : undefined}
      onFocus={() => { focusInside.current = true; }}
      // A focused button removed with the bar blurs with no target; only a
      // move to another control counts as leaving.
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focusInside.current = false; }}
    >
      <div className="admin-hold-bar__message" ref={messageRef} tabIndex={-1} role={urgent ? 'alert' : 'status'}>
        <AdminIcon name="lock" className="admin-hold-bar__icon" />
        <p className="admin-hold-bar__text">
          <b id={titleId}>{text.title}</b> <span>{text.detail}</span>
        </p>
      </div>
      <div className="admin-hold-bar__actions">
        {text.actions.map((action) => (
          <button
            key={action.run}
            type="button"
            className={`admin-save-bar__button${action.primary ? ' admin-save-bar__button--save' : ''}`}
            onClick={runs[action.run]}
            disabled={hold.busy}
          >
            {action.label}
          </button>
        ))}
        {/* A reader's fields, Cancel among them, are disabled; this leaves. */}
        {!hold.asker && !confirming && onLeave ? (
          <button type="button" className="admin-save-bar__button" onClick={onLeave}>Close</button>
        ) : null}
      </div>
    </div>
  );
  // In place, not in a portal: a fixed bar still floats, and it stays in the
  // modal dialog or the hidden tab panel that holds its editor.
  return bar;
}

// What a press on a locked form reaches: a control or its label.
const CONTROL = 'input, textarea, select, button, label, summary, a[href], [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="radio"], [role="combobox"], [contenteditable]';
// A control that only shows or hides part of the form stays usable.
const passes = (control) => control.closest('[data-hold-exit]') || control.hasAttribute('aria-expanded');

/**
 * The fields of a held record. A reader's fields are disabled; while this
 * tab cannot save, no submit or button among the fields reaches the form's
 * handlers, so a typed Enter or a Delete press does nothing. Each such press,
 * and any press on a disabled control, brings focus to the hold bar. A dialog
 * the fields open in a portal (leave without saving), a button marked
 * data-hold-exit (Cancel) and a disclosure (aria-expanded) still work.
 */
export function EditHoldFields({ hold, children }) {
  // A hold inside another (the home hero inside a page) adds to the outer
  // one: what the outer hold locks or keeps from saving stays so.
  const outerLocked = useContext(EditHoldContext);
  const outerCanSave = useContext(EditHoldSaveContext);
  const blocked = !hold.canSave;
  const stop = (event) => {
    const button = event.target.closest?.('button, [role="button"]');
    if (!blocked && button && !passes(button)) hold.noteChange();
    if (!blocked || !event.currentTarget.contains(event.target)) return;
    if (event.type === 'submit' || (button && !passes(button))) {
      event.preventDefault();
      event.stopPropagation();
      hold.nudge();
    }
  };
  // A disabled control gets no click, but the press reaches the form. On
  // its release, after the browser has settled focus for the press.
  const pressed = (event) => {
    if (!hold.locked || !event.currentTarget.contains(event.target)) return;
    const control = event.target.closest?.(CONTROL);
    if (control && !passes(control)) hold.nudge();
  };
  // A key that would change a locked control that can still take focus,
  // such as the rich text editor.
  const keyed = (event) => {
    // The rich text editor handles keys and pastes itself, with no input event.
    // Tab writes there, and moves on everywhere else.
    if (keyName(event) !== 'Tab' || event.target.closest?.('[contenteditable]')) hold.noteChange();
    if (!hold.locked || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = keyName(event);
    const editing = key.length === 1 || key === 'Enter' || key === 'Backspace' || key === 'Delete';
    if (editing && event.target.closest?.(CONTROL) && !passes(event.target)) hold.nudge();
  };
  return (
    <EditHoldContext.Provider value={outerLocked || hold.locked}>
      <EditHoldSaveContext.Provider value={outerCanSave && hold.canSave}>
        <fieldset
          disabled={hold.locked}
          data-hold-locked={hold.locked || undefined}
          data-hold-blocked={blocked || undefined}
          className="admin-hold-fields m-0 contents min-w-0 border-0 p-0"
          onSubmitCapture={stop}
          onClickCapture={stop}
          onPointerUpCapture={pressed}
          onKeyDownCapture={keyed}
          onInputCapture={() => { hold.noteChange(); hold.noteTyping(); }}
          onCutCapture={hold.noteChange}
          onPasteCapture={hold.noteChange}
          onDropCapture={hold.noteChange}
        >
          {children}
        </fieldset>
      </EditHoldSaveContext.Provider>
    </EditHoldContext.Provider>
  );
}

/**
 * The hold line, the held fields and the floating hold bar together, for an
 * editor without a side panel (a settings page, the page editor). A save bar
 * rendered inside reads the hold through context. `label` names the record
 * ("the home page image") where the editor may be out of sight.
 */
export function EditHold({ holdKey, onLeave, notice, label, children }) {
  const hold = useEditHold(holdKey);
  // One shape in every state, so opening a hold does not remount the fields.
  return (
    <>
      <EditHoldStatus hold={hold} notice={notice} />
      <EditHoldFields hold={hold}>{children}</EditHoldFields>
      <EditHoldBar hold={hold} onLeave={onLeave} label={label} />
    </>
  );
}
