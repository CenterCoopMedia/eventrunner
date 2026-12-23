import { describe, expect, it } from 'vitest';
import { BLOCK_TYPES } from 'shared/blockTypes';
import * as blockTypesCjs from '../../../../functions/src/cms/blockTypes.cjs';
import {
  FIELD_HINTS,
  STAT_CONTRACT_HINTS,
  destinationNote,
} from './contentFieldHints.js';

describe('content field hints', () => {
  // The stat contract (design brief §2.1.1) is enforced on write, so the
  // editor must ask for exactly the parts the server demands: no silent
  // extra prompt, and no part the operator is never told about.
  it('prompts for exactly the stat parts the server enforces', () => {
    const enforced = Object.keys((blockTypesCjs.default ?? blockTypesCjs).internals.STAT_CONTRACT);
    expect(Object.keys(STAT_CONTRACT_HINTS).sort()).toEqual([...enforced].sort());
    for (const id of enforced) {
      expect(BLOCK_TYPES.stat.fields.find((field) => field.id === id)?.required, id).toBe(true);
    }
  });

  it('has a hint only for a field the block type has', () => {
    for (const [id, hints] of Object.entries(FIELD_HINTS)) {
      const fields = BLOCK_TYPES[id].fields.map((field) => field.id);
      for (const key of Object.keys(hints)) expect(fields, `${id}.${key}`).toContain(key);
    }
  });

  it('says what a destination without its scheme is saved as', () => {
    expect(destinationNote('example.org')).toBe('Saves as https://example.org/');
    expect(destinationNote('/travel')).toBe('');
  });
});
