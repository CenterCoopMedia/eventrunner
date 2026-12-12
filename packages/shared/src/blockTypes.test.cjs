'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BLOCK_TYPES, BLOCK_TYPE_IDS, FIELD_TYPES, isKnownBlockType, blockTypeFor, blockTypeLabel,
} = require('./blockTypes.cjs');

const TYPE_IDS = [
  'text', 'richtext', 'image', 'cta', 'stat', 'fact', 'quote', 'list_item', 'faq_item', 'link_group',
  'gallery', 'sponsor_package', 'map', 'timeline', 'latest_updates', 'banner',
];

test('registry ships exactly the supported block types', () => {
  assert.deepEqual(Object.keys(BLOCK_TYPES).sort(), [...TYPE_IDS].sort());
});

test('every block type is a well-formed contract', () => {
  for (const [key, def] of Object.entries(BLOCK_TYPES)) {
    assert.equal(def.id, key, `${key}: id must match its registry key`);
    assert.equal(typeof def.label, 'string');
    assert.ok(def.label.length > 0);
    assert.equal(typeof def.description, 'string');
    assert.ok(Array.isArray(def.fields), `${key}: needs a field list`);
    const fieldIds = def.fields.map((f) => f.id);
    assert.equal(new Set(fieldIds).size, fieldIds.length, `${key}: duplicate field ids`);
    for (const f of def.fields) {
      assert.equal(typeof f.id, 'string');
      assert.ok(FIELD_TYPES.includes(f.type), `${key}.${f.id}: bad field type ${f.type}`);
      assert.equal(typeof f.required, 'boolean');
    }
    if (key === 'timeline') assert.deepEqual(def.fields, []);
    else assert.ok(def.fields.some((f) => f.required), `${key}: at least one required field`);
  }
});

test('registry is deeply frozen — validators can rely on it never mutating', () => {
  assert.ok(Object.isFrozen(BLOCK_TYPES));
  assert.ok(Object.isFrozen(BLOCK_TYPES.text));
  assert.ok(Object.isFrozen(BLOCK_TYPES.text.fields));
  assert.ok(Object.isFrozen(BLOCK_TYPES.text.fields[0]));
  assert.throws(() => {
    BLOCK_TYPES.text.label = 'hacked';
  }, TypeError);
});

test('isKnownBlockType: known ids only, never prototype names or non-strings', () => {
  for (const id of TYPE_IDS) assert.equal(isKnownBlockType(id), true);
  assert.equal(isKnownBlockType('hero'), false);
  assert.equal(isKnownBlockType('toString'), false);
  assert.equal(isKnownBlockType('constructor'), false);
  assert.equal(isKnownBlockType(''), false);
  assert.equal(isKnownBlockType(null), false);
  assert.equal(isKnownBlockType(undefined), false);
  assert.equal(isKnownBlockType(42), false);
});

test('BLOCK_TYPE_IDS is the registry order, and unknown ids resolve to null or their own text', () => {
  assert.deepEqual(BLOCK_TYPE_IDS, Object.keys(BLOCK_TYPES));
  assert.equal(blockTypeFor('stat'), BLOCK_TYPES.stat);
  assert.equal(blockTypeFor('toString'), null);
  assert.equal(blockTypeFor(undefined), null);
  assert.equal(blockTypeLabel('stat'), 'Number');
  assert.equal(blockTypeLabel('not-a-type'), 'not-a-type');
});
