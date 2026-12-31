'use strict';

/**
 * The ESLint plugin that refuses a raw timer. eslint-suppressions.json
 * holds the number of raw timers that each file had when the rule arrived.
 * ESLint fails a file above its number and a file below it.
 */

const MESSAGE = 'Raw timer. To wait until something is ready, use waitForSignal(check) from shared/waitForSignal. '
  + 'To end a slow request, use AbortSignal.timeout(ms), or withTimeLimit() in apps/web. '
  + 'To repeat a failed request, use retryHttp() from console/functions/src/retryHttp.cjs. '
  + 'For a typing debounce or a time that a person chose, put the timer in a small helper file and list it in TIMER_HELPERS in eslint.config.mjs. '
  + 'If ESLint lists old timers in this file too, fix only the new one. Do not raise a number in eslint-suppressions.json.';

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
        if (PAUSE.test(name.name ?? name.value)) report(name);
      },
      'Literal[value=/^(node:)?timers(\\u002Fpromises)?$/]': report,
    };
  },
};

module.exports = { rules: { 'no-raw-timer': noRawTimer } };
