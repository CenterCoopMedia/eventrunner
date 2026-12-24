// Live updates dashboard card (issue #28):
// renders the admin-authored `live_updates` feed. Feature-gated by the
// caller (config/features.liveUpdates) — this component only knows how to
// render whatever rows it is handed.
//
// A ruled feed, not a card (design brief §2.1, §5.1): SectionHead opens the
// boundary the way it does everywhere else on the site, each entry is a
// hairline-separated row, and the posted-at timestamp sits in the mono
// face. "Pinned" is the small ruled rectangle DirectoryTag/SessionFormat
// established (issue #113) — never a pill, never a colored badge — and it
// sits beside the timestamp, never above it.
//
// Issue #200 adds three things:
//   - A category, as a second tag beside the timestamp.
//   - The audience, as a tag in words ("For speakers", "For attendees") on
//     a row that is not for everyone, so a reader knows the row is not
//     public. The card shows what it is handed: firestore.rules decide
//     which rows reach it (lib/liveUpdatesSource.js).
//   - The event's key dates, from config/event.milestones (the dates the
//     event settings page edits), in date order and then name order, as a
//     Timeline after the feed. They render when the feed is empty; the card
//     renders nothing only when both are empty. They do not wait for the
//     feed: they are config, already on the page.
import { lazy, Suspense, useLayoutEffect, useState } from 'react';
import SectionHead from './editorial/SectionHead.jsx';
import BriefLiveUpdates from './BriefLiveUpdates.jsx';
import Timeline from './editorial/Timeline.jsx';
import { useLiveUpdates } from '../hooks/useLiveUpdates.js';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { sortMilestones } from '../lib/milestones.js';
import { isCalendarDate } from '../lib/eventTime.js';

// useLiveUpdates loads this module before it listens, so it is in memory
// by the time a row arrives.
const LiveUpdatesFeed = lazy(() => import('./LiveUpdatesFeed.jsx'));

// A key date is a calendar date, not an instant, so it is formatted as the
// wall date it is, in UTC, where no zone can move it to the day before. The
// year is always stated: key dates can run into the next year, and
// "Saturday, February 1" alone does not say which one.
const KEY_DATE_PARTS = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' };

function keyDateLabel(date, language) {
  return isCalendarDate(date)
    ? new Intl.DateTimeFormat(language === 'es' ? 'es-US' : 'en-US', KEY_DATE_PARTS).format(new Date(`${date}T00:00:00Z`)) : date;
}

function KeyDates({ milestones }) {
  const { text, language } = usePublicLanguage();
  // Two milestones may share a date and a name, so the index keeps keys apart.
  const entries = milestones.map((milestone, index) => ({
    id: `${index}-${milestone.date}`,
    title: milestone.label,
    date: milestone.date,
    dateLabel: keyDateLabel(milestone.date, language),
  }));
  return (
    <section aria-labelledby="key-dates-title">
      <SectionHead level={2} id="key-dates-title" title={text('Key dates', 'Fechas clave')} />
      <Timeline entries={entries} level={3} className="mt-sm" />
    </section>
  );
}

/** Beside the feed in its Suspense boundary, so it runs when the feed is drawn. */
function Drawn({ onDrawn }) {
  useLayoutEffect(() => onDrawn(true), [onDrawn]);
  return null;
}

/**
 * `onWaitingChange` says whether the card still waits for the first rows, or for the feed that draws them.
 * `brief` shows the first update in a fixed height, for a page that is drawn before the rows arrive.
 */
export default function LiveUpdatesCard({ onWaitingChange, brief = false }) {
  const { updates, loading, failed } = useLiveUpdates();
  const { eventConfig } = useEventConfig();
  const keyDates = sortMilestones(eventConfig?.milestones);
  const showFeed = !loading && updates.length > 0;
  const [feedDrawn, setFeedDrawn] = useState(false);
  const waiting = loading || (showFeed && !feedDrawn);
  useLayoutEffect(() => {
    onWaitingChange?.(waiting);
  }, [onWaitingChange, waiting]);

  if (!brief && !showFeed && keyDates.length === 0) return null;
  if (!brief && !showFeed) return <KeyDates milestones={keyDates} />;

  const feed = brief ? <BriefLiveUpdates updates={updates} loading={loading} failed={failed} /> : (
    <Suspense fallback={null}>
      <LiveUpdatesFeed updates={updates} />
      <Drawn onDrawn={setFeedDrawn} />
    </Suspense>
  );

  if (keyDates.length === 0) return feed;
  return (
    <div className="flex flex-col gap-lg">
      {feed}
      <KeyDates milestones={keyDates} />
    </div>
  );
}
