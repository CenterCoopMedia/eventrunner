import { useCallback, useEffect, useRef, useState } from 'react';
import { toMillis } from './publishRunWords.js';
import { recordSeen } from './recordSeen.js';

const contentVersion = (row) => ({
  seen: recordSeen(row), stamp: toMillis(row.draft?.updatedAt), live: row.live?.revision ?? null,
});

/** True when every version the listener reported came from this editor. */
function onlyOwn(opened, earlier, now) {
  const versions = [...earlier, now];
  // The live and draft listeners answer apart, so an earlier report without a
  // draft is half a record and says nothing about who saved.
  if (!opened.stamps.includes(now.stamp)
    || earlier.some(({ stamp }) => stamp !== null && !opened.stamps.includes(stamp))) return false;
  const others = new Set(versions.map(({ live }) => live).filter((live) => live !== opened.live));
  // A publish adds one to the revision, so a skipped number is someone else's.
  return others.size <= opened.publishes
    && (opened.live === null || [...others].every((live) => live !== null && live <= opened.live + opened.publishes));
}

/**
 * The version of its record an editor may delete (#2265). An editor keeps
 * the form it opened, or an edited field of it, while its listener reports
 * newer versions, so a delete sends the version it opened and not the
 * listener's row. This editor's own saves and publishes move that version.
 * A change by anyone else does not: the server refuses the delete and says
 * what is stored now, and `refused` then takes that version as read.
 *
 * Call `open(row)` where the form is filled from a row, `saved(savedAt)` and
 * `published()` after this editor's own writes.
 *
 * @param {object|null|undefined} row the record as the listener has it now
 * @param {(row: object) => { seen: unknown, stamp: number|null, live: number|null }} [versionOf]
 */
export function useOpenedVersion(row, versionOf = contentVersion) {
  const [opened, setOpened] = useState(null);
  const latest = useRef(row);
  const reported = useRef([]);
  useEffect(() => {
    latest.current = row;
    if (row) reported.current.push(versionOf(row));
  }, [row, versionOf]);

  const open = useCallback((shown) => {
    if (!shown) return;
    const { seen, stamp, live } = versionOf(shown);
    reported.current = [];
    setOpened({ seen, stamps: [stamp], live, publishes: 0 });
  }, [versionOf]);
  const saved = useCallback((savedAt) => {
    // A create has opened nothing: its own save is the first version.
    setOpened((current) => {
      const { stamps, ...rest } = current ?? { seen: undefined, stamps: [], live: null, publishes: 0 };
      return { ...rest, stamps: [...stamps, savedAt] };
    });
  }, []);
  const published = useCallback(() => {
    setOpened((current) => (current ? { ...current, publishes: current.publishes + 1 } : current));
  }, []);
  const refused = useCallback(() => open(latest.current), [open]);

  let seen = opened?.seen;
  if (opened && row) {
    const now = versionOf(row);
    if (onlyOwn(opened, reported.current, now)) seen = now.seen;
  }
  return { seen, open, saved, published, refused };
}
