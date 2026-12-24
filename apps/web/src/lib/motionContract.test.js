// THE MOTION CONTRACT, as a test rather than as a paragraph.
//
// The design brief and its November 6 owner update settle what may move, and
// the expansion record settles the choreography (§2.2). Every one of those
// rules was a sentence somebody had to remember. A sentence does not fail a
// build, and the refusals that matter here are the ones a single hurried
// class string undoes: one `transition-all`, one `animate-pulse`, one hover
// tint that a phone holds lit for the rest of the session.
//
// So the rules are read off the SOURCE. This file parses every shipped,
// non-generated stylesheet with
// PostCSS, walks every rule with its at-rule ancestry intact, and scans
// every shipped `.js` and `.jsx` under `apps/web/src`. It knows nothing
// about components; it knows what the stylesheet and the class strings are
// allowed to contain.
//
// TEST FILES ARE NOT SCANNED, for the same reason Tailwind does not scan
// them (see tailwind.config.js): a test names the thing it is testing, so a
// scan that reads tests finds every banned string in the assertions that ban
// it, and the check can never fail.
//
// WHEN THIS FAILS, FIX THE SOURCE. The allowlists below are the contract. A
// new exception is a change to the design system, and it belongs in the
// binding brief before it belongs here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { NIGHT_EDGE_CSS } from '../components/eventHeroNight.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '..');

/** Every shipped source file. Tests are excluded — see the note above. */
function sourceFiles(dir = SRC, extension = /\.jsx?$/) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'generated' || entry.name === 'test') continue;
      found.push(...sourceFiles(full, extension));
      continue;
    }
    if (!extension.test(entry.name)) continue;
    if (/\.test\.jsx?$/.test(entry.name)) continue;
    found.push(full);
  }
  return found;
}

const SOURCES = sourceFiles().map((file) => ({
  file: path.relative(SRC, file),
  text: fs.readFileSync(file, 'utf8'),
}));
const STYLESHEETS = sourceFiles(SRC, /\.css$/).map((file) => (
  postcss.parse(fs.readFileSync(file, 'utf8'), { from: file })
)).concat(
  // The night hero's edge rules ship as a string that EventHero renders.
  postcss.parse(NIGHT_EDGE_CSS, { from: path.join(SRC, 'components/eventHeroNight.js') }),
);
const CONTROL_PAINT = new Set(['background-color', 'border-color', 'color']);
const CONTROL_STYLES = new Set(['components/publicControls.css', 'admin/components/adminControls.css']);
const ANIMATABLE = new Set(['transform', 'opacity']);
function inQuery(node, needle) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'atrule' && parent.name === 'media' && parent.params.includes(needle)) return true;
  }
  return false;
}
const motionAllowed = (node) => inQuery(node, 'prefers-reduced-motion: no-preference');
const motionReduced = (node) => inQuery(node, 'prefers-reduced-motion: reduce');
function place(node) {
  const file = node.source?.input.file ?? 'fixture';
  return `${file}:${node.source?.start?.line ?? 1} ${node.parent?.selector ?? node.parent?.name} { ${node.prop}: ${node.value} }`;
}
function motionProblems(stylesheet, loopAllowed = () => false, paintAllowed = () => false) {
  const problems = [];
  stylesheet.walkDecls((decl) => {
    if (!/^(transition|animation)(-|$)/.test(decl.prop)) return;
    if (decl.value !== 'none' && !motionAllowed(decl)) problems.push(`motion preference: ${place(decl)}`);
    if (/^animation(?:-|$)/.test(decl.prop) && /\binfinite\b/.test(decl.value) && !loopAllowed(decl)) {
      problems.push(`ambient loop: ${place(decl)}`);
    }
    if (decl.prop === 'transition' || decl.prop === 'transition-property') {
      for (const part of topLevelParts(decl.value)) {
        const property = part.trim().split(/\s+/)[0];
        const controlPaint = CONTROL_PAINT.has(property) && paintAllowed(decl);
        if (property !== 'none' && !ANIMATABLE.has(property) && !controlPaint) problems.push(`transition property: ${place(decl)}`);
      }
    }
  });
  stylesheet.walkAtRules(/^(?:-webkit-)?keyframes$/, (keyframes) => {
    keyframes.walkDecls((decl) => {
      if (!ANIMATABLE.has(decl.prop)) problems.push(`keyframe property: ${place(decl)}`);
    });
  });
  return problems;
}
const stylesheetFile = (node) => path.relative(SRC, node.source.input.file);
const controlPaint = (decl) => CONTROL_STYLES.has(stylesheetFile(decl));
// The held-up figure (#1090): its moving part, its ampersand, the ampersand
// a busy public button draws in its end padding, and the one a bookmark
// draws in its glyph slot (#618).
const HELD_FIGURE_LOOP = [
  '.held-figure__glyph',
  '.held-figure__part',
  ".public-action[aria-busy='true'][data-held-stage]::after",
  ".public-text-control[data-held-slot][aria-busy='true'][data-held-stage] [data-held-glyph]::after",
];
const pendingLoop = (decl) => {
  const selector = decl.parent.selector ?? '';
  return (stylesheetFile(decl) === 'components/loadingState.css'
    && decl.value === 'loading-status-turn 1.2s linear infinite'
    && selector.split(',').every((part) => /^\.loading-status\[data-loading-stage='(?:active|slow|prolonged)'\] \.loading-status__activity$/.test(part.trim())))
    || (stylesheetFile(decl) === 'components/heldFigure.css'
      && decl.value === 'held-figure-gesture 1.2s ease-in-out infinite'
      && selector.split(',').every((part) => HELD_FIGURE_LOOP.includes(part.trim())))
    || (stylesheetFile(decl) === 'admin/components/adminInteraction.css'
      && selector === '.admin-busy-mark'
      && decl.value === 'admin-request-spin 900ms linear infinite')
    || motifBreathing(decl)
    || avatarArtLoop(decl)
    || livelyLoop(decl);
};
// The nameplate mark's breathing (#1824): the one ambient loop, because a
// site turns it on (theme.motifMotion) and Joe asked for it by name.
const MOTIF_BREATHING_SELECTOR = "[data-theme-options~='motif-motion'] :is(.motif-mark, .motif--nameplate-mark.motif--uploaded, .motif-art--nameplate-mark)";
function motifBreathing(decl) {
  return stylesheetFile(decl) === 'index.css'
    && decl.parent.selector === MOTIF_BREATHING_SELECTOR
    && decl.value === 'motif-breathe 4s ease-in-out infinite';
}
// The drawn faces (#1830): vendored Winkfold art whose own loops run only
// when a site turns them on (theme.avatarMotion) and only inside the
// no-preference query. The vendoring script keeps their keyframes on
// transform and opacity, which the keyframe check above still enforces.
const AVATAR_ART_MOTION = "[data-theme-options~='avatar-motion'] .avatar-art[data-art=";
function avatarArtLoop(decl) {
  return stylesheetFile(decl) === 'components/editorial/avatarArt/avatarArt.css'
    && motionAllowed(decl)
    && (decl.parent.selector ?? '').split(',').every((part) => part.trim().startsWith(AVATAR_ART_MOTION));
}

// The specks and the scroll cue's nod (#2055): the two loops a lively site
// runs (theme.movement, as data-movement), only inside the no-preference
// query. Gentle runs none.
const LIVELY_LOOPS = Object.freeze([
  'speck-drift var(--motion-drift) var(--motion-settle) infinite alternate',
  'scroll-cue-nod calc(var(--motion-drift) / 6) var(--motion-settle) infinite',
]);
function livelyLoop(decl) {
  return stylesheetFile(decl) === 'lib/siteMotion.css'
    && motionAllowed(decl)
    && LIVELY_LOOPS.includes(decl.value)
    && topLevelParts(decl.parent.selector ?? '').every((part) => part.trim().startsWith("[data-movement='lively'] "));
}

/**
 * The files allowed to draw a full round (`rounded-full`): compact chips
 * only (issue #475, docs/interface-guidelines.md "Chips"). Paths are
 * relative to apps/web/src. None ships yet: the event days and tracks are
 * multi-field records and stay rows. A chip that lands is added here, with
 * a test file beside it.
 */
const CHIP_FILES = Object.freeze([]);

/**
 * What a chip's source must carry, as a list of the things it lacks: a
 * button of its own, a remove label that names the value ("Remove
 * Practice", never a bare ×), and the full control height, so the compact
 * shape never shrinks the target.
 *
 * @param {string} text
 * @returns {string[]}
 */
function chipProblems(text) {
  const problems = [];
  if (!/<button\b/.test(text)) problems.push('a chip carries its own remove button');
  if (!/aria-label=\{?[`'"]Remove \S/.test(text)) problems.push('the remove button names the value it removes');
  if (!/\b(min-h-admin-control|touch-target)\b/.test(text)) problems.push('the remove button keeps the full control height');
  return problems;
}

const hoverGuarded = (node) => inQuery(node, 'hover: hover');

/** Every declaration in the stylesheet, with its node. */
const DECLARATIONS = [];
/** A stylesheet of the admin, the one surface that may cast a shadow. */
const ADMIN_FILE = /[\\/]src[\\/]admin[\\/]/;
// A rule of the public movement stylesheet that applies only on a site
// that turned movement on (issue 2055).
const publicMovementRule = (decl) => stylesheetFile(decl) === 'lib/siteMotion.css'
  && topLevelParts(decl.parent.selector ?? '').every((part) => part.trim().startsWith('[data-movement'));
// A rule of the look stylesheet that applies only on a site that picked a
// drawn card or an offset button (issue 2055): the root carries data-cards
// or data-buttons only then.
const publicLookRule = (decl) => stylesheetFile(decl) === 'components/siteLook.css'
  && topLevelParts(decl.parent.selector ?? '').every((part) => /^\[data-(cards|buttons|home-look|page-look)[=\]]/.test(part.trim()));
STYLESHEETS.forEach((root) => root.walkDecls((decl) => DECLARATIONS.push(decl)));

/** Every rule selector, with its node. */
const RULES = [];
STYLESHEETS.forEach((root) => root.walkRules((rule) => RULES.push(rule)));

const MOTION_PROPS = /^(transition|animation)(-|$)/;
/** The only durations the system owns. */
const DURATION_TOKENS = ['--motion-fast', '--motion-base', '--motion-slow', '--motion-signature', '--motion-reveal', '--motion-drift', '--motion-stagger'];

describe('the stylesheet', () => {
  it('never animates every property at once', () => {
    const offenders = DECLARATIONS.filter(
      (decl) =>
        (decl.prop === 'transition' && /(^|\s)all(\s|,|$)/.test(decl.value))
        || (decl.prop === 'transition-property' && decl.value.includes('all')),
    ).map(place);
    expect(offenders, '`transition: all` animates properties nobody chose').toEqual([]);
  });

  it('keeps page-level transitions on transform and opacity', () => {
    const offenders = [];
    for (const decl of DECLARATIONS) {
      if (decl.prop !== 'transition' && decl.prop !== 'transition-property') continue;
      // `transition: transform 160ms ease, opacity 160ms ease` — the property
      // is the first word of each comma-separated part.
      for (const part of topLevelParts(decl.value)) {
        const property = part.trim().split(/\s+/)[0];
        if (!property || property === 'none') continue;
        if (!ANIMATABLE.has(property) && !(CONTROL_STYLES.has(stylesheetFile(decl)) && CONTROL_PAINT.has(property))) {
          offenders.push(`${place(decl)} → ${property}`);
        }
      }
    }
    expect(offenders, 'paint transitions belong to compact shared controls').toEqual([]);
  });

  it('guards every move, checks keyframes and permits only request-owned loops', () => {
    expect(STYLESHEETS.flatMap((root) => motionProblems(root, pendingLoop, controlPaint))).toEqual([]);
  });

  it('spends no duration the token file does not own', () => {
    const offenders = [];
    for (const decl of DECLARATIONS) {
      if (motionReduced(decl) || pendingLoop(decl)) continue;
      for (const match of decl.value.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(ms|s)(?![\w-])/g)) {
        offenders.push(`${place(decl)} → ${match[0]}`);
      }
    }
    expect(offenders, 'a raw duration is a step the scale does not have').toEqual([]);
  });

  it('names a motion token wherever it spends time', () => {
    const offenders = [];
    for (const decl of DECLARATIONS) {
      if (!MOTION_PROPS.test(decl.prop) || motionReduced(decl) || decl.value === 'none' || pendingLoop(decl)) continue;
      // These name or pause a move; they spend no time of their own.
      if (decl.prop === 'transition-property' || decl.prop === 'animation-name' || decl.prop === 'animation-play-state') continue;
      if (!DURATION_TOKENS.some((token) => decl.value.includes(token))) {
        offenders.push(place(decl));
      }
    }
    expect(offenders, 'every move runs at one of the four duration steps').toEqual([]);
  });

  it('never lets a touch screen hold a hover state', () => {
    const offenders = RULES.filter(
      (rule) => rule.selector.includes(':hover') && !hoverGuarded(rule),
    ).map((rule) => rule.selector);
    // A tap registers as a hover and stays until the reader taps elsewhere,
    // so an unguarded hover tint reads as a selection nobody made.
    expect(offenders, 'wrap it in @media (hover: hover) and (pointer: fine)').toEqual([]);
  });

  it('removes reduced-motion animation instead of compressing its duration', () => {
    const reduced = DECLARATIONS.filter(motionReduced);
    expect(reduced.some((decl) => decl.prop === 'animation' && decl.value === 'none' && decl.important)).toBe(true);
    expect(reduced.some((decl) => decl.prop === 'transition' && decl.value === 'none' && decl.important)).toBe(true);
    expect(reduced.filter((decl) => decl.prop === 'animation-duration').map(place)).toEqual([]);
  });

  it('draws no shadow but the admin floating layer, and no blurred panel, outside an opted-in public site', () => {
    const offenders = DECLARATIONS.filter(
      (decl) =>
        ((decl.prop === 'box-shadow' && !(decl.value === 'var(--admin-shadow-float)' && ADMIN_FILE.test(decl.source?.input.file ?? '')))
        || decl.prop === 'backdrop-filter'
        || decl.prop === '-webkit-backdrop-filter')
        && !publicMovementRule(decl)
        && !publicLookRule(decl),
    ).map(place);
    // Elevation is the rule and the ground, except the one admin shadow on a
    // layer that floats over the work (a menu, a side panel). The owner lifted
    // this for public sites that turn movement on (issue 2055): the frosted
    // header and the offset buttons' shadow, in the movement stylesheet and
    // only under data-movement, and the drawn cards' and offset buttons'
    // shadows in the look stylesheet, only under data-cards, data-buttons or
    // data-home-look or data-page-look.
    // Shared components the admin renders stay covered.
    expect(offenders, 'use a rule and a ground instead').toEqual([]);
  });

  it('shades nothing, while still letting flat paint draw a rule', () => {
    // The ban is on a gradient that SHADES: two colours blending across a
    // distance. A one-colour gradient, or two colours meeting at one exact
    // position, paints a flat rule, a frame, a grid, or a dot pattern — that
    // is the technique the nameplate rule and the session face already use,
    // and it shades nothing.
    const offenders = [];
    for (const decl of DECLARATIONS) {
      for (const gradient of gradients(decl.value)) {
        if (shades(gradient) && !captionContrastGradient(decl, gradient) && !brandBannerGradient(decl, gradient) && !nightPictureEdge(decl, gradient)) {
          offenders.push(`${place(decl)} → ${gradient}`);
        }
      }
    }
    expect(offenders, 'no gradient blob, no gradient as a background event').toEqual([]);
  });
});

function captionContrastGradient(decl, gradient) {
  if (stylesheetFile(decl) !== 'components/media/captionedImageFigure.css'
      || decl.parent.selector !== '.image-figure--overlay .image-figure__text'
      || decl.prop !== 'background') return false;
  const stops = topLevelParts(gradient);
  return stops.length === 2 && stops.every((stop) => {
    const match = /^rgb\(0 0 0 \/ ([\d.]+)\)$/.exec(stop);
    const opacity = Number(match?.[1]);
    return opacity >= .85 && opacity <= 1;
  });
}

/**
 * The one background gradient the brief allows (§2.4, amended for #1453):
 * a Banner block's brand gradient, between exactly the two brand tokens the
 * publish gate holds page-background text against at 4.5:1. Any other
 * colour, a third stop, or the same gradient on another selector or in
 * another file is still a background event.
 */
function brandBannerGradient(decl, gradient) {
  if (stylesheetFile(decl) !== 'components/blocks/banner.css'
      || decl.parent.selector !== '.banner-block--gradient .event-hero'
      || decl.prop !== 'background') return false;
  const [direction, ...stops] = topLevelParts(gradient);
  return /^-?[\d.]+deg in oklab$/.test(direction)
    && stops.length === 2
    && stops[0] === 'rgb(var(--color-accent-rgb))'
    && stops[1] === 'rgb(var(--color-accent-strong-rgb))';
}

/**
 * A picture made for dark mode fades into the dark ground at its edges
 * (#2055). Its mask only sets how much of the picture shows: every stop
 * is transparent or black (`#0000`, `#000`), so it paints no colour. Only on
 * the night picture's own selectors in eventHeroNight.js and
 * comingSoonNight.css.
 */
function nightPictureEdge(decl, gradient) {
  const own = { 'components/eventHeroNight.js': 'event-hero--night', 'components/comingSoonNight.css': 'coming-soon__night' };
  const night = own[stylesheetFile(decl)];
  if (!night || !decl.parent.selector.includes(night)
      || !['mask-image', '-webkit-mask-image'].includes(decl.prop)) return false;
  return topLevelParts(gradient)
    .filter((part) => !/^(to\b|\d+deg$)/.test(part))
    .every((stop) => /^(transparent|black|#0000|#000)(\s+[\d.]+%){0,2}$/.test(stop));
}

/** Every gradient function in a value, as its argument text. */
function gradients(value) {
  const found = [];
  const pattern = /(repeating-)?(linear|radial|conic)-gradient\(/g;
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
    let depth = 1;
    let index = match.index + match[0].length;
    for (; index < value.length && depth > 0; index += 1) {
      if (value[index] === '(') depth += 1;
      else if (value[index] === ')') depth -= 1;
    }
    found.push(value.slice(match.index + match[0].length, index - 1));
  }
  return found;
}

/** Split on commas that are not inside a function call. */
function topLevelParts(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

/**
 * A stop's position, if it states one. A position may be a length, a
 * percentage, a calc(), or a token — the map grid rules at
 * `var(--rule-hairline-width)`, which is a position like any other.
 */
const LENGTH = '(?:-?[\\d.]+(?:px|%|r?em|vh|vw)|0|calc\\([^)]*\\)|var\\([^)]*\\))';
const POSITION = new RegExp(`\\s(${LENGTH}(?:\\s+${LENGTH})*)$`);

/** Whether a gradient blends one colour into another across a distance. */
function shades(argumentText) {
  const parts = topLevelParts(argumentText);
  // A leading direction, shape, or size argument is not a colour stop.
  const stops = parts.filter(
    (part) => !/^(to\b|-?[\d.]+deg|circle\b|ellipse\b|at\b|closest|farthest|in\s)/.test(part),
  );
  const parsed = stops.map((stop) => {
    const found = stop.match(POSITION);
    const positions = found ? found[1].trim().match(new RegExp(LENGTH, 'g')) : [];
    return { colour: (found ? stop.slice(0, found.index) : stop).trim(), positions };
  });
  // A two-position stop is one flat band. Adjacent bands only blend if
  // their meeting edges differ or one is unstated.
  return parsed.slice(1).some((stop, index) => {
    const previous = parsed[index];
    if (previous.colour === stop.colour) return false;
    return !previous.positions.length || !stop.positions.length
      || previous.positions.at(-1) !== stop.positions[0];
  });
}

describe('adversarial stylesheet fixtures', () => {
  it('discovers nested stylesheets without reading generated or test fixtures', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-contract-'));
    try {
      for (const folder of ['pages', 'admin', 'components', 'styles', 'generated', 'test']) {
        fs.mkdirSync(path.join(dir, folder));
        fs.writeFileSync(path.join(dir, folder, 'fixture.css'), '.fixture { animation: x 1s infinite; }');
      }
      const files = sourceFiles(dir, /\.css$/);
      expect(files.map((file) => path.relative(dir, file)).sort()).toEqual([
        'admin/fixture.css', 'components/fixture.css', 'pages/fixture.css', 'styles/fixture.css',
      ]);
      for (const file of files) {
        expect(motionProblems(postcss.parse(fs.readFileSync(file, 'utf8'), { from: file })))
          .toEqual([expect.stringContaining('motion preference:'), expect.stringContaining('ambient loop:')]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
  it.each(['pages/fixture.css', 'admin/fixture.css', 'components/fixture.css', 'styles/fixture.css'])(
    'rejects an unguarded infinite animation in %s', (file) => {
      const root = postcss.parse('.fixture { animation: x 1s infinite; }', { from: path.join(SRC, file) });
      expect(motionProblems(root, pendingLoop)).toEqual([
        expect.stringContaining('motion preference:'), expect.stringContaining('ambient loop:'),
      ]);
    },
  );
  it('requires no-preference even for the allowed loading status loop', () => {
    const from = path.join(SRC, 'components/loadingState.css');
    const rule = `
      .loading-status[data-loading-stage='active'] .loading-status__activity,
      .loading-status[data-loading-stage='slow'] .loading-status__activity,
      .loading-status[data-loading-stage='prolonged'] .loading-status__activity {
        animation: loading-status-turn 1.2s linear infinite;
      }
    `;
    expect(motionProblems(postcss.parse(rule, { from }), pendingLoop)).toEqual([
      expect.stringContaining('motion preference:'),
    ]);
    const guarded = `@media (prefers-reduced-motion: no-preference) { ${rule} }`;
    expect(motionProblems(postcss.parse(guarded, { from }), pendingLoop)).toEqual([]);
  });
  it('rejects layout animation, including prefixed keyframes', () => {
    for (const name of ['keyframes', '-webkit-keyframes']) {
      expect(motionProblems(postcss.parse(`@${name} x { to { height: 20px; } }`)))
        .toEqual([expect.stringContaining('keyframe property:')]);
    }
  });
  it('accepts adjacent hard stops and rejects blended colours', () => {
    expect(shades('90deg, currentColor 0 2px, transparent 2px 4px, currentColor 4px 5px, transparent 5px 9px')).toBe(false);
    expect(shades('to right, red 0%, blue 100%')).toBe(true);
    expect(shades('to right, red, blue')).toBe(true);
    expect(shades('to right, red 0 2px, blue 3px 4px')).toBe(true);
    expect(shades('to right, red 50%, blue 50%')).toBe(false);
  });
});

describe('every class string the app ships', () => {
  /** @param {RegExp} pattern @returns {string[]} `file:line` for each hit */
  const hits = (pattern) => {
    const found = [];
    for (const { file, text } of SOURCES) {
      text.split('\n').forEach((line, index) => {
        // A comment explains a rule; it does not render one.
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (pattern.test(line)) found.push(`${file}:${index + 1}`);
      });
    }
    return found;
  };

  it('never reaches for transition-all', () => {
    expect(hits(/\btransition-all\b/)).toEqual([]);
  });

  it('spends no duration the token file does not own', () => {
    // `duration-fast` is a token. `duration-150` and `duration-[130ms]` are
    // steps the scale does not have.
    expect(hits(/\b(duration|delay)-(\d|\[)/), 'name a motion token').toEqual([]);
  });

  it('uses no generic spinner, pulse, bounce, or ping utility', () => {
    expect(
      hits(/\banimate-(pulse|spin|bounce|ping)\b/),
      'pending-work indicators use their dedicated, motion-guarded component',
    ).toEqual([]);
  });

  it('opts every move into the no-preference query', () => {
    // `motion-safe:` IS that query. A bare transition utility runs for a
    // reader who asked for less motion.
    const found = [];
    for (const { file, text } of SOURCES) {
      text.split('\n').forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        for (const match of line.matchAll(/(?<![\w:-])(transition|duration|delay|ease|animate)-[\w[\]./-]+/g)) {
          const before = line.slice(0, match.index);
          if (/motion-safe:$/.test(before)) continue;
          found.push(`${file}:${index + 1} → ${match[0]}`);
        }
      });
    }
    expect(found, 'prefix it with motion-safe:').toEqual([]);
  });

  it('rounds to a pill only in a listed chip', () => {
    // Pill-shaped DECORATION is still rejected (§2.4), and a circular crop
    // is still a generic-template tell. A purposeful compact chip is not
    // decoration (issue #475): it is the shape of one short value with its
    // own remove control. So the shape is allowed in the files listed in
    // CHIP_FILES and nowhere else, and each listed file is held to the
    // chip's semantics below rather than to a ban on the shape.
    const found = hits(/\brounded-full\b/).filter((hit) => !CHIP_FILES.includes(hit.replace(/:\d+$/, '')));
    expect(found, 'a full round belongs to a listed chip; see docs/interface-guidelines.md, Chips').toEqual([]);
  });

  it('holds every listed chip to the chip contract', () => {
    for (const file of CHIP_FILES) {
      const source = SOURCES.find((entry) => entry.file === file);
      expect(source, `${file} exists`).toBeDefined();
      expect(chipProblems(source.text), file).toEqual([]);
      expect(fs.existsSync(path.join(SRC, file.replace(/\.jsx$/, '.test.jsx'))), `${file} has its own test`).toBe(true);
    }
  });

  it('knows a chip from a pill', () => {
    // The contract check above is only worth something if it can fail.
    const chip = `<li className="rounded-full"><span>Practice</span>
      <button type="button" aria-label={\`Remove \${value}\`} className="min-h-admin-control">×</button></li>`;
    expect(chipProblems(chip)).toEqual([]);
    expect(chipProblems('<span className="rounded-full">New</span>')).toEqual([
      'a chip carries its own remove button',
      'the remove button names the value it removes',
      'the remove button keeps the full control height',
    ]);
  });

  it('draws no shadow and no blurred panel', () => {
    expect(hits(/\b(shadow-(sm|md|lg|xl|2xl|inner)|backdrop-blur[\w-]*)\b/)).toEqual([]);
  });

  it('casts the admin floating-layer shadow inside the admin only', () => {
    expect(hits(/\bshadow-admin-float\b/).filter((hit) => !hit.startsWith('admin/'))).toEqual([]);
  });

  it('paints no gradient', () => {
    expect(hits(/\bbg-gradient-to-[a-z]+\b/)).toEqual([]);
  });
});

// Compact controls may transition paint, while content motion stays on
// transform/opacity. Dedicated files are checked rather than silently exempt.
const INTERACTION_STYLES = [
  'components/publicControls.css',
  'components/loadingState.css',
  'admin/components/adminControls.css',
  'admin/components/adminInteraction.css',
  'admin/components/adminLoading.css',
];

describe.each(INTERACTION_STYLES)('shared interaction motion: %s', (file) => {
  const filename = path.join(SRC, file);
  const stylesheet = postcss.parse(fs.readFileSync(filename, 'utf8'), { from: filename });
  const declarations = [];
  stylesheet.walkDecls((decl) => declarations.push(decl));

  it('opts movement and transitions into the motion preference', () => {
    expect(declarations.filter((decl) => (
      MOTION_PROPS.test(decl.prop) && decl.value !== 'none'
      && !motionAllowed(decl) && !motionReduced(decl)
    )).map(place)).toEqual([]);
    // Removing a transition is not sufficient: an active transform would
    // still jump immediately unless the transform itself is guarded.
    expect(declarations.filter((decl) => (
      ['transform', 'translate', 'scale', 'rotate'].includes(decl.prop)
      && decl.parent.selector?.includes(':active') && !motionAllowed(decl)
    )).map(place)).toEqual([]);
  });

  it('uses explicit properties and shared durations for control transitions', () => {
    const offenders = [];
    for (const decl of declarations) {
      if (decl.prop !== 'transition' && decl.prop !== 'transition-property') continue;
      for (const part of topLevelParts(decl.value)) {
        const property = part.split(/\s+/)[0];
        if (property === 'none') continue;
        if (!ANIMATABLE.has(property) && !(CONTROL_STYLES.has(file) && CONTROL_PAINT.has(property))) {
          offenders.push(place(decl));
        }
        if (decl.prop === 'transition' && !DURATION_TOKENS.some((token) => part.includes(token))) {
          offenders.push(place(decl));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps keyframes on compositor properties and inside the preference', () => {
    const offenders = [];
    stylesheet.walkAtRules('keyframes', (keyframes) => {
      if (!motionAllowed(keyframes)) offenders.push(keyframes.params);
      keyframes.walkDecls((decl) => {
        if (!ANIMATABLE.has(decl.prop)) offenders.push(place(decl));
      });
    });
    expect(offenders).toEqual([]);
  });

  it('permits loops only on named pending-work indicators', () => {
    const offenders = [];
    for (const decl of declarations) {
      if (!/^animation(?:-|$)/.test(decl.prop) || !decl.value.includes('infinite')) continue;
      if (!pendingLoop(decl)) offenders.push(place(decl));
    }
    expect(offenders, 'ambient loops are not pending feedback').toEqual([]);
  });

  it('keeps press movement off unavailable and pending controls', () => {
    if (!CONTROL_STYLES.has(file)) return;
    const offenders = [];
    stylesheet.walkRules((rule) => {
      if (!rule.selector.includes(':active')) return;
      for (const selector of rule.selector.split(',')) {
        if (![":not(:disabled)", ":not([aria-disabled='true'])", ":not([aria-busy='true'])"].every((guard) => selector.includes(guard))) {
          offenders.push(selector.trim());
        }
      }
    });
    expect(offenders).toEqual([]);
  });
});
