'use strict';

/**
 * The custom badge SAVE decision and its attendee-facing messages (ADR
 * 0011). The server save (functions/src/admin/customBadges.cjs) runs it as
 * the decision; the profile form runs it as advice. Kept apart from
 * badges.cjs so pages that only display badges do not load it.
 */

const {
  checkCustomBadgeLabel,
  compileCustomBadgeBlockList,
  foldCustomBadgeLabel,
  normalizeCustomBadgeLabel,
  MAX_CUSTOM_BADGES,
  MAX_CUSTOM_BADGE_LENGTH,
} = require('./badges.cjs');

/** Reasons a label is refused, in the order a check finds them. */
const CUSTOM_BADGE_PROBLEMS = Object.freeze([
  'not-text', 'empty', 'too-long', 'characters', 'blocked', 'removed', 'duplicate', 'too-many',
]);

function removedKeys(removed) {
  if (removed instanceof Set) return removed;
  return new Set((Array.isArray(removed) ? removed : []).filter((key) => typeof key === 'string'));
}

/**
 * Decide a requested custom badge list against what the account stores
 * (ADR 0011 sections 4 and 5). Pure; the server save runs it inside its
 * transaction on the current account, policy and decisions, and the form
 * runs it as advice.
 *
 * A request that only removes or reorders stored labels is a removal: it is
 * never refused, whatever the feature state or policy. Otherwise only the
 * added or changed labels are checked against the current policy and the
 * account's removal decisions; a stored label kept as it is stays, even one
 * a later list change hides from the public profile. Duplicates and the
 * count cap apply to the whole list.
 *
 * @param {{ stored: unknown, requested: unknown, blockList?: unknown,
 *           removed?: string[]|Set<string> }} args
 * @returns {{ ok: true, removalOnly: boolean, customBadges: string[], added: string[] } |
 *           { ok: false, removalOnly: false, index: number, reason: string, label: string|null }}
 */
function reviewCustomBadgeChange({ stored, requested, blockList = [], removed = [] }) {
  const storedList = Array.isArray(stored) ? stored.filter((entry) => typeof entry === 'string') : [];
  const list = Array.isArray(requested) ? requested : [];
  const blocked = removedKeys(removed);
  const available = storedList.map((entry) => ({ entry, label: normalizeCustomBadgeLabel(entry), used: false }));
  const takeStored = (label) => {
    const match = available.find((slot) => !slot.used && slot.label === label);
    if (match) match.used = true;
    return match ? match.entry : null;
  };

  const plan = list.map((raw) => {
    const label = normalizeCustomBadgeLabel(raw);
    const kept = label ? takeStored(label) : null;
    return { raw, label, kept };
  });
  if (plan.every((item) => item.kept !== null)) {
    return { ok: true, removalOnly: true, customBadges: plan.map((item) => item.kept), added: [] };
  }

  const compiled = compileCustomBadgeBlockList(blockList);
  const seen = new Set();
  const customBadges = [];
  const added = [];
  for (let index = 0; index < plan.length; index += 1) {
    const item = plan[index];
    const fail = (reason) => ({ ok: false, removalOnly: false, index, reason, label: item.label });
    let key;
    let text;
    if (item.kept !== null && !blocked.has(foldCustomBadgeLabel(item.kept))) {
      // Kept as stored: not re-checked against a policy that changed since.
      key = foldCustomBadgeLabel(item.kept);
      text = item.kept;
    } else {
      const verdict = checkCustomBadgeLabel(item.raw, compiled);
      if (!verdict.ok) return fail(verdict.reason);
      if (blocked.has(verdict.key)) return fail('removed');
      key = verdict.key;
      text = verdict.label;
      added.push(verdict.label);
    }
    if (seen.has(key)) return fail('duplicate');
    if (customBadges.length >= MAX_CUSTOM_BADGES) return fail('too-many');
    seen.add(key);
    customBadges.push(text);
  }
  return { ok: true, removalOnly: false, customBadges, added };
}

/**
 * The attendee-facing sentence for a refused label: what is wrong and what
 * to do next. Shared by the form and the server so both say the same thing.
 *
 * @param {string} reason one of CUSTOM_BADGE_PROBLEMS
 * @param {number} index zero-based position on the form
 * @returns {string}
 */
function customBadgeProblemMessage(reason, index = 0) {
  const which = `Custom badge ${index + 1}`;
  switch (reason) {
    case 'too-long':
      return `${which} is longer than ${MAX_CUSTOM_BADGE_LENGTH} characters. Shorten it, then save again.`;
    case 'characters':
      return `${which} can use only letters, numbers, spaces, apostrophes, hyphens and periods. Change it, then save again.`;
    case 'blocked':
      return `${which} uses a word this event does not allow on badges. Change it or clear it, then save again.`;
    case 'removed':
      return `Event staff removed ${which.toLowerCase()} from your profile, so it cannot be added again. Choose a different badge or clear it, then save again.`;
    case 'duplicate':
      return `${which} repeats another of your badges. Change it or clear it, then save again.`;
    case 'too-many':
      return `You can have up to ${MAX_CUSTOM_BADGES} custom badges. Clear one, then save again.`;
    default:
      return `${which} is empty or not text. Enter a badge or clear it, then save again.`;
  }
}

module.exports = {
  reviewCustomBadgeChange,
  customBadgeProblemMessage,
  CUSTOM_BADGE_PROBLEMS,
};
