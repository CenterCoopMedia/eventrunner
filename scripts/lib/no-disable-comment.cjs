'use strict';

const ESLINT_COMMENT = /\/\*\s*(eslint\b[\s\S]*?)\*\/|\/\/\s*(eslint\b.*)/g;

/**
 * An ESLint processor that refuses a comment that turns off one of `rules`. It
 * is a processor because a disable comment also hides the report of a rule.
 *
 * @param {string[]} rules
 */
function refuseDisableComments(rules) {
  /** The rule that an ESLint comment turns off. A disable comment without a rule turns off each one. */
  function turnedOff(comment) {
    const [setting] = comment.split(/\s-{2,}\s/);
    if (/^eslint-disable(?:-next-line|-line)?\s*$/.test(setting)) return rules[0];
    return rules.find((rule) => setting.includes(rule));
  }
  const texts = new Map();
  return {
    meta: { name: 'counted/no-disable-comment' },
    supportsAutofix: true,
    preprocess(text, filename) {
      texts.set(filename, text);
      return [text];
    },
    postprocess([messages], filename) {
      const text = texts.get(filename);
      texts.delete(filename);
      const refused = [];
      for (const { 1: block, 2: line, index } of text.matchAll(ESLINT_COMMENT)) {
        const rule = turnedOff(block ?? line);
        if (!rule) continue;
        const before = text.slice(0, index).split('\n');
        refused.push({
          ruleId: 'counted/no-disable-comment',
          severity: 2,
          message: `This comment turns off ${rule}. Remove it. A disable comment for another rule must name that rule.`,
          line: before.length,
          column: before.at(-1).length + 1,
        });
      }
      return [...messages, ...refused];
    },
  };
}

module.exports = { refuseDisableComments };
