'use strict';

/**
 * Badge-set validation against per-event config (spec §4.5).
 *
 * Badge definitions live in config/badges — nothing here knows any event's
 * badge names. A selection of configured badges is checked as a pure
 * intersection with the configured set plus per-category maxPicks
 * enforcement; free-text custom badges (below) have their own check. Used
 * by the profile-save Cloud Function and the users_public projection
 * trigger, which rewrites the stored set to the `valid` result.
 */

/**
 * The one aggregate cap on how many badges a user's stored selection may
 * ever contain, shared by three layers that cannot share a single import:
 *   - `config/schema.cjs` (validateBadgesConfig) rejects an operator's
 *     config whose maximum possible selection — summed across categories —
 *     would exceed this, so the picker and the rules boundary never
 *     disagree about what a legal config allows.
 *   - `firestore.rules` cannot `require()` this module, so its
 *     `validBadgesList()` repeats the literal with a comment naming this
 *     constant; `badges.test.cjs` pins the two values equal so they cannot
 *     drift apart silently.
 *   - the Profile picker (apps/web/src/pages/Profile.jsx) surfaces this
 *     number in its copy once a config's total picks get close to it.
 */
const MAX_TOTAL_BADGES = 40;

// --- Free-text custom badges (issue #176, ADR 0011) -------------------------
//
// A client may write their OWN badge word when config/features.customBadges
// is on. It is user-generated text on a public profile, so the caps and the
// word list are part of the feature: three badges of at most twenty-four
// characters each, letters and numbers and a little punctuation, and never a
// word on the block list. The defaults below are the roles the event itself
// grants: a self-written "ADMIN" or "SPEAKER" tag is an impersonation.
//
// config/badges.customBadgeBlockList adds words to (never replaces) the
// defaults. The browser form, the server save (saveOwnCustomBadges) and the
// users_public projection all use the functions below; the server decides.
//
// The matching rule is ADR 0011 section 3: store NFC; for matching only,
// fold with NFKC and then lowercase; split into words; compare whole words,
// role words also with digits and symbols removed; compare the whole label
// with separators removed.

const MAX_CUSTOM_BADGES = 3;
const MAX_CUSTOM_BADGE_LENGTH = 24;

/** The twelve role words (ADR 0011 section 3). */
const CUSTOM_BADGE_ROLE_TERMS = Object.freeze([
  'admin', 'administrator', 'organizer', 'organiser', 'staff', 'speaker',
  'sponsor', 'press', 'volunteer', 'vip', 'moderator', 'owner',
]);

/**
 * Plural forms of the role words. Matching is by exact word, so the default
 * list carries each plural it blocks (ADR 0011 section 3, step 9). `staff`
 * and `press` are collective nouns and have no role plural.
 */
const CUSTOM_BADGE_ROLE_PLURALS = Object.freeze([
  'admins', 'administrators', 'organizers', 'organisers', 'speakers',
  'sponsors', 'volunteers', 'vips', 'moderators', 'owners',
]);

/** Words a self-written badge may never use, folded. */
const DEFAULT_CUSTOM_BADGE_BLOCK_LIST = Object.freeze([
  ...CUSTOM_BADGE_ROLE_TERMS,
  ...CUSTOM_BADGE_ROLE_PLURALS,
]);

/**
 * Characters a badge may carry, checked on the NFC form: letters, numbers,
 * space, apostrophe (straight or curly), hyphen, period. Combining marks and
 * the zero-width non-joiner and joiner (U+200C, U+200D) may follow the first
 * character, because some scripts need them to spell a word (the rule
 * rejects no script). Invisible characters never reach a matching key: see
 * foldCustomBadgeLabel.
 */
const CUSTOM_BADGE_PATTERN = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} '’.-]|\u200C|\u200D)*$/u;
/** Code points that display as nothing (U+034F, U+200B, U+200D and so on). */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

/** Word separators (ADR 0011 section 3, step 5): space, hyphen, apostrophes, period. */
const WORD_SEPARATORS = /[ \-'’.]+/u;
const WORD_SEPARATORS_GLOBAL = /[ \-'’.]+/gu;
/** Everything that is not a letter: removed from a word before a role-word comparison. */
const NON_LETTERS = /[^\p{L}\p{M}]+/gu;

/** Reasons a label is refused, in the order a check finds them. */
const CUSTOM_BADGE_PROBLEMS = Object.freeze([
  'not-text', 'empty', 'too-long', 'characters', 'blocked', 'removed', 'duplicate', 'too-many',
]);

/**
 * Trim, collapse runs of white space, and convert to NFC: the form a label
 * is stored and counted in. Null for a non-string.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeCustomBadgeLabel(value) {
  if (typeof value !== 'string') return null;
  return value.trim().replace(/\s+/g, ' ').normalize('NFC');
}

/**
 * The matching key: the normalized label under NFKC, then lowercased.
 * Folding after NFKC matters: `𝐀dmin` only becomes `Admin` under NFKC.
 * Default-ignorable code points are then removed, so an invisible character
 * such as U+034F cannot hide `admin` inside a word that still displays as
 * `admin`. The stored label keeps them.
 * Two labels with the same key are duplicates, and a staff removal blocks
 * the key.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function foldCustomBadgeLabel(value) {
  const text = normalizeCustomBadgeLabel(value);
  if (text === null) return null;
  // normalize again after removing invisible code points: a joiner between combining marks blocks their
  // canonical reordering, so without it the same text can have another order
  return text.normalize('NFKC').replace(DEFAULT_IGNORABLE, '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function wordsOf(folded) {
  return folded.split(WORD_SEPARATORS).filter(Boolean);
}

/**
 * The default role words plus a configured list, folded and split once.
 *
 * @param {unknown} blockList config/badges.customBadgeBlockList
 */
function compileCustomBadgeBlockList(blockList) {
  const roleTerms = new Set(DEFAULT_CUSTOM_BADGE_BLOCK_LIST);
  const configured = (Array.isArray(blockList) ? blockList : [])
    .map(foldCustomBadgeLabel)
    .filter(Boolean);
  const terms = [...DEFAULT_CUSTOM_BADGE_BLOCK_LIST, ...configured]
    .map(wordsOf)
    .filter((words) => words.length > 0);
  const joined = new Set(terms.map((words) => words.join('')));
  return { roleTerms, terms, joined };
}

function isCompiled(value) {
  return Boolean(value) && value.roleTerms instanceof Set && Array.isArray(value.terms);
}

/**
 * Whether a folded label matches a blocked term (ADR 0011 section 3, steps
 * 5 to 7): a word, or a run of words, equals a term; a word with its digits
 * and symbols removed equals a role word; or the whole label with its
 * separators removed equals a term.
 *
 * @param {string} folded the output of foldCustomBadgeLabel
 * @param {ReturnType<typeof compileCustomBadgeBlockList>} compiled
 * @returns {boolean}
 */
function matchesBlockedTerm(folded, compiled) {
  const words = wordsOf(folded);
  for (const term of compiled.terms) {
    for (let start = 0; start + term.length <= words.length; start += 1) {
      if (term.every((word, offset) => words[start + offset] === word)) return true;
    }
  }
  if (words.some((word) => compiled.roleTerms.has(word.replace(NON_LETTERS, '')))) return true;
  return compiled.joined.has(folded.replace(WORD_SEPARATORS_GLOBAL, ''));
}

/**
 * Check one label against the caps, the characters and the block list.
 *
 * @param {unknown} raw
 * @param {{ blockList?: unknown } | ReturnType<typeof compileCustomBadgeBlockList>} [policy]
 * @returns {{ ok: true, label: string, key: string } |
 *           { ok: false, reason: string, label: string|null, key: string|null }}
 */
function checkCustomBadgeLabel(raw, policy = {}) {
  const compiled = isCompiled(policy) ? policy : compileCustomBadgeBlockList(policy?.blockList);
  const label = normalizeCustomBadgeLabel(raw);
  if (label === null) return { ok: false, reason: 'not-text', label: null, key: null };
  const key = foldCustomBadgeLabel(label);
  if (!label) return { ok: false, reason: 'empty', label, key };
  if (label.length > MAX_CUSTOM_BADGE_LENGTH) return { ok: false, reason: 'too-long', label, key };
  if (!CUSTOM_BADGE_PATTERN.test(label)) return { ok: false, reason: 'characters', label, key };
  if (matchesBlockedTerm(key, compiled)) return { ok: false, reason: 'blocked', label, key };
  return { ok: true, label, key };
}

function removedKeys(removed) {
  if (removed instanceof Set) return removed;
  return new Set((Array.isArray(removed) ? removed : []).filter((key) => typeof key === 'string'));
}

/**
 * Validate free-text custom badges against the caps, the word list and the
 * account's removal decisions. Never throws. `valid` holds NFC labels;
 * `rejected` holds the input values that did not survive, in order; each
 * `problems` entry names the input index and the reason.
 *
 * @param {unknown} values
 * @param {{ blockList?: unknown, removed?: string[]|Set<string> }} [options]
 *   `removed`: folded labels with a current staff removal decision.
 * @returns {{ valid: string[], rejected: unknown[], problems: Array<{ index: number, reason: string }> }}
 */
function validateCustomBadges(values, { blockList = [], removed = [] } = {}) {
  const valid = [];
  const rejected = [];
  const problems = [];
  if (!Array.isArray(values)) return { valid, rejected, problems };

  const compiled = compileCustomBadgeBlockList(blockList);
  const blocked = removedKeys(removed);
  const seen = new Set();
  values.forEach((raw, index) => {
    const verdict = checkCustomBadgeLabel(raw, compiled);
    let reason = verdict.ok ? null : verdict.reason;
    if (!reason && blocked.has(verdict.key)) reason = 'removed';
    if (!reason && seen.has(verdict.key)) reason = 'duplicate';
    if (!reason && valid.length >= MAX_CUSTOM_BADGES) reason = 'too-many';
    if (reason) {
      rejected.push(raw);
      problems.push({ index, reason });
      return;
    }
    seen.add(verdict.key);
    valid.push(verdict.label);
  });
  return { valid, rejected, problems };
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

/**
 * Filter a user's badge selection down to the configured set and the
 * per-category pick caps.
 *
 * Order is preserved from `selectedIds`: within each category the first
 * `maxPicks` selections are kept, overflow is rejected. Unknown ids and
 * duplicates are rejected. A missing/invalid maxPicks on a category is
 * treated as unlimited (validation of the config itself lives in
 * config/schema.cjs). Total — never throws.
 *
 * @param {string[]} selectedIds - badge ids the user picked, in order
 * @param {{ categories?: Array<{ id: string, maxPicks?: number, badges?: Array<{id: string}> }> }} badgesConfig
 * @returns {{ valid: string[], rejected: string[] }}
 */
function validateBadgeSelection(selectedIds, badgesConfig) {
  const valid = [];
  const rejected = [];
  if (!Array.isArray(selectedIds)) return { valid, rejected };

  // badgeId -> categoryId
  const badgeCategory = new Map();
  const maxPicksByCategory = new Map();
  const categories = badgesConfig && Array.isArray(badgesConfig.categories)
    ? badgesConfig.categories
    : [];
  for (const cat of categories) {
    if (!cat || typeof cat !== 'object') continue;
    const cap = Number.isInteger(cat.maxPicks) && cat.maxPicks > 0 ? cat.maxPicks : Infinity;
    maxPicksByCategory.set(cat.id, cap);
    if (!Array.isArray(cat.badges)) continue;
    for (const badge of cat.badges) {
      if (badge && typeof badge.id === 'string' && !badgeCategory.has(badge.id)) {
        badgeCategory.set(badge.id, cat.id);
      }
    }
  }

  const seen = new Set();
  const countByCategory = new Map();
  for (const id of selectedIds) {
    if (typeof id !== 'string' || !badgeCategory.has(id) || seen.has(id)) {
      rejected.push(id);
      continue;
    }
    const categoryId = badgeCategory.get(id);
    const used = countByCategory.get(categoryId) || 0;
    if (used >= maxPicksByCategory.get(categoryId)) {
      rejected.push(id);
      continue;
    }
    seen.add(id);
    countByCategory.set(categoryId, used + 1);
    valid.push(id);
  }

  return { valid, rejected };
}

module.exports = {
  validateBadgeSelection,
  MAX_TOTAL_BADGES,
  validateCustomBadges,
  checkCustomBadgeLabel,
  reviewCustomBadgeChange,
  customBadgeProblemMessage,
  normalizeCustomBadgeLabel,
  foldCustomBadgeLabel,
  compileCustomBadgeBlockList,
  MAX_CUSTOM_BADGES,
  MAX_CUSTOM_BADGE_LENGTH,
  DEFAULT_CUSTOM_BADGE_BLOCK_LIST,
  CUSTOM_BADGE_ROLE_TERMS,
  CUSTOM_BADGE_PROBLEMS,
};
