'use strict';

/**
 * The ESLint plugin that refuses a raw timer. eslint-suppressions.json
 * holds the number of raw timers that each file had when the rule arrived.
 * ESLint fails a file above its number and a file below it. The processor
 * refuses a comment that turns the rule off, because a rule cannot see past one.
 */

const MESSAGE = 'Raw timer. To wait until something is ready, use waitForSignal(check) from shared/waitForSignal. '
  + 'To end a slow request, use AbortSignal.timeout(ms), or withTimeLimit() in apps/web. '
  + 'To repeat a failed request, use retryHttp() from console/functions/src/retryHttp.cjs. '
  + 'For a typing debounce or a time that a person chose, put the timer in a small helper file and list it in TIMER_HELPERS in eslint.config.mjs. '
  + 'If ESLint lists old timers in this file too, fix only the new one. Do not raise a number in eslint-suppressions.json.';
const COMMENT_MESSAGE = 'This comment turns off the raw timer rule. Remove it. A disable comment for another rule must name that rule.';

const TIMER = /^set(?:Timeout|Interval)$/;
const PAUSE = /^(?:sleep|delay)$/;
const GLOBAL_OBJECT = /^(?:window|globalThis|self|global)$/;

const noRawTimer = {
  meta: { type: 'problem', schema: [], messages: { raw: MESSAGE } },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'raw' });
    return {
      Identifier(node) {
        if (TIMER.test(node.name) && context.sourceCode.isGlobalReference(node)) report(node);
      },
      MemberExpression({ object, property }) {
        if (GLOBAL_OBJECT.test(object.name) && TIMER.test(property.name ?? property.value)) report(property);
      },
      CallExpression({ callee }) {
        const name = callee.type === 'MemberExpression' ? callee.property : callee;
        if (PAUSE.test(name.name)) report(name);
      },
      'Literal[value=/^(node:)?timers(\\u002Fpromises)?$/]': report,
    };
  },
};

const ESLINT_COMMENT = /\/\*\s*(eslint\b[\s\S]*?)\*\/|\/\/\s*(eslint\b.*)/g;

/** Whether an ESLint comment names the rule, or disables every rule. */
function turnsOff(comment) {
  const [setting] = comment.split(/\s-{2,}\s/);
  return setting.includes('timers/no-raw-timer') || /^eslint-disable(?:-next-line|-line)?\s*$/.test(setting);
}

const texts = new Map();
const refuseComments = {
  meta: { name: 'timers/refuse-comments' },
  supportsAutofix: true,
  preprocess(text, filename) {
    texts.set(filename, text);
    return [text];
  },
  postprocess([messages], filename) {
    const text = texts.get(filename);
    texts.delete(filename);
    const refused = [...text.matchAll(ESLINT_COMMENT)].filter(([, block, line]) => turnsOff(block ?? line)).map(({ index }) => {
      const before = text.slice(0, index).split('\n');
      return { ruleId: 'timers/no-disable-comment', severity: 2, message: COMMENT_MESSAGE, line: before.length, column: before.at(-1).length + 1 };
    });
    return [...messages, ...refused];
  },
};

module.exports = { rules: { 'no-raw-timer': noRawTimer }, processors: { 'refuse-comments': refuseComments } };
