// The home page's lifecycle-aware clock (M7, "Add a countdown and a
// lifecycle aware home lead"): the static identity frame the splash screen
// row stood in for now carries the event's own clock instead of an
// animated intro.
//
// IT IS ONE CELL OF THE SUMMARY ROW (2026-09-10 vocabulary expansion). It
// draws its own section boundary and its own head, so the row hands it a
// track and nothing else, and `countdownDraws` below is how the row knows
// whether to give it one at all.
//
// `getEventPhase` (shared/config) is the one place that decides where the
// event stands, so this reads it rather than re-deriving a boolean from
// the days array — the site and the lifecycle clock can never disagree.
// Three renderings, driven by the same phase every other lifecycle surface
// reads:
//
//   before in_progress   count down to the deadline the organizer set, and
//                        once it passes to the event's own start instant.
//   in_progress           stop counting; state that the event is running.
//   ended or archived     state the stated post event line.
//
// Counting is an ALLOWLIST of the phases before the event starts — draft,
// and any phase this file does not yet know about, render nothing rather
// than a countdown — because a denylist of the phases that stop counting
// would count down on a draft event nobody has announced yet.
//
// The figures sit in the mono face with tabular figures (interface
// guidelines, Typography), the same contract StatBlock's legacy shape
// uses. Ticking is a once-per-second text update, never a transform or an
// opacity animation, so it needs no `prefers-reduced-motion` guard — CSS
// motion durations already collapse under that media query (index.css),
// and there is no motion here to begin with.
//
// The running line also polls the phase, at a much lower frequency: nothing
// else re-renders this component while the event is in progress (the event
// config does not change on its own), so without its own low-frequency
// check the running line would sit there forever after the last day ends,
// only correcting itself on the reader's next page load.
//
// draft polls the same way, for the same reason: `getEventPhase` reads
// `announcedAt` first (packages/shared/src/config/lifecycle.cjs) and stays
// draft until the clock reaches it, so a reader who opens the page before
// that moment would otherwise see nothing here forever — the lead only
// ever appears on its next page load, past the moment it was supposed to
// appear on its own. There is nothing to poll toward when `announcedAt` is
// unset or unparseable — that boundary never arrives on the clock alone,
// only by an operator's own edit, which already re-renders this component
// through a changed `eventConfig` prop.
import { useEffect, useId, useState } from 'react';
import { getEventPhase } from 'shared/config/lifecycle';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import { countdownParts, openDeadline, resolveEventStart } from '../lib/eventTime.js';

// The same "YYYY-MM-DDTHH:MM" shape getEventPhase's own toMinuteIso
// requires of announcedAt, so this agrees with the lifecycle clock about
// what counts as a real boundary to wait for, not merely a truthy string.
const ISO_MINUTE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function hasPendingAnnouncement(eventConfig) {
  return (
    typeof eventConfig?.announcedAt === 'string' && ISO_MINUTE_RE.test(eventConfig.announcedAt)
  );
}

// Each fixed phrase in English and Spanish.
const RUNNING_LINE = ['This event is happening now.', 'Este evento está en curso.'];
const POST_EVENT_LINE = ['This event has ended.', 'Este evento ha terminado.'];
// One word, so the three heads of the summary row read as a row: "Dates",
// "Key facts", "Countdown". The unit under each figure says what is being
// counted, so the head does not have to say it twice.
const COUNTDOWN_LABEL = ['Countdown', 'Cuenta regresiva'];
// The cell's head once the clock has stopped mattering. Two heads, one per
// state: "Countdown" is not true of an event that is running, and it is not
// true of one that has finished.
const STATED_LABEL = ['Event status', 'Estado del evento'];

// Only these phases count down. Anything else — draft, in_progress, ended,
// archived, or a phase this file has not been taught — renders nothing or
// its own stated line below, never a countdown.
const COUNTING_PHASES = new Set(['announced', 'registration_open', 'registration_closed']);

// Once a minute is enough to catch the event's own end without a reload;
// it is not a rendering rate, so it carries no motion concern of its own.
const RUNNING_CHECK_MS = 60_000;

const UNITS = [
  { key: 'days', label: ['Days', 'Días'], pad: false },
  { key: 'hours', label: ['Hours', 'Horas'], pad: true },
  { key: 'minutes', label: ['Minutes', 'Minutos'], pad: true },
  { key: 'seconds', label: ['Seconds', 'Segundos'], pad: true },
];

const STATED_LINE_CLASS = 'mt-sm text-body text-text-secondary text-pretty';

// The phases that state a line instead of counting.
const STATED_PHASES = new Set(['in_progress', 'ended', 'archived']);

/**
 * Whether this component draws anything at all for a given event.
 *
 * The summary row on the home page is three cells, and a cell with a head
 * and nothing under it is a heading over nothing. The row therefore has to
 * know, BEFORE it opens the cell, whether the clock has anything to say —
 * so the answer is exported here, beside the rules that decide it, rather
 * than guessed at the call site.
 *
 * @param {object} eventConfig
 * @param {Date} [now]
 * @returns {boolean}
 */
export function countdownDraws(eventConfig, now = new Date()) {
  const phase = getEventPhase(eventConfig, now);
  if (STATED_PHASES.has(phase)) return true;
  return COUNTING_PHASES.has(phase) && Boolean(openDeadline(eventConfig, now) || resolveEventStart(eventConfig));
}

/**
 * The clock as one cell of the home page's summary row: a section boundary
 * of its own, then whatever the phase has to say.
 *
 * The head carries the id the figures point at, so the accessible name of
 * the group and the visible head are one string rather than two that can
 * drift.
 *
 * @param {{ labelId: string, title: string, children: import('react').ReactNode }} props
 */
function Cell({ labelId, title, children }) {
  return (
    <section aria-labelledby={labelId}>
      <SectionHead level={2} id={labelId} title={title} />
      {children}
    </section>
  );
}

export default function EventCountdown({ eventConfig }) {
  const { text, language } = usePublicLanguage();
  const labelId = useId();
  const [now, setNow] = useState(() => new Date());
  const phase = getEventPhase(eventConfig, now);
  const deadline = openDeadline(eventConfig, now, language);
  const target = deadline ? deadline.at : resolveEventStart(eventConfig);
  const counting = COUNTING_PHASES.has(phase) && Boolean(target);
  const watchingRunning = phase === 'in_progress';
  // Waiting on the announcement is its own gate, distinct from `counting`:
  // a draft event never renders a countdown (the allowlist above excludes
  // it), but it still needs a clock running toward the moment it stops
  // being draft, or that moment only ever arrives on a reload.
  const watchingDraft = phase === 'draft' && hasPendingAnnouncement(eventConfig);

  useEffect(() => {
    const delayMs = counting
      ? 1000
      : watchingRunning || watchingDraft
        ? RUNNING_CHECK_MS
        : null;
    if (delayMs === null) return undefined;
    // The one interval this component ever runs, and its callback touches
    // nothing but this component's own state: no window, no document, no
    // DOM read of any kind, so there is nothing here for an unmounted
    // instance's stray tick to fail against. React runs this same cleanup
    // both when the delay changes (phase moved) and on unmount, so a timer
    // this effect started is never the one left running past either.
    const id = setInterval(() => setNow(new Date()), delayMs);
    return () => clearInterval(id);
  }, [counting, watchingRunning, watchingDraft]);

  if (STATED_PHASES.has(phase)) {
    return (
      <Cell labelId={labelId} title={text(...STATED_LABEL)}>
        <p className={STATED_LINE_CLASS}>
          {text(...(phase === 'in_progress' ? RUNNING_LINE : POST_EVENT_LINE))}
        </p>
      </Cell>
    );
  }

  if (!counting) return null;

  // Clamped at zero (never negative): a tick can land in the moment
  // between the target passing and this component's own next read of
  // `getEventPhase` switching it away from the countdown.
  const parts = countdownParts(target.getTime() - now.getTime());

  return (
    <Cell labelId={labelId} title={deadline ? deadline.label : text(...COUNTDOWN_LABEL)}>
      {/* Not a live region: a screen reader is not interrupted once a
          second for a figure nobody asked to be read aloud. The cell's own
          head states what the group is; a reader who tabs to it hears that
          head, then the figures, at their own pace. */}
      <dl aria-labelledby={labelId} className="mt-sm flex flex-wrap gap-sm">
        {UNITS.map((unit) => (
          <div key={unit.key} className="flex flex-col">
            <dt className="order-last mt-2xs font-data text-caption text-text-secondary">
              {text(...unit.label)}
            </dt>
            <dd data-numeric className="font-mono text-h3 font-semibold text-text-primary">
              {unit.pad ? String(parts[unit.key]).padStart(2, '0') : String(parts[unit.key])}
            </dd>
          </div>
        ))}
      </dl>
    </Cell>
  );
}
