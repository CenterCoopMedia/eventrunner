#!/usr/bin/env node
// Vendors two Winkfold avatar packs (MIT, @winkfold/avatars) into the web
// app as plain data and one stylesheet, so a site draws them locally with no
// runtime package and no hosted avatar API.
//
//   npm pack @winkfold/avatars@<version> && tar xzf winkfold-avatars-*.tgz
//   node scripts/vendor-winkfold-avatars.mjs <extracted package dir>
//
// The pack files are read as JSON text, never imported, so no package code
// runs. Each art body has its colour placeholders turned into data
// attributes that the stylesheet paints from the site's theme tokens. A face
// whose keyframes move anything but transform or opacity is left out: the
// motion contract (apps/web/src/lib/motionContract.test.js) allows nothing
// else. Bloom is left out whole: it paints with gradients and filters, and
// the design system paints flat.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const PACKS = Object.freeze({ blocks: 'BLOCKS_AVATARS', doodles: 'DOODLES_AVATARS' });
// Friendly faces only (Joe, Dec. 10, 2026): smiling or neutral. A frowning,
// grimacing, angry, crying or distressed face, or one with heavy brows, is
// left out. A face the packs add later stays out until someone reviews it
// and names it here.
const FRIENDLY = Object.freeze(new Set([
  'blocks/bright-eyed', 'blocks/tall-deadpan', 'blocks/manic-glee', 'blocks/zen-bliss', 'blocks/shy-glance',
  'blocks/wink-swagger', 'blocks/snooze-drift', 'blocks/cheeky-bleb', 'blocks/ecstatic-pop',
  'doodles/sparkling', 'doodles/starry-grin', 'doodles/smirking', 'doodles/blissful', 'doodles/beaming',
  'doodles/laughing-tear', 'doodles/sunglasses', 'doodles/heart-eyes',
]));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'apps/web/src/components/editorial/avatarArt');
const MOTION = "[data-theme-options~='avatar-motion']";
// The art's own fixed colours (the blocks' eyes), painted from the theme
// too, so the shipped data carries no colour literal at all.
const FIXED_PAINT = Object.freeze({ '1F1F1F': 'dark', FAFAFA: 'light' });

const source = process.argv[2];
if (!source) {
  console.error('usage: vendor-winkfold-avatars.mjs <extracted @winkfold/avatars package dir>');
  process.exit(64);
}
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
if (manifest.name !== '@winkfold/avatars' || manifest.license !== 'MIT') {
  throw new Error(`expected the MIT @winkfold/avatars package, got ${manifest.name} (${manifest.license})`);
}

function readPack(pack, exportName) {
  const text = fs.readFileSync(path.join(source, 'dist/generated', `${pack}.js`), 'utf8');
  const match = text.match(new RegExp(`^export const ${exportName} = (\\[[\\s\\S]*\\]);?\\s*$`, 'm'));
  if (!match) throw new Error(`${pack}: not a plain data export`);
  return JSON.parse(match[1]);
}

function compositorOnly(keyframes) {
  let ok = true;
  postcss.parse(keyframes).walkAtRules(/keyframes$/, (rule) => rule.walkDecls((decl) => {
    if (!['transform', 'opacity'].includes(decl.prop)) ok = false;
  }));
  return ok;
}

/** The art body with every colour slot named by a data attribute. */
function paintable(item) {
  const blob = item.blobPath ? `<path data-avatar-paint="ground" d="${item.blobPath}"/>` : '';
  const body = item.body
    .replaceAll('__BLOB__', blob)
    .replaceAll('__RX__', '0')
    .replace(/\b(fill|stroke)="__BG__"/g, 'data-avatar-$1="ground"')
    .replace(/\b(fill|stroke)="__INK__"/g, 'data-avatar-$1="ink"')
    .replaceAll('data-avatar-fill="ground"', 'data-avatar-paint="ground"')
    .replaceAll('data-avatar-fill="ink"', 'data-avatar-paint="ink"')
    .replace(/\b(fill|stroke)="(#[0-9A-Fa-f]{3,8})"/g, (whole, attribute, hex) => {
      const slot = FIXED_PAINT[hex.slice(1).toUpperCase()];
      if (!slot) throw new Error(`${item.id}: fixed colour ${hex} has no theme slot`);
      return `data-avatar-${attribute === 'fill' ? 'paint' : 'stroke'}="${slot}"`;
    });
  const left = body.match(/__[A-Z_]+__/);
  if (left) throw new Error(`${item.id}: unhandled placeholder ${left[0]}`);
  if (/<script|<foreignObject|\son[a-z]+=|href=|<image|<style|url\(/i.test(body)) {
    throw new Error(`${item.id}: markup outside plain shapes`);
  }
  return body;
}

const css = postcss.root();
const motion = postcss.atRule({ name: 'media', params: '(prefers-reduced-motion: no-preference)' });
const keyframeNames = new Set();
const packs = {};
for (const [pack, exportName] of Object.entries(PACKS)) {
  packs[pack] = [];
  for (const item of readPack(pack, exportName)) {
    if (!FRIENDLY.has(item.id) || !compositorOnly(item.keyframes ?? '')) continue;
    const scope = `.avatar-art[data-art='${item.id}']`;
    if (item.baseRules) css.append(postcss.parse(item.baseRules.replaceAll('{R}', scope)));
    if (item.animRules) motion.append(postcss.parse(item.animRules.replaceAll('{S}', `${MOTION} ${scope}`)));
    postcss.parse(item.keyframes ?? '').walkAtRules(/keyframes$/, (rule) => {
      if (keyframeNames.has(rule.params)) throw new Error(`${item.id}: keyframes ${rule.params} named twice`);
      keyframeNames.add(rule.params);
      motion.append(rule.clone());
    });
    packs[pack].push({ id: item.id, viewBox: item.viewBox, markup: paintable(item) });
  }
}
css.append(motion);

const header = (comment) => `${comment} Generated by scripts/vendor-winkfold-avatars.mjs from @winkfold/avatars ${manifest.version}.\n`
  + `${comment} MIT licensed; see LICENSE in this folder. Do not edit by hand.\n`;
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(
  path.join(OUT, 'packs.js'),
  `${header('//')}export const AVATAR_PACKS = Object.freeze(${JSON.stringify(packs, null, 2)});\n`,
);
const formatted = css.toString().replace(/}(?!\n)/g, '}\n');
fs.writeFileSync(path.join(OUT, 'avatarArt.css'), `${header('/*').replace(/\n(?=.)/g, ' */\n').replace(/\n$/, ' */\n')}${formatted}`);
const kept = new Set(Object.values(packs).flat().map((item) => item.id));
const missing = [...FRIENDLY].filter((id) => !kept.has(id));
if (missing.length) throw new Error(`friendly faces not vendored: ${missing.join(', ')}`);
console.log(Object.entries(packs).map(([pack, items]) => `${pack}: ${items.length}`).join(', '));
