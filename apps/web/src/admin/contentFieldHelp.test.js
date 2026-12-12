import { describe, expect, it } from 'vitest';
import { BLOCK_TYPES, BLOCK_TYPE_IDS } from 'shared/blockTypes';
import * as blockTypesCjs from '../../../../functions/src/cms/blockTypes.cjs';
import { valueFieldsOf } from './contentDoc.js';
import {
  FACT_HINTS,
  SPONSOR_PACKAGE_HINTS,
  STAT_CONTRACT_HINTS,
  contentFieldHelp,
} from './contentFieldHelp.js';

describe('content field tooltip coverage', () => {
  it('gives every editable field of every block type nonempty help', () => {
    for (const type of BLOCK_TYPE_IDS) {
      for (const field of valueFieldsOf(type)) {
        const help = contentFieldHelp(type, field.id);
        expect(help?.text ?? help, `${type}.${field.id}`).toEqual(expect.stringMatching(/\S/));
      }
    }
  });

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

  it('writes a hint only for a field the block type has', () => {
    for (const [id, hints] of [['fact', FACT_HINTS], ['sponsor_package', SPONSOR_PACKAGE_HINTS]]) {
      const fields = BLOCK_TYPES[id].fields.map((field) => field.id);
      for (const key of Object.keys(hints)) expect(fields, `${id}.${key}`).toContain(key);
    }
  });
});
