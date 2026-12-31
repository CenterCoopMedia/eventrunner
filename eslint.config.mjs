// ESLint flat config for the workspace (ADR 0001, decision 10).
//
// Four repo-specific enforcement points. The first two are from the CJS2026
// postmortem:
//   1. The hex sweep — no hex color literals outside the allowlisted
//      paths. Ported code converts hex to theme tokens; a new literal fails CI.
//   2. react-hooks/rules-of-hooks — the incident class the frontend port
//      must not reintroduce.
//   3. timers/no-raw-timer — a wait checks a signal, not a guessed time.
//   4. comments/no-history — a comment states a fact about the code. The pull
//      request holds rulings, review findings, dates and issue numbers.
import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import comments from "./scripts/lib/history-comments.cjs";
import { refuseDisableComments } from "./scripts/lib/no-disable-comment.cjs";
import timers from "./scripts/lib/raw-timers.cjs";

// The only files that may own a plain timer. One line each, with the reason.
const TIMER_HELPERS = {
  "packages/shared/src/waitForSignal.cjs": "pauses between two checks of a signal, and ends a hung check",
  "apps/web/src/lib/timeLimit.js": "ends one request that never answers, and restarts the limit as data arrives",
  "apps/web/src/lib/retrySubscription.js": "pauses before it attaches a failed listener again",
  "console/functions/src/retryHttp.cjs": "pauses between two tries of a failed request",
};

// Matches #rgb, #rgba, #rrggbb, #rrggbbaa in string literals, template
// strings, and JSX attribute values (JSX attribute values are Literals).
const HEX_LITERAL = "#[0-9a-fA-F]{3,8}\\b";

const noHexLiterals = {
  "no-restricted-syntax": [
    "error",
    {
      selector: `Literal[value=/${HEX_LITERAL}/]`,
      message:
        "Hex color literals are banned outside the allowlist. Use theme tokens (custom properties) instead.",
    },
    {
      selector: `TemplateElement[value.raw=/${HEX_LITERAL}/]`,
      message:
        "Hex color literals are banned outside the allowlist. Use theme tokens (custom properties) instead.",
    },
  ],
};

export default [
  {
    ignores: [
      // Harness-managed session state (gitignored); may hold agent worktrees.
      ".claude/",
      // Playwright's own scratch directory (gitignored). A one-off script
      // left there by a debugging session is not repository code, and it
      // must not turn `npm run lint` red for whoever runs it next.
      "e2e/.tmp/",
      "video/.cache/",
      "video/out/",
      "**/node_modules/",
      "**/dist/",
      "coverage/",
      "docs/",
      "functions/vendor/",
      // Third allowlist path. ESLint does not lint CSS, but the
      // path is recorded here so the allowlist reads complete.
      "apps/web/src/generated/theme.css",
    ],
  },
  js.configs.recommended,
  {
    rules: {
      // `const { OMITTED, ...rest } = obj` is the standard omit idiom.
      "no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
  },

  // CommonJS surfaces: shared package, functions, console functions,
  // operator scripts.
  {
    files: ["**/*.cjs", "functions/**/*.js", "console/functions/**/*.js", "scripts/**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "commonjs",
      globals: { ...globals.node },
    },
    rules: { ...noHexLiterals },
  },

  // ESM surfaces: shims, configs, scripts, tests.
  {
    files: ["**/*.mjs", "**/*.js"],
    // apps/web and console/web are excluded so frontend files only get the
    // browser-globals JSX block below — Node globals must not pass no-undef
    // there.
    ignores: [
      "functions/**/*.js",
      "console/functions/**/*.js",
      "scripts/**/*.js",
      "apps/web/**",
      "console/web/**",
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: { ...noHexLiterals },
  },

  // Frontend: JSX plus the rules-of-hooks guard. The client console's web
  // app (ADR 0007) is held to the same rules.
  {
    files: ["apps/web/**/*.{js,jsx,mjs}", "console/web/**/*.{js,jsx,mjs}", "packages/shared/src/screenshot-ui/*.{jsx,mjs}"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { react, "react-hooks": reactHooks },
    rules: {
      "no-restricted-syntax": [
        ...noHexLiterals["no-restricted-syntax"],
        {
          // Browser autofill fires keydown with `key` undefined (#1974).
          selector: "MemberExpression[object.type='MemberExpression'][object.property.name=/^(key|code)$/][object.object.name=/^(e|ev|evt|event|nativeEvent)$/]",
          message: "event.key can be undefined. Read it with keyName() from lib/keyName.js.",
        },
        {
          // A callback that changes layout in the same frame makes the
          // browser report "ResizeObserver loop completed with undelivered
          // notifications". observeSize defers each callback to the next
          // frame, and it constructs its observer through a local name.
          selector: "NewExpression[callee.name='ResizeObserver'], NewExpression[callee.property.name='ResizeObserver']",
          message: "Observe sizes with observeSize() from lib/observeSize.js, not a ResizeObserver of your own.",
        },
        {
          // Vite replaces only static import.meta.env.NAME reads. A bare or
          // computed read can compile to {} in a production chunk (#2099).
          selector: ":not(MemberExpression) > MemberExpression[object.type='MetaProperty'][property.name='env'], MemberExpression[computed=true][object.object.type='MetaProperty'][object.property.name='env']",
          message: "Read each setting as import.meta.env.NAME, or pass DEPLOYMENT_ENV from lib/deploymentEnv.js.",
        },
      ],
      // Without these two, components referenced only from JSX are reported
      // as unused vars.
      "react/jsx-uses-vars": "error",
      "react/jsx-uses-react": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },

  // The web workspace's build/test config files run under Node, and vitest
  // test files run in jsdom but import vitest globals explicitly.
  {
    files: ["apps/web/*.{js,mjs}", "console/web/*.{js,mjs}"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: { ...noHexLiterals },
  },

  // Product code and scripts, without tests.
  {
    files: ["**/*.{js,jsx,cjs,mjs}"],
    ignores: [
      "**/*.{test,spec}.*",
      "**/{test,tests,test-fixtures}/**",
      "e2e/**",
      "apps/web/src/admin/testListeners.js",
    ],
    plugins: { comments, timers },
    processor: refuseDisableComments(["timers/no-raw-timer", "comments/no-history"]),
    rules: { "timers/no-raw-timer": "error", "comments/no-history": "error" },
  },
  { files: Object.keys(TIMER_HELPERS), rules: { "timers/no-raw-timer": "off" } },

  // Spec §7.6 allowlist: mail clients need literal hex, and the PDF helpers
  // build numeric RGB (values still come from config). The schedule PDF's
  // fallback palette moved into functions/src/pdf/kit.cjs so the invoice PDF
  // can share it (#209).
  {
    files: [
      "functions/src/email/templates/**",
      "functions/src/schedule/pdf.cjs",
      "functions/src/pdf/kit.cjs",
      "console/functions/src/emailLayout.cjs",
      "packages/shared/src/operatorAlertLayout.cjs",
    ],
    rules: { "no-restricted-syntax": "off" },
  },
];
