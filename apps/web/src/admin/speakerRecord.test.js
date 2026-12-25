import { describe, expect, it } from 'vitest';
import { changedFieldsOf, pendingFieldsOf, speakerAccountNote, speakerRecordState, speakerStatusOptions } from './speakerRecord.js';

const OPTIONS = [{ value: 'draft' }, { value: 'approved' }, { value: 'removed' }];
const values = (options) => options.map((option) => option.value);

describe('speaker status choices', () => {
  it('offers a removed speaker only Draft and Removed', () => {
    expect(values(speakerStatusOptions(OPTIONS, 'removed'))).toEqual(['draft', 'removed']);
  });

  it('keeps Draft for an unpublished linked speaker, as the server stores Draft as accepted', () => {
    expect(values(speakerStatusOptions(OPTIONS, 'accepted'))).toEqual(['draft', 'approved', 'removed']);
  });

  it('offers a draft, an unstored status and a new speaker every choice', () => {
    expect(values(speakerStatusOptions(OPTIONS, 'draft'))).toEqual(['draft', 'approved', 'removed']);
    expect(values(speakerStatusOptions(OPTIONS, null))).toEqual(['draft', 'approved', 'removed']);
    expect(values(speakerStatusOptions(OPTIONS, undefined))).toEqual(['draft', 'approved', 'removed']);
  });
});

describe('speaker record words', () => {
  it('reads pending edits and the three record states', () => {
    expect(pendingFieldsOf({ pendingEdits: { bio: 'x' } })).toEqual(['bio']);
    expect(pendingFieldsOf({})).toEqual([]);
    expect(speakerRecordState(null)).toBeNull();
    expect(speakerRecordState({ status: 'approved', pendingEdits: { bio: 'x' } }))
      .toEqual(speakerRecordState({ status: 'approved', pendingEdits: { headshotPath: 'y' } }));
    expect(speakerRecordState({ status: 'approved' })).not.toEqual(speakerRecordState({ status: 'draft' }));
  });
});

describe('changedFieldsOf', () => {
  it('leaves out a queued field that has the value the profile has', () => {
    const speaker = { firstName: 'Rae', bio: 'Old.', headshotPath: null, socialHandles: { Website: 'a', Mastodon: 'b' } };
    expect(changedFieldsOf({ ...speaker, pendingEdits: { firstName: 'Rae', bio: '', headshotPath: '', pronouns: '', socialHandles: { Mastodon: 'b', Website: 'a' } } })).toEqual(['bio']);
    expect(changedFieldsOf({ ...speaker, pendingEdits: { socialHandles: {} } })).toEqual(['socialHandles']);
    expect(changedFieldsOf(speaker)).toEqual([]);
  });
});

describe('speakerAccountNote', () => {
  const speaker = { id: 'a', status: 'approved', email: 'rae@example.org', uid: null };
  it('names what staff can do for an accepted or approved speaker with no account', () => {
    expect(speakerAccountNote(speaker, [speaker])).toMatch(/Select Remind/);
    expect(speakerAccountNote({ ...speaker, email: null }, [])).toMatch(/Add their email address/);
    expect(speakerAccountNote(speaker, [speaker, { id: 'b', status: 'draft', email: 'RAE@example.org' }])).toMatch(/same email address/);
  });
  it('is silent for a linked, draft, invited or removed speaker', () => {
    expect(speakerAccountNote({ ...speaker, uid: 'u1' })).toBeNull();
    for (const status of ['draft', 'invited', 'removed']) expect(speakerAccountNote({ ...speaker, status })).toBeNull();
  });
});
