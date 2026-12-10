import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { registerEditHold } from '../lib/editHoldRegistry.js';
import { EditHoldContext, EditHoldSaveContext } from './editHoldContext.js';
import { linkButtonClass } from './components/formControls.jsx';
import {
  askHold, claimHold, giveHold, holdOwner, isMine, keepHold, leaveHold, newInstance, openInstance, subscribeHold,
} from './editHoldSource.js';

// One editor at a time (#1708). The first staff member to open a record
// holds it. Anyone else reads it and may ask to edit; the holder gives it
// to them or keeps editing. Once they have asked, they may also take it
// over now, for a tab the holder left open. Whoever loses the record is
// told on their hold line, and what they typed stays in the form so it can
// be copied, but nothing in the form saves until they hold it again.
// The hold ends when its editor closes, the page is left or the person
// signs out. A dropped connection leaves the hold until someone takes it
// over; no timer decides anything. The outdated-save refusal
// (editConflict.jsx) still guards every save.
//
// Cost: one write on open, one on close and one listener on the open
// record's hold. Nothing runs while one person edits.

const NO_HOLD = { key: null, hold: null, hadIt: false };
const NO_NAME = 'Another organizer';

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
  // The open editor: its record and its id in the hold. A write that lands
  // after that editor closed is taken back.
  const opened = useRef(null);

  // Only a failed claim lets the person edit unchecked; a failed ask,
  // answer or give leaves the line as it was.
  const run = useCallback((key, instance, write, { claim = false } = {}) => {
    setPending(true);
    Promise.resolve().then(write).then(
      (wrote) => {
        if (opened.current?.instance !== instance) {
          if (wrote === true) leaveHold(key, instance).catch(() => {});
          return;
        }
        if (claim && wrote === true) setConfirmedClaim(instance);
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
    run(key, instance, () => claimHold(key, instance), { claim: true });
    const unsubscribe = subscribeHold(key, (hold) => {
      if (hold) setConfirmedClaim((confirmed) => (confirmed === instance ? null : confirmed));
      setSeen((previous) => ({
        key, instance, hold, hadIt: (previous.instance === instance && previous.hadIt) || isMine(hold, instance),
      }));
    }, () => setFailed(true));
    // Reads the hold itself, so a hold or ask that landed after the last
    // snapshot is taken back too.
    const leave = () => leaveHold(key, instance);
    const unregister = registerEditHold(leave);
    const onHide = () => { leave().catch(() => {}); };
    // A page restored from the back-forward cache opens the editor again.
    const onShow = (event) => { if (event.persisted) run(key, instance, () => claimHold(key, instance), { claim: true }); };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      closeInstance();
      opened.current = null;
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      unregister();
      unsubscribe();
      leave().catch(() => {});
    };
  }, [key, run]);

  const current = seen.key === key ? seen : NO_HOLD;
  const { hold, hadIt, instance } = current;
  // A button acts for the editor open when it is pressed.
  const act = (write, options) => {
    const open = opened.current;
    if (open) run(open.key, open.instance, () => write(open.key, open.instance), options);
  };
  // The claim can commit before its listener update. Keep the editor enabled
  // while the listener still shows the empty record from before the claim.
  const awaitingClaim = !hold && (pending || (!hadIt && confirmedClaim === instance));
  let state;
  if (!key) state = 'off';
  else if (failed) state = 'failed';
  else if (current.key === null || awaitingClaim) state = 'checking';
  else if (isMine(hold, instance)) state = 'mine';
  else if (hold) state = hadIt ? 'taken' : 'held';
  else state = 'free';

  const uid = holdOwner()?.uid;
  const nameOf = (entry) => (entry?.uid === uid ? 'You' : entry?.name || NO_NAME);
  return {
    state,
    busy: pending,
    holder: hold ? { name: nameOf(hold), since: timeOf(hold.since), you: hold.uid === uid, given: hold.handedOver === true } : null,
    // An ask the holder has not answered, shown to the holder.
    asker: state === 'mine' && hold.ask && !hold.answer ? { name: nameOf(hold.ask) } : null,
    // This tab's own ask: 'waiting' for an answer, or 'kept' when the holder kept editing.
    asked: hold && !isMine(hold, instance) && isMine(hold.ask, instance) ? (hold.answer === 'keep' ? 'kept' : 'waiting') : null,
    // Only the holder saves. Neither the first moment's check nor a failed
    // one locks anyone out, so a click while the page opens is not lost:
    // the outdated-save refusal still stands behind every save.
    canSave: state === 'off' || state === 'checking' || state === 'mine' || state === 'failed',
    // A reader's form is disabled. The person who lost the hold keeps
    // theirs enabled so the text can be selected and copied.
    locked: (state === 'held' || (state === 'free' && !hadIt)) && !typedEarly,
    noteTyping: () => { if (state === 'checking') setTypedEarly(true); },
    claim: () => act(claimHold, { claim: true }),
    takeOver: () => act((at, id) => claimHold(at, id, { takeOver: true })),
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

function lineFor(hold) {
  const { holder } = hold;
  const since = shownTime(holder?.since);
  switch (hold.state) {
    case 'checking': return 'Checking whether anyone else is editing this…';
    case 'mine': return hold.asker
      ? `${hold.asker.name === 'You' ? 'Your other tab' : hold.asker.name} wants to edit this.`
      : 'You are editing this. Anyone else who opens it can only read it.';
    case 'held':
    case 'taken': {
      if (hold.asked === 'waiting') return `Waiting for ${holder.you ? 'your other tab' : holder.name} to answer.`;
      if (hold.asked === 'kept') return `${holder.you ? 'Your other tab' : holder.name} is still editing this.`;
      if (hold.state === 'taken') {
        const lost = holder.given
          ? `You gave this to ${holder.you ? 'your other tab' : holder.name}.`
          : `${holder.you ? 'Your other tab' : holder.name} took over editing${since ? ` at ${since}` : ''}.`;
        return `${lost} Your changes are not saved; copy any you need.`;
      }
      return holder.you
        ? `You are editing this in another tab${since ? ` since ${since}` : ''}.`
        : `${holder.name} has been editing this${since ? ` since ${since}` : ''}. You can read it.`;
    }
    case 'free': return 'No one is editing this now.';
    case 'failed': return 'Could not check who else is editing this.';
    default: return '';
  }
}

// Read out only what involves someone else; losing the record is an alert.
function roleFor(hold) {
  if (hold.state === 'taken' && !hold.asked) return 'alert';
  if (hold.asker) return 'alert';
  return ['held', 'taken', 'free', 'failed'].includes(hold.state) ? 'status' : undefined;
}

function Action({ onClick, disabled, children }) {
  return <button type="button" className={linkButtonClass} onClick={onClick} disabled={disabled}>{children}</button>;
}

/**
 * The one line that says who holds the record. It keeps one height in every
 * state, from the first render, so nothing under it moves.
 */
export function EditHoldStatus({ hold, onLeave, notice }) {
  if (hold.state === 'off' && !notice) return null;
  const reading = hold.state === 'held' || hold.state === 'taken';
  return (
    <div
      className="admin-edit-hold flex h-10 items-center gap-xs overflow-hidden text-admin-sm text-admin-ink-secondary"
      data-hold={hold.state}
    >
      <p role={notice ? 'alert' : roleFor(hold)} className="line-clamp-2 min-w-0 flex-1">{notice ?? lineFor(hold)}</p>
      {hold.asker ? (
        <>
          <Action onClick={hold.give} disabled={hold.busy}>Give it to {hold.asker.name === 'You' ? 'your other tab' : hold.asker.name}</Action>
          <Action onClick={hold.keep} disabled={hold.busy}>Keep editing</Action>
        </>
      ) : null}
      {reading && !hold.asked ? <Action onClick={hold.ask} disabled={hold.busy}>Ask to edit</Action> : null}
      {reading && hold.asked ? (
        <button type="button" className={`${linkButtonClass} text-admin-xs`} onClick={hold.takeOver} disabled={hold.busy}>
          Take over now
        </button>
      ) : null}
      {hold.state === 'free' ? <Action onClick={hold.claim} disabled={hold.busy}>Edit</Action> : null}
      {/* A reader's fields, Cancel among them, are disabled; this leaves. */}
      {hold.locked && onLeave ? <Action onClick={onLeave}>Close</Action> : null}
    </div>
  );
}

/**
 * The fields of a held record. A reader's fields are disabled; while this
 * tab cannot save, no submit or button among the fields reaches the form's
 * handlers, so a typed Enter or a Delete press does nothing. A dialog the
 * fields open in a portal (leave without saving), a button marked
 * data-hold-exit (Cancel) and a disclosure (aria-expanded) still work.
 */
export function EditHoldFields({ hold, children }) {
  // A hold inside another (the home hero inside a page) adds to the outer
  // one: what the outer hold locks or keeps from saving stays so.
  const outerLocked = useContext(EditHoldContext);
  const outerCanSave = useContext(EditHoldSaveContext);
  const blocked = !hold.canSave;
  const stop = (event) => {
    if (!blocked || !event.currentTarget.contains(event.target)) return;
    const button = event.target.closest?.('button, [role="button"]');
    // A control that only shows or hides part of the form stays usable.
    const passes = button && (button.closest('[data-hold-exit]') || button.hasAttribute('aria-expanded'));
    if (event.type === 'submit' || (button && !passes)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  return (
    <EditHoldContext.Provider value={outerLocked || hold.locked}>
      <EditHoldSaveContext.Provider value={outerCanSave && hold.canSave}>
        <fieldset
          disabled={hold.locked}
          className="m-0 contents min-w-0 border-0 p-0"
          onSubmitCapture={stop}
          onClickCapture={stop}
          onInputCapture={hold.noteTyping}
        >
          {children}
        </fieldset>
      </EditHoldSaveContext.Provider>
    </EditHoldContext.Provider>
  );
}

/**
 * The hold line and the held fields together, for an editor without a side
 * panel (a settings page, the page editor). A save bar rendered inside reads
 * the hold through context.
 */
export function EditHold({ holdKey, onLeave, notice, children }) {
  const hold = useEditHold(holdKey);
  // One shape in every state, so opening a hold does not remount the fields.
  return (
    <>
      <EditHoldStatus hold={hold} onLeave={onLeave} notice={notice} />
      <EditHoldFields hold={hold}>{children}</EditHoldFields>
    </>
  );
}
