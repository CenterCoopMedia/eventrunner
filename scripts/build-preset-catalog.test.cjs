'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const {
  buildPresetCatalog,
  catalogOutputs,
  PRESET_ORDER,
  APPEARANCE_TARGET,
  COPY_TARGET,
  DOC_TARGET,
} = require('./build-preset-catalog.cjs');
const { PRESETS, ADMIN_TOKEN_SET, THEME_MOTIF_SET_IDS } = require('shared/theme');
const { PRESET_REMAPS } = require('shared/presetRemaps');

/** What one style moves on its own, from the remaps output. */
const remapsOf = (presetId) => PRESET_REMAPS.presets[presetId] || {};
const sourceOf = (presetId) => JSON.parse(fs.readFileSync(
  require('node:path').join(__dirname, '..', 'design', 'tokens', 'presets', `${presetId}.json`), 'utf8',
));
/** What a choice moves, from the remaps output. */
const bodyOf = (presetId, group, choiceId) => remapsOf(presetId).options?.[group]?.[choiceId];

test('every committed output matches the design tokens it mirrors', () => {
  // The source of truth is design/tokens/. One read of it writes one file
  // per reader: the values that reach Cloud Functions, the first-paint
  // subset every visitor loads, the remaps only a path that resolves a
  // style at runtime loads, the words the theme editor puts on screen, and
  // the design prose a human reads. A stale mirror would let the browser and
  // the publish path resolve a style differently, or let the editor describe
  // a choice the catalog no longer offers. The list comes from the
  // generator, so a new output is checked as soon as it is written.
  const outputs = catalogOutputs(buildPresetCatalog());
  assert.ok(outputs.some(([file]) => file === APPEARANCE_TARGET));
  for (const [file, text] of outputs) {
    assert.equal(fs.readFileSync(file, 'utf8'), text, `${file} is stale — run node scripts/build-preset-catalog.cjs`);
  }
});

test('the first-paint subset agrees with the full catalog', () => {
  const { PRESET_APPEARANCE } = require('../packages/shared/src/presetAppearance.cjs');
  assert.deepEqual(Object.keys(PRESET_APPEARANCE), Object.keys(PRESETS));
  for (const [id, preset] of Object.entries(PRESETS)) {
    const defaults = Object.fromEntries(Object.entries(preset.options).map(([group, spec]) => [group, spec.default]));
    const { siteStyle, homeForm } = sourceOf(id);
    assert.deepEqual(PRESET_APPEARANCE[id], { shape: preset.shape, motifSet: preset.motifSet, optionDefaults: defaults, ...(siteStyle ? { siteStyle } : {}), ...(homeForm ? { homeForm } : {}) });
  }
});

test('the catalog carries every choice id and the remaps module carries every body', () => {
  // The split (2026-09-10 vocabulary expansion): the ids and defaults every
  // path needs sit in the catalog, and what a style and each of its choices
  // moves sits in the module only a runtime resolver loads. Neither may
  // name a style or a choice the other does not, or a pick would resolve to
  // an id with nothing behind it.
  assert.deepEqual(Object.keys(PRESET_REMAPS.presets), Object.keys(PRESETS));
  for (const [id, preset] of Object.entries(PRESETS)) {
    assert.deepEqual(Object.keys(remapsOf(id).options), Object.keys(preset.options), `${id} groups`);
    for (const [group, spec] of Object.entries(preset.options)) {
      const ids = spec.choices.map((choice) => choice.id).sort();
      assert.deepEqual(Object.keys(remapsOf(id).options[group]).sort(), ids, `${id}.${group}`);
      for (const choice of spec.choices) {
        assert.deepEqual(Object.keys(choice), ['id'], `${id}.${group}/${choice.id} carries its id only`);
      }
    }
  }
  // The component defaults cover every token some style or choice remaps,
  // and only those, so a style change resets exactly what a style can move.
  const remapped = new Set();
  const collect = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const [name, child] of Object.entries(value)) {
      if (name.startsWith('--')) remapped.add(name);
      collect(child);
    }
  };
  collect(PRESET_REMAPS.presets);
  assert.deepEqual(
    Object.keys(PRESET_REMAPS.componentDefaults).sort(),
    [...remapped].sort(),
  );
  // A colour's default is the alias the mode blocks write (#2080).
  assert.equal(PRESET_REMAPS.componentDefaults['--pull-quote-rule-rgb'], 'var(--rule-strong-rgb)');
});

test('the runtime catalog carries rendering values and no prose', () => {
  // Owner review 2026-08-27. `packages/shared` is packed into
  // functions/vendor and uploaded on every deploy, where a style's name and
  // the reason behind a curated choice cannot be read by anything. The
  // runtime catalog carries what renders; the words live beside the editor
  // that shows them, and the design notes live in the documentation
  // catalog.
  const prose = ['label', 'summary', 'bestFor', 'why', 'prompt'];
  const found = [];
  const walk = (value, trail) => {
    if (Array.isArray(value)) return value.forEach((inner) => walk(inner, trail));
    if (!value || typeof value !== 'object') return;
    for (const [key, inner] of Object.entries(value)) {
      if (prose.includes(key)) found.push(`${trail}.${key}`);
      walk(inner, `${trail}.${key}`);
    }
  };
  walk(PRESETS, 'PRESETS');
  walk(PRESET_REMAPS, 'PRESET_REMAPS');
  assert.deepEqual(found, []);

  // What it does carry is everything the resolver asks it for.
  for (const [id, preset] of Object.entries(PRESETS)) {
    assert.deepEqual(
      Object.keys(preset).sort(),
      ['fonts', 'id', 'motifSet', 'options', 'palette', 'shape'],
      `${id} carries what every path reads and nothing else`,
    );
  }

  // And the copy output carries a word for every id the runtime offers.
  const copy = fs.readFileSync(COPY_TARGET, 'utf8');
  for (const [id, preset] of Object.entries(PRESETS)) {
    assert.match(copy, new RegExp(`(^|\\W)'?${id}'?:`, 'm'), `${id} has copy`);
    for (const group of Object.keys(preset.options)) {
      assert.match(copy, new RegExp(`${group}:`), `${id}.${group} has copy`);
    }
  }
});

test('the documentation catalog names every style and marks the default choice', () => {
  const doc = fs.readFileSync(DOC_TARGET, 'utf8');
  assert.match(doc, /GENERATED FILE/);
  for (const id of PRESET_ORDER) {
    assert.ok(doc.includes(`\`data-theme="${id}"\``), `${id} is documented`);
  }
  // One "(default)" marker per option group across the whole catalog.
  const groups = Object.values(PRESETS).reduce(
    (total, preset) => total + Object.keys(preset.options).length,
    0,
  );
  assert.equal((doc.match(/\*\(default\)\*/g) ?? []).length, groups);
});

test('the mirror carries every preset, and carries no note key', () => {
  assert.deepEqual(Object.keys(PRESETS), [...PRESET_ORDER]);
  const noteKeys = [];
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    for (const [key, inner] of Object.entries(value)) {
      if (key.startsWith('$')) noteKeys.push(key);
      walk(inner);
    }
  };
  walk(PRESETS);
  walk(ADMIN_TOKEN_SET);
  assert.deepEqual(noteKeys, [], 'notes are for the JSON reader; the mirror carries data only');
});

test('every preset states the whole contract the brief §4 requires', () => {
  for (const [id, preset] of Object.entries(PRESETS)) {
    assert.equal(preset.id, id);

    // Two authored palettes, the same roles in both. "Dark mode is its own
    // palette. It is never light mode reversed" (brief §3.3).
    assert.deepEqual(
      Object.keys(preset.palette.light).sort(),
      Object.keys(preset.palette.dark).sort(),
      `${id} defines every role in both modes`,
    );
    for (const [role, light] of Object.entries(preset.palette.light)) {
      assert.notDeepEqual(
        light,
        preset.palette.dark[role],
        `${id} ${role}: the dark value is authored, never the light one reused`,
      );
    }
    // Grounds are tonal: no ground is pure white and no ground is pure
    // black, and the darkest ink is never pure black.
    for (const mode of ['light', 'dark']) {
      for (const role of ['surface', 'surfaceAlt', 'ink', 'inkMuted']) {
        const value = preset.palette[mode][role];
        assert.notDeepEqual(value, [255, 255, 255], `${id} ${mode} ${role} is not pure white`);
        assert.notDeepEqual(value, [0, 0, 0], `${id} ${mode} ${role} is not pure black`);
      }
    }

    // All four font roles (brief §3.2), a shape, and a motif default.
    assert.deepEqual(Object.keys(preset.fonts).sort(), ['body', 'data', 'heading', 'mono']);
    assert.ok(preset.shape.radius && preset.shape.texture && preset.shape.density, `${id} shape`);
    assert.ok(THEME_MOTIF_SET_IDS.includes(preset.motifSet), `${id} names a real motif set`);

    // "Every preset ships two or three heading faces, three nameplate
    // treatments, and two or three component style variants" (brief §4).
    assert.equal(preset.options.headingFace.choices.length >= 2, true, `${id} heading options`);
    assert.equal(preset.options.nameplate.choices.length, 3, `${id} nameplate treatments`);
    assert.equal(preset.options.component.choices.length >= 2, true, `${id} component variants`);

    for (const [group, spec] of Object.entries(preset.options)) {
      const ids = spec.choices.map((choice) => choice.id);
      assert.equal(new Set(ids).size, ids.length, `${id} ${group}: choice ids are unique`);
      assert.ok(ids.includes(spec.default), `${id} ${group}: the default is one of the choices`);
      for (const choice of spec.choices) {
        // A choice remaps tokens, or fonts, or both — never nothing.
        const body = bodyOf(id, group, choice.id);
        assert.ok(
          body && (body.tokens || body.fonts),
          `${id} ${group}/${choice.id} remaps something`,
        );
      }
    }
  }
});

test('the two illustrated styles ship their own set on; the other four ship none', () => {
  // Brief §3.8 binds both: "Field Guide ships with `botanical` on by
  // default. Atlas ships with `cartographic` on by default." The linework is
  // what makes those two styles observational and cartographic rather than
  // merely serif and merely sans, and the site renders a motif in three
  // slots only, so the §2.3 density cap holds without turning the set off.
  assert.equal(PRESETS['field-guide'].motifSet, 'botanical');
  assert.equal(PRESETS.atlas.motifSet, 'cartographic');
  for (const id of ['broadsheet', 'newsroom', 'zine', 'civic']) {
    assert.equal(PRESETS[id].motifSet, 'none', `${id} ships motifs off`);
  }
});

test('a texture is opted into by name; only Zine and Sketchbook opt in', () => {
  // Nothing paints a texture it did not ask for: the CSS gate requires
  // [data-texture='paper'] explicitly (apps/web/src/index.css), so a style
  // that names nothing renders flat and a first paint cannot leak a dot
  // pattern. Zine names `paper` for its copier grain; Sketchbook names it
  // for the warm paper ground of #2055.
  const paper = ['zine', 'sketchbook'];
  for (const id of paper) assert.equal(PRESETS[id].shape.texture, 'paper', `${id} ships paper`);
  for (const id of Object.keys(PRESETS)) {
    if (paper.includes(id)) continue;
    assert.equal(PRESETS[id].shape.texture, 'flat', `${id} ships flat`);
  }
});

test('Zine reads long-form prose in a text face, and keeps the mono for values', () => {
  // Owner review 2026-08-27. A mono body is a poor face for a rich-text
  // page or a session description. The typewriter stays where a reader
  // compares or copies a value.
  assert.equal(PRESETS.zine.fonts.body, 'sans-humanist');
  assert.equal(PRESETS.zine.fonts.data, 'fragment-mono');
  assert.equal(PRESETS.zine.fonts.mono, 'fragment-mono');
});

test('the stamp is Zine only, and Zine ships the flat-block variant beside it', () => {
  // Brief §2.4 exception two: the offset layer ships in the Zine preset
  // only, and no client override may bring it to another preset.
  const stamped = Object.entries(remapsOf('zine').options.component).map(([id, body]) => ({ id, ...body }));
  assert.ok(stamped.some((choice) => choice.tokens['--session-card-stamp-offset'] !== '0'));
  assert.ok(stamped.some((choice) => choice.tokens['--session-card-stamp-offset'] === '0'));
  // The choice that draws the layer tints it. Zine spends the accent at full
  // strength twice a page (visual story, Zine), and a stamp prints on every
  // row, so a full-strength layer would spend the rare accent twenty times
  // and read as the coloured card edge §2.4 rejects.
  const drawn = stamped.filter((choice) => choice.tokens['--session-card-stamp-offset'] !== '0');
  for (const choice of drawn) {
    const alpha = Number(choice.tokens['--session-card-stamp-alpha']);
    assert.ok(alpha > 0 && alpha < 1, `${choice.id} tints the stamp rather than printing it at full ink`);
  }
  for (const id of Object.keys(PRESETS)) {
    if (id === 'zine') continue;
    const remaps = [
      ...Object.keys(remapsOf(id).tokens || {}),
      ...Object.values(remapsOf(id).options).flatMap(
        (group) => Object.values(group).flatMap((choice) => Object.keys(choice.tokens || {})),
      ),
    ];
    assert.equal(
      remaps.includes('--session-card-stamp-offset'),
      false,
      `${id} never touches the stamp`,
    );
    assert.equal(
      remaps.includes('--session-card-stamp-alpha'),
      false,
      `${id} never touches the stamp`,
    );
  }
});

test('a quote choice that draws the inline marks does not say it draws none', () => {
  // The inline pair of quotation marks (--pull-quote-quotes-display) arrived
  // after the copy for the side-rule and column-rule choices was written,
  // and that copy still said "no mark" (adversarial review, 2026-09-24).
  // The copy output is generated from the same JSON, so the check reads it
  // through the catalog's own two outputs.
  const { PRESET_COPY } = require('../apps/web/src/admin/presetCopy.js');
  for (const [presetId, preset] of Object.entries(PRESET_REMAPS.presets)) {
    for (const [choiceId, body] of Object.entries(preset.options.quote ?? {})) {
      if (body.tokens?.['--pull-quote-quotes-display'] !== 'inline') continue;
      const why = PRESET_COPY[presetId].options.quote.choices[choiceId].why;
      assert.doesNotMatch(why, /no mark/iu, `${presetId} ${choiceId}: "${why}"`);
    }
  }
});
