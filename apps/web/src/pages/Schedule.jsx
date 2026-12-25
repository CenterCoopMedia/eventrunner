// Schedule page (issue #16).
//
// Days come from config/event.days (arbitrary length, config-driven);
// sessions come from ContentProvider (published cmsSchedule overlaying the
// committed snapshot), grouped by dayId and sorted by start time. Times
// render on the EVENT's wall clock from config.timezone (lib/eventTime.js).
// Feature-gated by config/features.schedule. Bookmarks (features.
// sessionBookmarks) and ICS/calendar-link export (features.icsExport) are
// wired through SessionCard, which also carries the per-session detail
// link (/schedule/:sessionId, SessionDetail.jsx).
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { functionsOrigin } from '../lib/firebaseSettings.js';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useMyBookmarks } from '../hooks/useMyBookmarks.js';
import { useBookmarkCounts } from '../hooks/useBookmarkCounts.js';
import { useEventClock } from '../hooks/useEventClock.js';
import { useScheduleBarBlockSize } from '../hooks/useScheduleBarBlockSize.js';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import SystemPage from '../components/SystemPage.jsx';
import { fragmentId } from '../components/ScrollReset.jsx';
import EventHero from '../components/EventHero.jsx';
import { demoHero } from '../lib/demoHero.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { buildNameplate } from '../components/editorial/Nameplate.jsx';
import SessionCard from '../components/SessionCard.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { PlateNumber } from '../components/editorial/Plate.jsx';
import Marginalia from '../components/editorial/Marginalia.jsx';
import SearchField from '../components/forms/SearchField.jsx';
import FilterGroup from '../components/forms/FilterGroup.jsx';
import SortControl from '../components/forms/SortControl.jsx';
import SegmentedControl from '../components/forms/SegmentedControl.jsx';
import ScheduleGrid from '../components/ScheduleGrid.jsx';
import ScheduleCards from '../components/schedule/ScheduleCards.jsx';
import FloorPlan from '../components/schedule/FloorPlan.jsx';
import ListingsGrid from '../components/schedule/ListingsGrid.jsx';
import { SessionTypeIcon } from '../components/schedule/SessionTypeChip.jsx';
import { sessionFormatWord, sessionTypeLabel, sessionTypeSlots } from '../lib/sessionTypes.js';
import ActionIcon, { iconActionClass } from '../components/session/ActionIcon.jsx';
import { isRunningOrder, resolveRoomView, resolveSiteStyle } from 'shared/themeAppearance';
import SchedulePrint from '../components/SchedulePrint.jsx';
import HorizontalScrollRegion from '../components/HorizontalScrollRegion.jsx';
import { scheduleViewOptions } from '../lib/scheduleGrid.js';
import { resolveTracks } from '../lib/scheduleTracks.js';
import { useBrowserChoice } from '../lib/browserChoice.js';
import { useScheduleZone } from '../lib/scheduleZone.js';
import ZoneSwitch from '../components/schedule/ZoneSwitch.jsx';
import { sessionStateOf } from '../lib/scheduleState.js';
import Legend from '../components/editorial/Legend.jsx';
import {
  buildSearchIndex,
  collectFormats,
  countShown,
  filterEntries,
  matchesFilters,
  matchesQuery,
  readScheduleView,
  sortEntries,
  sortSessions,
  writeScheduleView,
} from '../lib/scheduleView.js';
import { eventIsArchived, isBackIssue } from '../lib/backIssue.js';
import { useMediaQuery, WIDE_VIEWPORT } from '../lib/viewport.js';
import { formatDayDate, openingDayId, zonedDateTime, zoneLabel, zoneLine } from '../lib/eventTime.js';
import { dayLabel } from 'shared/dayLabel';
import { publicDayName } from '../lib/sessionTime.js';
import { schedulePlainText } from '../lib/scheduleText.js';
import { copyTextToClipboard } from '../lib/clipboard.js';
import { SUPPRESS_STYLE_ID } from '../lib/modeRuntime.js';
import { downloadSchedulePdf } from '../lib/schedulePdf.js';
import { buildIcsCalendar, downloadIcs, icsFileName } from '../utils/calendar.js';
import { primaryActionClass, quietActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { scheduleTitle } from '../lib/pageTitles.js';

const NO_SESSIONS = [];
const ScheduleResultsGrid = memo(ScheduleGrid);

const ScheduleResultsList = memo(function ScheduleResultsList({
  entries, eventConfig, features, bookmarkedIds, backIssue, countsById, now,
}) {
  return (
    <ul data-schedule-results="" className="schedule-route mt-sm">
      {entries.map((entry, index) => (
        <SessionCard
          key={entry.session.id}
          session={entry.session}
          eventConfig={eventConfig}
          features={features}
          bookmarked={bookmarkedIds.has(entry.session.id)}
          backIssue={backIssue}
          callingPoints={entry.children}
          savedCount={countsById.get(entry.session.id)}
          state={sessionStateOf(eventConfig, entry.session, now)}
          // The session's real place in the day, counted from
          // one: the numbered-agenda Schedule style prints it,
          // and the lead-and-rest style sets the first row
          // larger. It counts ENTRIES, so a calling point does
          // not take a number of its own — it is a stop inside
          // its parent, not a row in the programme.
          position={index + 1}
          lead={index === 0}
          scheduleAnchor
        />
      ))}
    </ul>
  );
});

// One day of the programme. The active day is marked twice over — heavier
// weight plus a strong rule under the word — because color alone never
// signals state (§8.1). The press is the shared one: transform only, at
// --motion-slow, and the whole of it sits behind `motion-safe:`, so a reader
// who asked for less motion gets the control already in its end state rather
// than a shortened move (expansion record §2.2).
function dayClass(isActive) {
  return [
    'touch-target inline-flex items-center border-b-strong px-2xs py-xs font-data text-body '
    + 'active:scale-[0.98] motion-safe:transition-transform motion-safe:duration-slow '
    + 'motion-safe:ease-motion',
    isActive
      ? 'border-b-rule-strong font-semibold text-text-primary'
      : 'border-b-transparent text-text-secondary hover:text-text-primary',
  ].join(' ');
}

// The controls a session-card bar may move across the phone breakpoint.
const CARD_MOVE_CONTROLS = 'input, select, button';

export default function Schedule() {
  const { language, text } = usePublicLanguage();
  const { eventConfig, features, theme } = useEventConfig();
  // Everything on screen that draws a time reads timeConfig. The print view,
  // the plain text and the downloads keep the event's own time.
  const { timeConfig, zoneSwitch } = useScheduleZone(eventConfig);
  const { scheduleData, isPending, retry, speakers, getSectionBlocks, getPage } = useContent();
  const page = getPage?.('schedule');
  const { bookmarkedIds } = useMyBookmarks();
  // The public aggregate counts (issue #165): the figure beside each
  // session, the legend in the header, and the most-saved sort all read
  // this one listener.
  const { countsById } = useBookmarkCounts();
  // The event wall clock (issue #167), refreshed on a timer, so a session
  // picks up its running and finished marks without a reload.
  const now = useEventClock();
  // Which view a reader who has not picked one gets (lib/viewport.js). The
  // list is the answer until the viewport is measured and found wide, so a
  // browser that cannot be asked gets the accessible baseline rather than a
  // grid it has no room for.
  const wide = useMediaQuery(WIDE_VIEWPORT);
  const compactFilters = useMediaQuery('(max-width: 639px)');
  // The session-card layout (#2055), an organizer's choice in every style.
  // Its filters always sit behind one Filters toggle, at every width.
  const cardLayout = resolveSiteStyle(theme).scheduleLayout === 'cards';
  const roomView = resolveRoomView(theme);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const filtersId = useId();
  const viewId = useId();
  const filtersRef = useRef(null);
  const viewRef = useRef(null);
  const filtersToggleRef = useRef(null);
  const searchRef = useRef(null);
  const resultsSectionRef = useRef(null);
  const interruptedResolve = useRef(null);
  const [settledCompactFilters, setSettledCompactFilters] = useState(compactFilters);
  // The toggle answers Escape as well as the panel: A screen reader can read
  // the open panel while focus stays on the toggle (#1928).
  const closeFiltersOnEscape = (event) => {
    if (event.key !== 'Escape' || !(compactFilters || cardLayout) || !filtersExpanded) return;
    event.stopPropagation();
    filtersToggleRef.current?.focus();
    setFiltersExpanded(false);
  };
  // The session cards move sort and the formats into Filters on a phone
  // (#2055). They render at the settled width, so on a resize the focused
  // control is still in the document here; its place is noted and focus
  // goes to the same control in its new place once that has rendered.
  const pendingCardFocus = useRef(null);
  useLayoutEffect(() => {
    if (compactFilters === settledCompactFilters) return;
    if (cardLayout) {
      const active = document.activeElement;
      const host = active?.closest?.('[data-card-move]');
      if (host) {
        const controls = [...host.querySelectorAll(CARD_MOVE_CONTROLS)];
        pendingCardFocus.current = { place: host.dataset.cardMove, index: controls.indexOf(active) };
        if (compactFilters) setFiltersExpanded(true);
      } else if (active && active === filtersToggleRef.current && !compactFilters) {
        // Filters may hold only what the wide bar shows inline; if the
        // toggle goes, focus goes to the search beside it.
        pendingCardFocus.current = { place: 'search', index: 0 };
      }
      setSettledCompactFilters(compactFilters);
      return;
    }
    // Keep the outgoing controls present for this layout pass. Otherwise
    // the browser can blur a hidden facet or an unmounted toggle before
    // an effect gets to inspect activeElement. Settle the new layout only
    // after preserving focus, before the browser paints either transition.
    const panel = filtersRef.current;
    const toggle = filtersToggleRef.current;
    if (compactFilters && [panel, viewRef.current].some((part) => part?.contains(document.activeElement))) {
      setFiltersExpanded(true);
    } else if (!compactFilters && !cardLayout && toggle === toggle?.ownerDocument.activeElement) {
      const target = panel?.querySelector('input[type="checkbox"]:checked:not(:disabled)')
        ?? panel?.querySelector('input[type="checkbox"]:not(:disabled)')
        ?? searchRef.current?.querySelector('input[type="search"]');
      target?.focus();
    }
    setSettledCompactFilters(compactFilters);
  }, [compactFilters, settledCompactFilters, cardLayout]);
  useLayoutEffect(() => {
    const pending = pendingCardFocus.current;
    if (!pending) return;
    pendingCardFocus.current = null;
    const toggle = filtersToggleRef.current;
    if (pending.place === 'search' && toggle?.isConnected) {
      toggle.focus();
      return;
    }
    const host = pending.place === 'search'
      ? searchRef.current
      : document.querySelector(`.schedule-bar [data-card-move="${pending.place}"]`);
    const controls = host ? [...host.querySelectorAll(CARD_MOVE_CONTROLS)] : [];
    (controls[pending.index] ?? controls[0])?.focus();
  }, [settledCompactFilters]);

  // The whole view lives in the URL (issue #164): the search, the facet
  // filters, the day, and the sort all round trip through query parameters,
  // so a filtered view is a link a reader can hand to somebody else, and
  // the back button walks the changes back. The URL is untrusted input —
  // readScheduleView falls back to the default for every unknown value.
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const pendingParams = useRef(null);
  const [viewPending, startViewUpdate] = useTransition();

  // Days are runtime config — a live config/event write could deliver a
  // malformed entry; drop anything without a usable string id rather than
  // let day.id/day.label dereferences below throw and blank the page.
  const days = useMemo(
    () =>
      Array.isArray(eventConfig.days)
        ? eventConfig.days.filter((d) => d && typeof d.id === 'string')
        : [],
    [eventConfig.days],
  );

  const sessionsByDay = useMemo(() => {
    const grouped = new Map();
    for (const session of scheduleData) {
      if (!session.visible) continue;
      const list = grouped.get(session.dayId) ?? [];
      list.push(session);
      grouped.set(session.dayId, list);
    }
    for (const [dayId, list] of grouped) {
      grouped.set(dayId, sortSessions(list));
    }
    return grouped;
  }, [scheduleData]);

  const visibleSessions = useMemo(
    () => scheduleData.filter((s) => s.visible),
    [scheduleData],
  );

  // The resolved display name of every published speaker, once: the search
  // text a reader types has to meet the speaker's name, not the id the
  // session stores (lib/scheduleView.js).
  const speakerNamesById = useMemo(() => {
    const names = new Map();
    for (const speaker of Array.isArray(speakers) ? speakers : []) {
      if (speaker && typeof speaker.id === 'string' && typeof speaker.displayName === 'string') {
        names.set(speaker.id, speaker.displayName);
      }
    }
    return names;
  }, [speakers]);

  // The folded search text of every visible session, once per data change.
  const searchIndex = useMemo(
    () => buildSearchIndex(scheduleData, speakerNamesById, resolveTracks(eventConfig), eventConfig),
    [scheduleData, speakerNamesById, eventConfig],
  );

  // One filter group per facet, and neither list is fixed in code: the
  // formats come from the session records (issue #163), the tracks from
  // config/event.tracks. The lists come from the whole programme, so a choice
  // never disappears; the counts beside them are live (facetCounts below).
  const formatOptions = useMemo(() => collectFormats(visibleSessions), [visibleSessions]);
  // Each format keeps one color slot across days and in the filter bar.
  const typeSlots = useMemo(() => sessionTypeSlots(formatOptions.map((option) => option.value)), [formatOptions]);
  // The cards' bar sticks under the header, so it needs the header's height.
  const [screenElement, setScreenElement] = useState(null);
  useScheduleBarBlockSize(screenElement, cardLayout);
  const trackOptions = useMemo(
    () =>
      resolveTracks(eventConfig).map((column) => ({
        value: column.letter,
        label: `${column.letter} · ${column.name}`,
      })),
    [eventConfig],
  );

  // The view, read once per URL and facet-set change. Everything above the
  // feature branch is a hook or a pure read of runtime data.
  const knownView = useMemo(
    () => ({
      dayIds: new Set(days.map((day) => day.id)),
      formats: formatOptions.map((option) => option.value),
      tracks: trackOptions.map((option) => option.value),
    }),
    [days, formatOptions, trackOptions],
  );
  const view = useMemo(() => readScheduleView(searchParams, knownView), [searchParams, knownView]);
  // The sort control offers most saved only where bookmarking exists, so a
  // stale URL cannot select an order the page never offered.
  const sort = view.sort === 'saved' && features.sessionBookmarks ? 'saved' : 'time';
  const sortOptions = [
    { value: 'time', label: text('By time', 'Por hora') },
    ...(features.sessionBookmarks ? [{ value: 'saved', label: text('Most saved', 'Más guardadas') }] : []),
  ];
  // The take-it-with-you controls (issue #166) track the PDF and copy actions.
  const [pdfState, setPdfState] = useState({ status: 'idle', message: '' });
  const pdfRequest = useRef(null);
  useEffect(() => () => pdfRequest.current?.abort(), []);
  const [copyState, setCopyState] = useState('idle'); // idle | copied | error
  // The event's lines, in the client's own order (config/event.tracks). No
  // lines means no second axis, so there is nothing for a grid to be.
  // Memoized: resolveTracks returns a new array on every call, and a new
  // identity each render would rebuild the plain text below every time.
  const columns = useMemo(() => resolveTracks(eventConfig), [eventConfig]);
  const zoneNote = zoneSwitch ? text(`All times are event time (${zoneSwitch.names.event}).`, `Todas las horas son del evento (${zoneSwitch.names.event}).`) : null;
  // The whole programme as plain text (issue #166), recomputed only when
  // the data changes — the copy action and the visible text read the same
  // string, so the two can never disagree.
  const plainText = useMemo(
    () =>
      schedulePlainText({
        days,
        sessionsByDay,
        columns,
        eventConfig,
        speakerNamesById,
        note: zoneNote,
        language,
        text,
      }),
    [days, sessionsByDay, columns, eventConfig, speakerNamesById, zoneNote, language, text],
  );

  /**
   * Ask the server for the whole-event PDF. The endpoint is public — the
   * programme is public — and the flag gates the control, not the data.
   */
  async function onDownloadPdf() {
    pdfRequest.current?.abort();
    const controller = new AbortController();
    pdfRequest.current = controller;
    setPdfState({ status: 'loading', message: '' });
    try {
      await downloadSchedulePdf({ origin: functionsOrigin(), language, text, signal: controller.signal });
      if (!controller.signal.aborted) setPdfState({ status: 'idle', message: '' });
    } catch (err) {
      if (!controller.signal.aborted) setPdfState({ status: 'error', message: err.message || text('The schedule PDF could not be generated.', 'No se pudo generar el PDF del programa.') });
    }
  }

  /** Copy the plain text view. The answer is stated, never assumed. */
  async function onCopyText() {
    const copied = await copyTextToClipboard(plainText);
    setCopyState(copied ? 'copied' : 'error');
  }
  const query = view.q;
  const [inputQuery, setInputQuery] = useState(query);
  const resolvedLocation = useRef({ key: location.key, query });
  const formats = view.formats;
  const tracks = view.tracks;
  const activeFilterCount = formats.length + tracks.length;
  const hasFilters = formatOptions.length > 0 || trackOptions.length > 0;
  // The URL's day, or the day the schedule opens on. An id the event no longer
  // carries already fell back at read time. The opening day is that of the
  // moment the page opened, so midnight does not change the page under a reader.
  const [openedAt] = useState(() => now ?? new Date());
  const openingDay = openingDayId(days, eventConfig.timezone, openedAt);
  const targetSessionId = fragmentId(location.hash);
  const targetDayId = targetSessionId
    ? visibleSessions.find((session) => session.id === targetSessionId)?.dayId
    : null;
  const fragmentDay = knownView.dayIds.has(targetDayId) ? targetDayId : null;
  const activeDayId = view.day ?? fragmentDay ?? openingDay;
  const viewOptions = useMemo(
    () => scheduleViewOptions(sessionsByDay.get(activeDayId) ?? NO_SESSIONS, eventConfig, text, { roomsFirst: Boolean(roomView) }),
    [sessionsByDay, activeDayId, eventConfig, text, roomView],
  );
  const [pickedLayout, pickLayout] = useBrowserChoice('schedule-view', viewOptions.map((option) => option.value));

  useLayoutEffect(() => {
    // Back can interrupt a pending update and return to the location
    // React already rendered. Synchronize when the transition settles,
    // even in that case.
    if (viewPending) return;
    pendingParams.current = null;
    setInputQuery(query);
  }, [location, query, viewPending]);

  useLayoutEffect(() => {
    const interrupted = interruptedResolve.current;
    interruptedResolve.current = null;
    const previous = resolvedLocation.current;
    if (previous.key === location.key) return undefined;
    resolvedLocation.current = { key: location.key, query };
    if (previous.query !== query || navigationType === 'POP' ||
        !location.state?.scheduleResolve || !features.schedule || !activeDayId) return undefined;
    const results = resultsSectionRef.current?.querySelector('[data-schedule-results]');
    const viewWindow = results?.ownerDocument.defaultView;
    const media = viewWindow?.matchMedia?.('(prefers-reduced-motion: no-preference)');
    if (!results || !media?.matches || results.ownerDocument.getElementById(SUPPRESS_STYLE_ID)) return undefined;
    const style = viewWindow.getComputedStyle(results);
    const time = style.getPropertyValue('--motion-base').trim();
    const startOpacity = interrupted?.element === results ? interrupted.opacity : 0.5;
    const animation = results.animate([{ opacity: startOpacity }, { opacity: 1 }], {
      duration: Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000),
      easing: style.getPropertyValue('--motion-ease').trim(),
      fill: 'none',
    });
    // Cleanup cancellation rejects the native completion promise.
    animation.finished.catch(() => {});
    const stop = () => { if (!media.matches) animation.cancel(); };
    media.addEventListener('change', stop);
    return () => {
      media.removeEventListener('change', stop);
      const opacity = Number.parseFloat(viewWindow.getComputedStyle(results).opacity);
      // A new URL commit can interrupt the resolve on this same node.
      // Continue from its painted opacity instead of dimming it again.
      interruptedResolve.current = opacity < 1 ? { element: results, opacity } : null;
      animation.cancel();
    };
  }, [location.key, location.state, navigationType, features.schedule, activeDayId, query]);

  /**
   * Patch the view in the URL, or hand a function the newest view, which may
   * still be on its way to the screen. Discrete control changes (a day, a filter, a
   * sort) push a history entry, so the back button undoes them; typing in
   * the search field replaces, so it does not spend a history entry per
   * keystroke.
   */
  function updateView(patch, { replace = false } = {}) {
    const previous = pendingParams.current ?? searchParams;
    const previousView = readScheduleView(previous, knownView);
    const change = typeof patch === 'function' ? patch(previousView) : patch;
    // A query change leaves the fragment. Keep the day it opened in view.
    const day = previousView.day ?? (pendingParams.current ? null : fragmentDay);
    const params = writeScheduleView(
      { ...previousView, day, ...change },
      previous,
    );
    pendingParams.current = params;
    startViewUpdate(() => setSearchParams(params, {
      replace,
      state: { scheduleResolve: ['formats', 'tracks', 'sort'].some((key) => Object.hasOwn(change, key)) },
    }));
  }

  /**
   * Apply what one press changed in a facet to the newest view. The control
   * was drawn from the last committed view, so writing its whole list would
   * undo a press that is still pending.
   */
  function updateFacet(facet, next) {
    const drawn = view[facet];
    updateView((newest) => ({
      [facet]: [
        ...newest[facet].filter((value) => !drawn.includes(value) || next.includes(value)),
        ...next.filter((value) => !drawn.includes(value) && !newest[facet].includes(value)),
      ],
    }));
  }

  function updateQuery(next) {
    setInputQuery(next);
    updateView({ q: next }, { replace: true });
  }

  const activeSessions = features.schedule ? sessionsByDay.get(activeDayId) ?? NO_SESSIONS : NO_SESSIONS;
  // The router's committed query drives the list, grid and announcement.
  // A matched calling point keeps its parent, and a matched parent keeps
  // all of its calling points (lib/scheduleView.js).
  const { entries, matchedCount } = useMemo(() => {
    const matches = filterEntries(activeSessions, (session) =>
      matchesQuery(searchIndex.get(session.id) ?? '', query) &&
      matchesFilters(session, { formats, tracks }),
    );
    return { entries: sortEntries(matches, sort, countsById), matchedCount: countShown(matches) };
  }, [activeSessions, searchIndex, query, formats, tracks, sort, countsById]);
  // The figures on the day tabs and the filters (#1734). A day counts what it
  // would show under the current search and filters. A filter counts the open
  // day's sessions that carry it and pass the search and the other facet, so
  // picking a track changes the format figures and never its own.
  const countsByDay = useMemo(() => new Map(days.map((day) => [day.id, countShown(
    filterEntries(sessionsByDay.get(day.id) ?? NO_SESSIONS, (session) =>
      matchesQuery(searchIndex.get(session.id) ?? '', query) && matchesFilters(session, { formats, tracks })),
  )])), [days, sessionsByDay, searchIndex, query, formats, tracks]);
  const facetCounts = useMemo(() => {
    const count = (selected) => activeSessions.filter((session) =>
      matchesQuery(searchIndex.get(session.id) ?? '', query) && matchesFilters(session, selected)).length;
    return {
      formats: new Map(formatOptions.map(({ value }) => [value, count({ formats: [value], tracks })])),
      tracks: new Map(trackOptions.map(({ value }) => [value, count({ formats, tracks: [value] })])),
    };
  }, [activeSessions, searchIndex, query, formats, tracks, formatOptions, trackOptions]);

  useRouteResult(features.schedule);

  if (!features.schedule) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have a public schedule', 'Este evento no tiene un programa público')}
        description={text('Everything else about the event is on the home page.', 'El resto de la información del evento está en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  const activeDay = days.find((d) => d.id === activeDayId) ?? null;
  // Without a pick, the viewport and the organizer's layout decide: the
  // session cards already set parallel sessions side by side, and a style with
  // a room view of its own opens on it.
  const layout = pickedLayout ?? (roomView && viewOptions.some((option) => option.value === 'room') ? 'room' : !cardLayout && wide && columns.length > 0 ? 'track' : 'list');
  // A grid runs by time and cannot preserve a popularity rank.
  const shownLayout = sort === 'time' ? layout : 'list';
  const RoomView = shownLayout === 'room' ? { 'floor-plan': FloorPlan, listings: ListingsGrid }[roomView] : null;
  const showGrid = shownLayout !== 'list' && entries.length > 0;
  // The back issue (brief §2.1): a day the event has moved past, or a whole
  // event the operator has archived. Nothing is hidden — the palette drops
  // to the archive tokens, the day head says so, and the controls that act
  // on a live event go away because there is nothing left to act on.
  const archived = eventIsArchived(eventConfig);
  const backIssue = activeDay ? isBackIssue(activeDay, eventConfig, new Date(), scheduleData) : false;
  const hasAnySession = sessionsByDay.size > 0;
  const activeDayDate = activeDay ? formatDayDate(activeDay, eventConfig.timezone, language) : null;
  // Only a whole word: "Thurs" is the organizer's own label, not the date's.
  // A day named by its hours keeps the event's hours, so beside the reader's
  // own times it says whose they are.
  const dayName = (day) => {
    const name = publicDayName(day, days, language);
    return timeConfig.displayTimezone && name !== dayLabel(day.label, language).trim() ? `${name} ${zoneSwitch.names.event}` : name;
  };
  const activeDayName = activeDay ? dayName(activeDay) : '';
  const cardDateIsHead = Boolean(cardLayout && activeDayDate && activeDayName
    && activeDayDate.toLocaleLowerCase(language).startsWith(activeDayName.toLocaleLowerCase(language))
    && !/^\p{L}/u.test(activeDayDate.slice(activeDayName.length)));
  const nameplate = buildNameplate(eventConfig, { language });
  const dateline = [nameplate.dates, nameplate.edition].filter(Boolean).join(' · ');
  const eventZoneLabel = activeDay
    ? zoneLabel(
        eventConfig.timezone,
        zonedDateTime(activeDay.date, '12:00', eventConfig.timezone) ?? undefined,
      )
    : null;

  // For a reader who can switch, the parts that never do say so.

  // The controls both bars share, each built once (#2055): the ruled list
  // and the session cards place them differently, never twice.
  const dayButtons = days.length > 1 ? (
    <div
                role="group"
                aria-label={text('Event days', 'Días del evento')}
                className="schedule-days mt-sm flex flex-wrap"
              >
                {days.map((day) => {
                  const isActive = day.id === activeDayId;
                  const name = dayName(day);
                  const count = countsByDay.get(day.id);
                  return (
                    <button
                      key={day.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => updateView({ day: day.id })}
                      className={dayClass(isActive)}
                    >
                      <span aria-hidden="true">{name}<span className="schedule-day-count">{count}</span></span>
                      <span className="sr-only">{`${name}, ${count === 1 ? text('1 session', '1 sesión') : text(`${count} sessions`, `${count} sesiones`)}`}</span>
                    </button>
                  );
                })}
              </div>
  ) : null;
  const searchControl = (
    <SearchField
                  label={text('Search this day', 'Buscar en este día')}
                  value={inputQuery}
                  onChange={updateQuery}
                  status={
                    query.trim()
                      ? matchedCount === 1
                        ? text(`1 session matches “${query.trim()}”`, `1 sesión coincide con «${query.trim()}»`)
                        : text(`${matchedCount} sessions match “${query.trim()}”`, `${matchedCount} sesiones coinciden con «${query.trim()}»`)
                      : activeFilterCount > 0
                        ? matchedCount === 1
                          ? text('1 session matches the selected filters', '1 sesión coincide con los filtros seleccionados')
                          : text(`${matchedCount} sessions match the selected filters`, `${matchedCount} sesiones coinciden con los filtros seleccionados`)
                        : undefined
                  }
                  placeholder={text('Title, room, speaker…', 'Título, sala, ponente…')}
                />
  );
  const sortControl = sortOptions.length > 1 ? (
    <SortControl
                    label={text('Sort sessions', 'Ordenar sesiones')}
                    options={sortOptions}
                    value={sort}
                    onChange={(next) => updateView({ sort: next })}
                  />
  ) : null;
  const viewControl = viewOptions.length > 1 ? (
    <SegmentedControl
      label={text('Schedule view', 'Vista del programa')}
      hideLabel={cardLayout !== settledCompactFilters}
      options={viewOptions}
      value={shownLayout}
      onChange={(next) => {
        pickLayout(next);
        if (next !== 'list' && sort !== 'time') updateView({ sort: 'time' });
      }}
    />
  ) : null;
  // How the day is laid out. The two travel together, so a phone's Filters
  // panel and the wide bar hold the same controls in the same order.
  const orderControls = sortControl || viewControl ? <>{sortControl}{viewControl}</> : null;
  const filtersToggle = (
    <button
                    type="button"
                    ref={filtersToggleRef}
                    className={`${quietActionClass} schedule-filters-toggle`}
                    aria-expanded={filtersExpanded}
                    aria-controls={cardLayout || hasFilters ? filtersId : viewId}
                    onClick={() => setFiltersExpanded((expanded) => !expanded)}
                    onKeyDown={closeFiltersOnEscape}
                  >
                    {text('Filters', 'Filtros')}
                    {activeFilterCount > 0 ? (
                      <span className="font-normal">{text(`${activeFilterCount} active`, `${activeFilterCount} en uso`)}</span>
                    ) : null}
                    <svg
                      className="schedule-filters-toggle__chevron"
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path d="m4 6 4 4 4-4" />
                    </svg>
                  </button>
  );
  const formatChoices = formatOptions.map(({ value }) => ({
    value,
    // The card layout colors the whole chip, so its figure sits inside it.
    ...(cardLayout ? {
      label: (
        <span className="session-type" data-type-slot={typeSlots.get(value)}>
          <SessionTypeIcon format={value} />
          {sessionTypeLabel(value, language)} ({facetCounts.formats.get(value)})
        </span>
      ),
    } : { label: sessionFormatWord(value, language), count: facetCounts.formats.get(value) }),
  }));
  const trackChoices = trackOptions.map((option) => ({ ...option, count: facetCounts.tracks.get(option.value) }));
  const formatGroup = formatOptions.length > 0 ? (
    <FilterGroup
                      legend={text('Format', 'Formato')}
                      options={formatChoices}
                      selected={formats}
                      onChange={(next) => updateFacet('formats', next)}
                      clearLabel={null}
                    />
  ) : null;
  const trackGroup = trackOptions.length > 0 ? (
    <FilterGroup
                      legend={text('Track', 'Tema')}
                      options={trackChoices}
                      selected={tracks}
                      onChange={(next) => updateFacet('tracks', next)}
                      clearLabel={null}
                    />
  ) : null;

  // Every filter that is on, each with its own way off (#1734). A phone
  // closes its Filters panel over the boxes, so this row is what says which
  // filters are narrowing the day. A removed chip leaves the document, so
  // focus moves to a neighbor first, or to the search when none is left.
  const activeFilters = [
    ...formats.map((value) => ({ facet: 'formats', value, label: cardLayout ? sessionTypeLabel(value, language) : sessionFormatWord(value, language) })),
    ...trackOptions.filter((option) => tracks.includes(option.value))
      .map((option) => ({ facet: 'tracks', value: option.value, label: option.label })),
  ];
  const focusSearch = () => searchRef.current?.querySelector('input[type="search"]')?.focus();
  const filterChips = activeFilters.length > 0 ? (
    <div role="group" aria-label={text('Filters in use', 'Filtros en uso')} className="schedule-chips no-print">
      {activeFilters.map(({ facet, value, label }) => (
        <button
          key={`${facet}:${value}`}
          type="button"
          className={`${quietActionClass} schedule-chip`}
          aria-label={text(`Remove filter: ${label}`, `Quitar filtro: ${label}`)}
          onClick={(event) => {
            const chip = event.currentTarget;
            const next = [chip.nextElementSibling, chip.previousElementSibling].find((one) => one?.matches('.schedule-chip'));
            if (next) next.focus();
            else focusSearch();
            updateFacet(facet, view[facet].filter((one) => one !== value));
          }}
        >
          {label}
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      ))}
      <button
        type="button"
        className={quietActionClass}
        onClick={() => { focusSearch(); updateView({ formats: [], tracks: [] }); }}
      >
        {text('Clear all', 'Quitar todos')}
      </button>
    </div>
  ) : null;

  // The PDF download's progress and failure, under whichever tools set it.
  const toolStatus = (
    <>
                {pdfState.status === 'loading' ? (
                  <div className="basis-full">
                    <LoadingState label={text('Downloading the schedule…', 'Descargando el programa…')} rows={0} recover onRetry={onDownloadPdf} />
                  </div>
                ) : null}
                {pdfState.status === 'error' ? (
                  <p role="status" className="basis-full font-data text-caption text-text-secondary">
                    {pdfState.message}
                  </p>
                ) : null}
    </>
  );
  // The session cards draw the same tools as a compact, unboxed group
  // (#2055): an icon and a short word each, so a touch screen with no
  // hover still says what each does. The full name is the accessible name
  // and contains the short word.
  const toolClass = `${iconActionClass} schedule-tool`;
  const iconTool = (name, short) => (
    <>
      <ActionIcon name={name} />
      <span className="schedule-tool__label" aria-hidden="true">{short}</span>
    </>
  );
  const iconTools = (
    <>
      {features.sessionBookmarks ? (
        <Link to="/schedule/mine" className={toolClass} aria-label={text('My schedule', 'Mi programa')}>
          {iconTool('mine', text('My schedule', 'Mi programa'))}
        </Link>
      ) : null}
      {features.icsExport && !archived && visibleSessions.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            downloadIcs(icsFileName(eventConfig.shortName || eventConfig.name), buildIcsCalendar(eventConfig, visibleSessions));
          }}
          className={toolClass}
          aria-label={text('Download schedule (.ics)', 'Descargar el programa (.ics)')}
        >
          {iconTool('download', '.ics')}
        </button>
      ) : null}
      {visibleSessions.length > 0 ? (
        <button type="button" onClick={() => window.print()} className={toolClass} aria-label={text('Print the schedule', 'Imprimir el programa')}>
          {iconTool('print', text('Print', 'Imprimir'))}
        </button>
      ) : null}
      {features.schedulePdf && visibleSessions.length > 0 ? (
        <button
          type="button"
          onClick={onDownloadPdf}
          disabled={pdfState.status === 'loading'}
          className={toolClass}
          aria-label={text('Download schedule (PDF)', 'Descargar el programa (PDF)')}
        >
          {iconTool('pdf', 'PDF')}
        </button>
      ) : null}
    </>
  );
  // On a phone the cards' Filters panel also holds sort and the formats.
  const cardPanelHasContent = settledCompactFilters ? Boolean(orderControls || formatGroup || trackGroup) : Boolean(trackGroup);

  // The take-it-with-you tools (issue #166). The session-card layout sets
  // them below its sticky bar, so the bar holds only what narrows the day.
  const tools = (
    <>
              {/* Controls do not print: a button on paper is a lie. Print
                  uses the handout below; PDF asks the server for the same
                  programme behind its feature flag. */}
                {features.sessionBookmarks ? (
                  <Link to="/schedule/mine" className={quietActionClass}>
                    {text('My schedule', 'Mi programa')}
                  </Link>
                ) : null}
                {features.icsExport && !archived && visibleSessions.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      downloadIcs(icsFileName(eventConfig.shortName || eventConfig.name), buildIcsCalendar(eventConfig, visibleSessions));
                    }}
                    className={quietActionClass}
                  >
                    {text('Download schedule (.ics)', 'Descargar el programa (.ics)')}
                  </button>
                ) : null}
                {visibleSessions.length > 0 ? (
                  <button type="button" onClick={() => window.print()} className={quietActionClass}>
                    {text('Print the schedule', 'Imprimir el programa')}
                  </button>
                ) : null}
                {features.schedulePdf && visibleSessions.length > 0 ? (
                  <button
                    type="button"
                    onClick={onDownloadPdf}
                    disabled={pdfState.status === 'loading'}
                    className={quietActionClass}
                  >
                    {text('Download schedule (PDF)', 'Descargar el programa (PDF)')}
                  </button>
                ) : null}
                {cardLayout ? null : toolStatus}
    </>
  );

  return (
    <SystemPage pageId="schedule">
      <EventHero
        compact
        image={demoHero(theme, { compact: true }) ?? getSectionBlocks?.('hero')?.find((block) => block.blockType === 'image')}
        modePolicy={theme?.mode}
      />
      <header className="schedule-page-header">
        <div>
          <h1 lang={page?.publicLanguage} className="font-heading text-h1 font-semibold text-text-primary">{scheduleTitle(page, text)}</h1>
          {dateline ? <p className="schedule-dateline mt-xs font-data text-caption text-text-secondary">{dateline}</p> : null}
          {IS_DEMO ? (
            <p className="mt-2xs text-body text-text-secondary">
              Selected historical program. Tracks and format chips are demo groupings.
            </p>
          ) : null}
          {zoneSwitch ? <ZoneSwitch zoneSwitch={zoneSwitch} /> : eventZoneLabel ? (
            <p {...zoneLine}>
              {text(`All times are shown in ${eventZoneLabel}.`, `El programa usa la zona horaria ${eventZoneLabel}.`)}
            </p>
          ) : null}
          {/* The legend for the saved figure (issue #165). It sits on the
              schedule header because the figure is meaningless without it:
              a number is not self-describing. */}
          {/* On a phone the session cards carry the meaning on the figure
              itself (SessionTile), so the head stays short there. */}
          {features.sessionBookmarks ? (
            <Legend
              className={`no-print mt-2xs${cardLayout ? ' schedule-saved-legend--cards' : ''}`}
              items={[{ term: text('Saved', 'Guardados'), meaning: text('how many attendees bookmarked a session', 'cuántas personas guardaron la sesión') }]}
              verb={text('is', 'indica')}
            />
          ) : null}
        </div>
      </header>

      {isPending('cmsSchedule') && !hasAnySession ? (
        <div className="mt-lg">
          <LoadingState pageLoad shape="schedule" label={text('Loading the schedule…', 'Cargando el programa…')}
            recover onRetry={() => retry('cmsSchedule')} />
        </div>
      ) : !hasAnySession || !activeDay ? (
        <div className="mt-lg">
          <EmptyState
            title={text('The schedule isn’t published yet', 'El programa aún no se ha publicado')}
            description={text('Sessions appear here as soon as they’re announced — check back closer to the event.', 'Aquí aparecerán las sesiones cuando se anuncien. Vuelve a consultar el programa cuando se acerque el evento.')}
          />
        </div>
      ) : (
        <>
          {/* The screen view and the printed programme are two views of the
              same day, and exactly one of them is ever in the layout — and
              in the accessibility tree — at a time. */}
          <div ref={setScreenElement} className={cardLayout ? 'schedule-screen schedule-screen--cards' : 'schedule-screen'}>
            {cardLayout ? (
              // The session cards' one bar (#2055): days, search, sort, the
              // Filters toggle and the tools on one row, the format chips on
              // a second. On a phone only search and Filters stick; the days
              // and the tools scroll with the page, and sort and the chips
              // move into Filters (styles/schedule.css).
              <div className="schedule-bar no-print">
                {dayButtons}
                <div className="schedule-bar__find">
                  <div ref={searchRef} className="schedule-search">
                    {searchControl}
                  </div>
                  {!settledCompactFilters && orderControls ? <div className="schedule-bar__sort" data-card-move="sort">{orderControls}</div> : null}
                  {cardPanelHasContent ? filtersToggle : null}
                  {cardPanelHasContent ? (
                    <div
                      id={filtersId}
                      ref={filtersRef}
                      onKeyDown={closeFiltersOnEscape}
                      className={`schedule-facets${filtersExpanded ? ' motion-enter' : ''}`}
                      hidden={!filtersExpanded}
                    >
                      {settledCompactFilters && orderControls ? <div className="schedule-facet schedule-facet--sort" data-card-move="sort">{orderControls}</div> : null}
                      {settledCompactFilters && formatGroup ? <div className="schedule-facet" data-card-move="formats">{formatGroup}</div> : null}
                      {trackGroup ? <div className="schedule-facet">{trackGroup}</div> : null}
                    </div>
                  ) : null}
                </div>
                <div role="group" aria-label={text('Take the schedule with you', 'Llévate el programa')} className="schedule-tools">
                  {iconTools}
                </div>
                {!settledCompactFilters && formatGroup ? (
                  <div className="schedule-bar__types schedule-facet" data-card-move="formats">{formatGroup}</div>
                ) : null}
              </div>
            ) : (
              <>
                {dayButtons}

          {/* Search and the take-it-with-you tools stay visible at every
              width. Only the facets collapse on phones; the one set of
              controls retains its URL-backed selections while hidden. */}
          <div className="schedule-controls no-print mt-sm">
            <div className="schedule-toolbar">
              <div ref={searchRef} className="schedule-search">
                {searchControl}
              </div>
              <div className="schedule-toolbar__actions">
                {sortControl}
                {(compactFilters || settledCompactFilters) && (hasFilters || viewControl) ? (
                  filtersToggle
                ) : null}
                {/* On a phone the view choice opens with Filters, so the
                    first session stays on the first screen. It keeps its place in the document at
                    every width, so a resize never drops focus. */}
                {viewControl ? (
                  <div
                    id={viewId}
                    ref={viewRef}
                    onKeyDown={closeFiltersOnEscape}
                    className={compactFilters && filtersExpanded ? 'motion-enter' : undefined}
                    hidden={compactFilters && settledCompactFilters && !filtersExpanded}
                  >
                    {viewControl}
                  </div>
                ) : null}
                {tools}
              </div>
            </div>
            {hasFilters ? (
              <div
                id={filtersId}
                ref={filtersRef}
                onKeyDown={closeFiltersOnEscape}
                className={`schedule-facets${compactFilters && filtersExpanded ? ' motion-enter' : ''}`}
                hidden={compactFilters && settledCompactFilters && !filtersExpanded}
              >
                {/* A group renders only when its facet has something to offer. */}
                {formatGroup ? (
                  <div className="schedule-facet">
                    {formatGroup}
                  </div>
                ) : null}
                {trackGroup ? (
                  <div className="schedule-facet">
                    {trackGroup}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
              </>
            )}
            {cardLayout ? toolStatus : null}
            {filterChips}

          {/* The sheet the programme is drawn on (brief §4.6): a faint
              coordinate grid, below hairline contrast and inert to the
              pointer. It lives HERE and not on the shell, because a
              coordinate grid is a device for reading a timetable (owner
              review, 2026-08-27). --map-grid-size is zero in every preset
              but Atlas, and a zero-size background paints nothing, so the
              sheet appears only where the story has one. */}
            <section
              key={activeDay.id}
              ref={resultsSectionRef}
              aria-labelledby={`day-${activeDay.id}`}
              className={[backIssue ? 'back-issue map-grid mt-md' : 'map-grid mt-md', cardLayout ? 'schedule-day--cards' : ''].filter(Boolean).join(' ')}
              {...(backIssue ? { 'data-back-issue': 'true' } : null)}
            >
              {/* The day head is a folio on a rule (brief §2.1): the standing
                  head of the day, with the date sitting on the same rule. It is
                  never stacked above the heading — it IS the heading. */}
              {cardLayout ? (
                // The day's number, set large beside its head (#2055). It is
                // the day's real place in the program, so it is sequence
                // data, and the head beside it says the same in words.
                <p className="schedule-day-mark" aria-hidden="true">{days.indexOf(activeDay) + 1}</p>
              ) : null}
              <SectionHead
                variant="folio"
                level={2}
                id={`day-${activeDay.id}`}
                // The cards say the day once (#2055): where the date already
                // opens with the day's name ("Thursday, June 10"), the date is
                // the head; a configured name ("Day one") keeps the head and
                // the date stays on the folio.
                title={cardDateIsHead ? activeDayDate : activeDayName}
                folio={
                  <>
                    {/* "PLATE III · SATURDAY 14 MARCH" (visual story, Field
                        Guide, moment 1). The number is the day's real
                        position in the programme, so it is sequence data and
                        never a decorative 01/02/03 (brief §2.4). It is set
                        only where the page is a plate book: the token, not a
                        theme test in here, decides that. */}
                    <PlateNumber position={days.indexOf(activeDay) + 1} />
                    {!cardDateIsHead && formatDayDate(activeDay, eventConfig.timezone, language) ? (
                      <time dateTime={activeDay.date}>
                        {formatDayDate(activeDay, eventConfig.timezone, language)}
                      </time>
                    ) : null}
                    {/* The "Back issue" folio the device asks for, beside the
                        day it labels — a folio never sits above a heading
                        (brief §2.4). */}
                    {backIssue ? (
                      <>
                        {!cardDateIsHead && formatDayDate(activeDay, eventConfig.timezone, language) ? ' · ' : null}
                        {text('Back issue', 'Archivo')}
                      </>
                    ) : null}
                  </>
                }
              />
              {/* The pen mark under the day head (visual story, Zine, moment
                  3): "a squiggle underline under a folio". It is one of the
                  two drawn marks a page may carry, it never lands on a word
                  inside a headline, and it is off until a client turns
                  marginalia on. */}
              <Marginalia mark="squiggle" className="mt-3xs" />
              {activeSessions.length === 0 ? (
                <p data-schedule-results="" className="mt-md text-body text-text-secondary">
                  {text(`No sessions are announced for ${activeDayName} yet.`, `Todavía no se han anunciado sesiones para ${activeDayName}.`)}
                </p>
              ) : entries.length === 0 ? (
                // An empty result states what was searched (issue #162), so
                // an empty page is never mistaken for an empty day.
                <p data-schedule-results="" className="mt-md text-body text-text-secondary">
                  {query.trim()
                    ? text(`No sessions on ${activeDayName} match “${query.trim()}”. Clear the search or a filter to see more sessions.`, `Ninguna sesión de ${activeDayName} coincide con «${query.trim()}». Borra la búsqueda o quita un filtro para ver más sesiones.`)
                    : text(`No sessions on ${activeDayName} match the selected filters. Clear a filter to see more sessions.`, `Ninguna sesión de ${activeDayName} coincide con los filtros seleccionados. Quita un filtro para ver más sesiones.`)}
                </p>
              ) : RoomView ? (
                <RoomView
                  dayId={activeDay.id}
                  entries={entries}
                  eventConfig={timeConfig}
                  features={features}
                  bookmarkedIds={bookmarkedIds}
                  backIssue={backIssue}
                  countsById={countsById}
                  now={now}
                  typeSlots={typeSlots}
                />
              ) : showGrid ? (
                // The programme page: time down, tracks or rooms across (brief
                // §2.1). It scrolls inside its own box rather than pushing
                // the page sideways.
                <HorizontalScrollRegion
                  label={text(`${activeDayName} schedule grid`, `Cuadrícula del programa, ${activeDayName}`)}
                  data-schedule-results=""
                  className="mt-sm overflow-x-auto"
                >
                  <ScheduleResultsGrid
                    day={activeDay}
                    entries={entries}
                    by={shownLayout}
                    eventConfig={timeConfig}
                    countsById={countsById}
                    now={now}
                    typeSlots={typeSlots}
                  />
                </HorizontalScrollRegion>
              ) : cardLayout ? (
                <ScheduleCards
                  entries={entries}
                  eventConfig={timeConfig}
                  features={features}
                  bookmarkedIds={bookmarkedIds}
                  backIssue={backIssue}
                  countsById={countsById}
                  now={now}
                  typeSlots={typeSlots}
                  ranked={sort !== 'time'}
                  program={isRunningOrder(theme)}
                />
              ) : (
                // The time-ordered list. It is the other first-class view,
                // not a lesser one (visual story, Civic, moment 1): fixed
                // column order, tabular figures, every relationship stated.
                // No gap: every row opens with its own hairline, so the rules
                // are the separation a card border used to be.
                <ScheduleResultsList
                  entries={entries}
                  eventConfig={timeConfig}
                  features={features}
                  bookmarkedIds={bookmarkedIds}
                  backIssue={backIssue}
                  countsById={countsById}
                  now={now}
                />
              )}
            </section>
          </div>
          {/* The plain text view (issue #166): the whole programme, every
              configured day, with a copy action. A details element is the
              keyboard path — the browser owns the toggle — and the text sits
              in the document, so a copy that will not happen can still be
              selected by hand. Controls do not print. */}
          <details className="motion-disclosure no-print mt-xl border-t-hairline border-t-rule-hairline pt-sm">
              <summary className="touch-target inline-flex cursor-pointer items-center font-data text-caption font-semibold text-text-primary">
                {text('Plain text schedule', 'Programa en texto sin formato')}
              </summary>
              <p className="mt-2xs font-data text-caption text-text-secondary">
                {text('Every configured day, to paste where rich text will not go.', 'Todos los días del evento, para pegar donde no se admite texto con formato.')}
              </p>
              <div className="mt-sm flex flex-wrap items-center gap-xs">
                <button type="button" onClick={onCopyText} className={quietActionClass}>
                  {text('Copy the schedule as text', 'Copiar el programa como texto')}
                </button>
                <p role="status" className="font-data text-caption text-text-secondary">
                  {copyState === 'copied'
                    ? text('Copied.', 'Copiado.')
                    : copyState === 'error'
                      ? text('Copying did not work here. Select the text below to copy it by hand.', 'No se pudo copiar. Selecciona el texto de abajo para copiarlo a mano.')
                      : ''}
                </p>
              </div>
              <pre className="mt-sm max-w-full overflow-x-auto whitespace-pre-wrap font-mono text-caption text-text-secondary">
                {plainText}
              </pre>
            </details>
          {/* The handout: every day, every session, every calling point,
              no controls (visual stories, part 2, "Print view"). */}
          <SchedulePrint
            days={days}
            sessionsByDay={sessionsByDay}
            columns={columns}
            eventConfig={eventConfig}
            zoneNote={zoneNote}
          />
        </>
      )}
    </SystemPage>
  );
}
