// The speaker words both admin speaker pages use: the record state and the
// self-service edits waiting for review. One copy, so the list and the editor
// cannot drift (state machine map, 02 finding 6).
import { canMoveSpeaker } from 'shared/speaker';
import { deadMatter, state } from './recordState.js';

/**
 * Field names queued in `speaker.pendingEdits` (ADR 0001, decision 8): an approved
 * speaker's self-service edit that onSpeakerWritten did not publish, waiting
 * for staff to apply or discard it (functions/src/speakers/profile.cjs).
 */
export function pendingFieldsOf(speaker) {
  const pending = speaker?.pendingEdits;
  return pending && typeof pending === 'object' ? Object.keys(pending) : [];
}

/** A profile field as text, '' when it is empty. Links read one per line. */
export function speakerFieldText(value) {
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([label, handle]) => `${label}: ${handle}`).sort().join('\n');
  }
  return typeof value === 'string' ? value : '';
}

/**
 * The queued fields that differ from the profile. A step of the speaker's
 * form queues all of its fields, so one new job title queues the name too.
 */
export function changedFieldsOf(speaker) {
  return pendingFieldsOf(speaker)
    .filter((field) => speakerFieldText(speaker.pendingEdits[field]) !== speakerFieldText(speaker[field]));
}

/**
 * The speaker's record state in the admin's three words (brief §5.2). A
 * speaker is public only once approved; an approved speaker with edits
 * waiting is the third state. A removed speaker is dead matter.
 */
export function speakerRecordState(speaker) {
  if (!speaker) return null;
  if (speaker.status === 'removed') return deadMatter('Removed');
  if (speaker.status !== 'approved') return state('draft');
  return pendingFieldsOf(speaker).length > 0 ? state('dirty') : state('live');
}

/**
 * Why a speaker who should reach their dashboard has no account yet, and what
 * staff can do, or null. A draft or invited speaker is not expected to have
 * one. The server links by email (functions/src/speakers/accountLink.cjs) and
 * leaves an address on two current records to staff.
 */
export function speakerAccountNote(speaker, speakers = []) {
  if (speaker?.uid || !['accepted', 'approved'].includes(speaker?.status)) return null;
  const email = String(speaker.email ?? '').trim().toLowerCase();
  if (!email) return 'No account yet. Add their email address.';
  const shared = speakers.some((other) => other.id !== speaker.id && other.status !== 'removed'
    && String(other.email ?? '').trim().toLowerCase() === email);
  if (shared) return 'No account yet. Another speaker has the same email address, so change or remove one.';
  return 'No account yet. Select Remind to email the sign-in step.';
}

/** The status choices staff may pick for a stored speaker, by the shared table. */
export function speakerStatusOptions(options, storedStatus) {
  if (storedStatus === undefined) return options;
  const from = typeof storedStatus === 'string' ? storedStatus : 'draft';
  // A staff "Draft" on a linked speaker is stored as `accepted`
  // (applyUpdateSpeaker), so for that speaker Draft means "stay accepted".
  const target = (value) => (from === 'accepted' && value === 'draft' ? 'accepted' : value);
  return options.filter((option) => canMoveSpeaker(from, target(option.value)));
}

/**
 * One status vocabulary for a speaker (walkthrough row 17), shown only for
 * the exception: a live speaker with nothing to review shows no word at all.
 * It joins the two axes the list used to show side by side, the invitation
 * pipeline and the public record, into the one fact an organizer acts on.
 */
export function speakerStatusWord(speaker) {
  switch (speaker.status) {
    case 'draft': return { tone: 'neutral', word: 'Draft, not invited' };
    case 'invited': return { tone: 'draft', word: 'Invited, no reply' };
    case 'accepted': return { tone: 'caution', word: 'Accepted, needs approval' };
    case 'removed': return { tone: 'dead', word: 'Removed' };
    case 'approved': return pendingFieldsOf(speaker).length > 0 ? { tone: 'caution', word: 'Live, changes to review' } : null;
    default: return { tone: 'neutral', word: 'Unknown' };
  }
}
