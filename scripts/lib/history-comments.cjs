'use strict';

/**
 * The ESLint plugin that refuses the history of a decision in a comment: a
 * ruling, a review finding, a date or an issue number. The pull request holds
 * it. eslint-suppressions.json holds the number that each file had when the
 * rule arrived.
 */

const MESSAGE = 'This comment holds history: "{{found}}". Put a ruling, review finding, date or issue number in the pull request. '
  + 'Fix a shortcut, or open an issue for it. Put example values in quotes. Do not raise a number in eslint-suppressions.json.';

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const HISTORY = new RegExp([
  '(?<![\\w&#/])#\\d{1,5}\\b',
  '\\b(?:[Ii]ssue|PR|[Pp]ull request)\\s+\\d+\\b',
  '\\beventrunner\\/(?:issues|pull)\\/\\d+',
  '(?<![\\w/\'-])20\\d\\d-\\d\\d-\\d\\d(?![\\w-])',
  `\\b${MONTH}\\.?\\s+\\d{1,2},\\s+20\\d\\d\\b`,
  '\\b[Rr]ulings?\\b',
  '\\b(?:[Oo]wner|[Cc]oordinator|[Mm]aintainer)(?:\'s)?(?:\\s+|-)(?:review|ruled?|decision|decided|approval|approved|asked|condition|calibration)s?\\b',
  '\\b[Rr]eview\\s+(?:finding|decision|rejection|round)s?\\b',
  '\\b[Aa]ccepted\\s+limit(?:ation)?s?\\b',
  '\\b(?:[Aa]dversarial|[Cc]onnector|[Ii]ndependent)\\s+review\\b',
  '\\bP[0-3](?:-\\d+)?\\b(?=\\)|\\s+finding|:)',
].join('|'), 'g');

const blank = (text) => ' '.repeat(text.length);
/** The words of a comment at their own offsets, without line marks and quoted examples. */
const wordsOf = (text) => text
  .replace(/\r?\n[ \t]*(?:\/\/|\*(?!\/))?/g, blank)
  .replace(/"[^"]*"|`[^`]*`|“[^”]*”/g, blank);

const noHistory = {
  meta: { type: 'suggestion', schema: [], messages: { history: MESSAGE } },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        // A sentence can run over a group of line comments, so read the group as one.
        const groups = [];
        for (const { type, range } of sourceCode.getAllComments()) {
          const last = groups.at(-1);
          if (type === 'Line' && last?.line && /^\r?\n[ \t]*$/.test(sourceCode.text.slice(last.end, range[0]))) last.end = range[1];
          else groups.push({ line: type === 'Line', start: range[0], end: range[1] });
        }
        for (const { start, end } of groups) {
          for (const match of wordsOf(sourceCode.text.slice(start, end)).matchAll(HISTORY)) {
            const at = start + match.index;
            context.report({
              loc: { start: sourceCode.getLocFromIndex(at), end: sourceCode.getLocFromIndex(at + match[0].length) },
              messageId: 'history',
              data: { found: match[0].replace(/\s+/g, ' ') },
            });
          }
        }
      },
    };
  },
};

module.exports = { rules: { 'no-history': noHistory } };
