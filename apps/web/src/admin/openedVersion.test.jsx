import { expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { recordSeen } from './recordSeen.js';
import { useOpenedVersion } from './openedVersion.js';

const at = (ms) => ({ toMillis: () => ms });
const row = (stamp, revision, basedOnRevision = revision) => ({
  draft: { updatedAt: at(stamp), basedOnRevision }, live: revision === null ? null : { revision },
});

function openEditor(first) {
  const hook = renderHook(({ shown }) => useOpenedVersion(shown), { initialProps: { shown: first } });
  if (first) act(() => hook.result.current.open(first));
  return {
    version: () => hook.result.current,
    seen: () => hook.result.current.seen,
    arrives: (shown) => hook.rerender({ shown }),
  };
}

it('keeps the opened version when another person saves, publishes or removes the live copy', () => {
  const first = row(1000, 1);
  for (const theirs of [row(2000, 1), row(1000, 2), { draft: first.draft, live: null }]) {
    const editor = openEditor(first);
    editor.arrives(theirs);
    expect(editor.seen()).toEqual(recordSeen(first));
  }
});

it('follows this editor’s own save, before or after the listener reports it', () => {
  const saved = row(2000, 1);
  const early = openEditor(row(1000, 1));
  early.arrives(saved);
  act(() => early.version().saved(2000));
  expect(early.seen()).toEqual(recordSeen(saved));

  const late = openEditor(row(1000, 1));
  act(() => late.version().saved(2000));
  late.arrives(saved);
  expect(late.seen()).toEqual(recordSeen(saved));
});

it('follows a new record from its first save', () => {
  const editor = openEditor(null);
  act(() => editor.version().saved(1000));
  editor.arrives(row(1000, null));
  expect(editor.seen()).toEqual(recordSeen(row(1000, null)));
  act(() => editor.version().published());
  editor.arrives(row(1000, 1));
  expect(editor.seen()).toEqual(recordSeen(row(1000, 1)));
});

it('follows a new record whose live copy is reported before its draft', () => {
  const editor = openEditor(null);
  act(() => editor.version().saved(1000));
  act(() => editor.version().published());
  editor.arrives({ draft: null, live: { revision: 1 } });
  editor.arrives(row(1000, 1));
  expect(editor.seen()).toEqual(recordSeen(row(1000, 1)));
  // Another person's edit still counts after such a report.
  editor.arrives(row(2000, 1));
  expect(editor.seen()).toBeUndefined();
});

it('follows its own publish and not a second one', () => {
  const first = row(1000, 1);
  const editor = openEditor(first);
  act(() => editor.version().published());
  editor.arrives(row(1000, 2));
  expect(editor.seen()).toEqual(recordSeen(row(1000, 2)));
  editor.arrives(row(1000, 3));
  expect(editor.seen()).toEqual(recordSeen(first));

  // The listener may report only the last of two publishes.
  const skipped = openEditor(first);
  act(() => skipped.version().published());
  skipped.arrives(row(1000, 3));
  expect(skipped.seen()).toEqual(recordSeen(first));
});

it('does not hide another person’s edit behind a later save of its own', () => {
  const first = row(1000, 1);
  const editor = openEditor(first);
  editor.arrives(row(2000, 1));
  act(() => editor.version().saved(3000));
  editor.arrives(row(3000, 1));
  expect(editor.seen()).toEqual(recordSeen(first));
});

it('takes the stored version as read once a refusal has described it', () => {
  const theirs = row(2000, 1);
  const editor = openEditor(row(1000, 1));
  editor.arrives(theirs);
  act(() => editor.version().refused());
  expect(editor.seen()).toEqual(recordSeen(theirs));
});
