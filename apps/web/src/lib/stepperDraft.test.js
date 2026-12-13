import { beforeEach, describe, expect, it } from 'vitest';
import { applyDraft, draftEntries, readStepperDraft, writeStepperDraft } from './stepperDraft.js';
import { clearStepperDrafts } from './stepperDraftAccount.js';

const accepts = (_key, value) => typeof value === 'string';

beforeEach(() => sessionStorage.clear());

describe('stepperDraft', () => {
  it('records only changed values, each with the saved value it replaced', () => {
    expect(draftEntries({ a: 'same', b: 'typed' }, { a: 'same', b: '' })).toEqual({ b: { value: 'typed', baseline: '' } });
  });

  it('treats a value that saves to the saved one as clean', () => {
    const trim = (_key, value) => value.trim();
    expect(draftEntries({ a: 'kept ' }, { a: 'kept' }, trim)).toEqual({});
  });

  it('restores an entry only while the server still holds its baseline and the shape is accepted', () => {
    const entries = {
      a: { value: 'typed', baseline: 'old' },
      b: { value: 'stale', baseline: 'older' },
      c: { value: 42, baseline: '' },
    };
    expect(applyDraft({ a: 'old', b: 'newer', c: '' }, entries, accepts)).toEqual({ a: 'typed', b: 'newer', c: '' });
  });

  it('removes a draft written with no entries', () => {
    writeStepperDraft('flow', 'u1', { a: { value: 'x', baseline: '' } });
    expect(readStepperDraft('flow', 'u1')).toEqual({ a: { value: 'x', baseline: '' } });
    writeStepperDraft('flow', 'u1', {});
    expect(sessionStorage.length).toBe(0);
  });

  it('clears other accounts’ drafts, or every draft with no account', () => {
    const entries = { a: { value: 'x', baseline: '' } };
    writeStepperDraft('flow', 'u1', entries);
    writeStepperDraft('flow', 'u2', entries);
    sessionStorage.setItem('unrelated', 'kept');
    clearStepperDrafts('u1');
    expect(readStepperDraft('flow', 'u1')).toEqual(entries);
    expect(readStepperDraft('flow', 'u2')).toEqual({});
    clearStepperDrafts();
    expect(readStepperDraft('flow', 'u1')).toEqual({});
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
  });

  it('reads an unreadable copy as no draft', () => {
    writeStepperDraft('flow', 'u1', { a: { value: 'x', baseline: '' } });
    sessionStorage.setItem(Object.keys(sessionStorage)[0], '{broken');
    expect(readStepperDraft('flow', 'u1')).toEqual({});
  });
});
