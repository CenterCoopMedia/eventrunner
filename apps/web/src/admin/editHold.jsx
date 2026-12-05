import { useCallback, useEffect, useRef, useState } from 'react';
import { registerEditHold } from '../lib/editHoldRegistry.js';
import { EditHoldContext } from './editHoldContext.js';
import { linkButtonClass } from './components/formControls.jsx';
import {
  askHold, claimHold, giveHold, holdOwner, isMine, keepHold, releaseHold, subscribeHold, withdrawAsk,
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
  const [failed, setFailed] = useState(false);
  // What this tab holds or asked for, read by the cleanup.
  const mine = useRef({ hold: false, ask: false });

  // Only a failed claim lets the person edit unchecked; a failed ask,
  // answer or give leaves the line as it was.
  const run = useCallback((write, { claim = false } = {}) => {
    setPending(true);
    Promise.resolve().then(write).then(
      () => setPending(false),
      () => { setPending(false); if (claim) setFailed(true); },
    );
  }, []);

  useEffect(() => {
    if (!key) return undefined;
    mine.current = { hold: false, ask: false };
    setFailed(false);
    setSeen(NO_HOLD);
    run(() => claimHold(key), { claim: true });
    const unsubscribe = subscribeHold(key, (hold) => {
      mine.current = { hold: isMine(hold), ask: isMine(hold?.ask) };
      setSeen((previous) => ({ key, hold, hadIt: (previous.key === key && previous.hadIt) || mine.current.hold }));
    }, () => setFailed(true));
    const leave = () => {
      if (mine.current.hold) return releaseHold(key);
      if (mine.current.ask) return withdrawAsk(key);
      return Promise.resolve();
    };
    const unregister = registerEditHold(leave);
    const onHide = () => { leave().catch(() => {}); };
    // A page restored from the back-forward cache opens the editor again.
    const onShow = (event) => { if (event.persisted) run(() => claimHold(key), { claim: true }); };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      unregister();
      unsubscribe();
      leave().catch(() => {});
    };
  }, [key, run]);

  const current = seen.key === key ? seen : NO_HOLD;
  const { hold, hadIt } = current;
  let state;
  if (!key) state = 'off';
  else if (failed) state = 'failed';
  else if (current.key === null || (pending && !hold)) state = 'checking';
  else if (isMine(hold)) state = 'mine';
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
    asked: hold && !isMine(hold) && isMine(hold.ask) ? (hold.answer === 'keep' ? 'kept' : 'waiting') : null,
    // Only the holder saves. A failed check does not lock anyone out: the
    // outdated-save refusal still stands behind every save.
    canSave: state === 'off' || state === 'mine' || state === 'failed',
    // A reader's form is disabled. The person who lost the hold keeps
    // theirs enabled so the text can be selected and copied.
    locked: state === 'held' || (state === 'free' && !hadIt),
    claim: () => run(() => claimHold(key), { claim: true }),
    takeOver: () => run(() => claimHold(key, { takeOver: true })),
    ask: () => run(() => askHold(key)),
    give: () => run(() => giveHold(key)),
    keep: () => run(() => keepHold(key)),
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
      ? `${hold.asker.name} wants to edit this.`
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
export function EditHoldStatus({ hold }) {
  if (hold.state === 'off') return null;
  const reading = hold.state === 'held' || hold.state === 'taken';
  return (
    <div
      className="admin-edit-hold flex h-10 items-center gap-xs overflow-hidden text-admin-sm text-admin-ink-secondary"
      data-hold={hold.state}
    >
      <p role={roleFor(hold)} className="line-clamp-2 min-w-0 flex-1">{lineFor(hold)}</p>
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
    </div>
  );
}

/**
 * The fields of a held record. A reader's fields are disabled; while this
 * tab cannot save, no submit or button inside reaches the form's handlers,
 * so a typed Enter or a Delete press does nothing.
 */
export function EditHoldFields({ hold, children }) {
  const blocked = !hold.canSave;
  const stop = (event) => {
    if (!blocked) return;
    if (event.type === 'submit' || event.target.closest?.('button, [role="button"]')) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  return (
    <EditHoldContext.Provider value={{ locked: hold.locked, canSave: hold.canSave }}>
      <fieldset disabled={hold.locked} className="m-0 contents min-w-0 border-0 p-0" onSubmitCapture={stop} onClickCapture={stop}>
        {children}
      </fieldset>
    </EditHoldContext.Provider>
  );
}

/**
 * The hold line and the held fields together, for an editor without a side
 * panel (a settings page, the page editor). A save bar rendered inside reads
 * the hold through context.
 */
export function EditHold({ holdKey, children }) {
  const hold = useEditHold(holdKey);
  // One shape in every state, so opening a hold does not remount the fields.
  return (
    <>
      <EditHoldStatus hold={hold} />
      <EditHoldFields hold={hold}>{children}</EditHoldFields>
    </>
  );
}
