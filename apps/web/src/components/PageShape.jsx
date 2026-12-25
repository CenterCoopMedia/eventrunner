// A route's loading frame drawn in its page's own boxes (#615): the real
// title in its final place, and gray boxes where the page's parts will be,
// built from the same classes so each lands where its element will. The
// status line sits inside the first item's space, so it pushes nothing down.
//
// Only the gray text spans are hidden from assistive technology, and the
// boxes are plain divs, so the status keeps its live region and the title
// is the one heading. Facets beside a wide toolbar and the track grid are
// not drawn: they exist only where an event has formats or tracks.
import { dayLabel } from 'shared/dayLabel';
import { getEventPhase } from 'shared/config/lifecycle';
import { resolveAvatarStyle, resolveRoomView } from 'shared/themeAppearance';
import { useParams } from 'react-router';
import { speakerShelf } from '@generated/scheduleData.js';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePageLook } from './homeLook.js';
import { useProfile } from '../contexts/ProfileContext.jsx';
import SystemPage from './SystemPage.jsx';
import EventHero from './EventHero.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import Marginalia from './editorial/Marginalia.jsx';
import Rule from './editorial/Rule.jsx';
import { PlateNumber } from './editorial/Plate.jsx';
import { buildNameplate } from './editorial/Nameplate.jsx';
import { useOptionalTheme } from './editorial/Motif.jsx';
import { inputClass, quietActionClass } from './controlClasses.js';
import { demoHero } from '../lib/demoHero.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { formatDayDate, openingDayId, readerZone, zonedDateTime, zoneLabel, zoneLine } from '../lib/eventTime.js';
import { useMediaQuery, WIDE_VIEWPORT } from '../lib/viewport.js';
import { savedChoice } from '../lib/eventBrowserState.js';
import { resolveTracks } from '../lib/scheduleTracks.js';
import { scheduleTitle, speakersTitle } from '../lib/pageTitles.js';
import { readServedSpeaker, readSpeakerSnapshot } from '../lib/speakerSnapshot.js';

export const PAGE_SHAPES = new Set(['schedule-page', 'speakers', 'speaker', 'attendees']);

const H1 = 'font-heading text-h1 font-semibold text-text-primary';

/** Gray text at the real words' size and wrap; generated, so not page text. */
export const Label = ({ text }) => <span aria-hidden="true" className="page-shape__label" data-label={text} />;
export const Bar = ({ wide }) => <span aria-hidden="true" className={wide ? 'page-shape__bar' : 'page-shape__bar page-shape__bar--short'} />;
const hasHeadshot = (speaker) => typeof speaker.headshotPath === 'string' && speaker.headshotPath.length > 0;
/** The speaker shelf's shape, for the page and its loading frame. */
export const shelfClass = (framed, arrangement) => (arrangement === 'grid'
  ? `portrait-shelf mt-lg grid gap-x-lg sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4${framed ? ' portrait-shelf--over' : ''}`
  : `portrait-shelf mt-lg${framed ? ' portrait-shelf--beside' : ''}`);
const words = (value) => (typeof value === 'string' ? value : '');
// A drawn face stands in for a missing headshot when the site picks one.
const useDrawsFaces = () => resolveAvatarStyle(useOptionalTheme()) !== 'none';

/**
 * The loaded speakers, as on in-app navigation, or null before the speakers
 * chunk arrives (a direct load).
 */
function useLoadedSpeakers() {
  const { speakers } = usePublicContent();
  return readSpeakerSnapshot() ? speakers : null;
}

export const Control = ({ className, text }) => <span className={`${className} page-shape__control`}><Label text={text ?? ' '} /></span>;

/** A segmented control's outline (forms/SegmentedControl.jsx). */
const Segments = ({ labels }) => (
  <div className="segmented page-shape__control">
    {labels.map((label) => (
      <span key={label} className="segmented__option touch-target inline-flex items-center justify-center px-md py-xs font-data text-caption font-medium">
        <Label text={label} />
      </span>
    ))}
  </div>
);

function ScheduleShape({ status }) {
  const { scheduleData, getSectionBlocks, getPage } = usePublicContent();
  const { eventConfig, features, theme } = useEventConfig();
  const { text, language } = usePublicLanguage();
  const compact = useMediaQuery('(max-width: 639px)');
  const wide = useMediaQuery(WIDE_VIEWPORT);
  const page = getPage?.('schedule');
  const visible = scheduleData.filter((session) => session.visible);
  const params = new URLSearchParams(globalThis.location?.search);
  const days = Array.isArray(eventConfig.days) ? eventConfig.days.filter((day) => day && typeof day.id === 'string') : [];
  const day = days.find((candidate) => candidate.id === params.get('day'))
    ?? days.find((candidate) => candidate.id === openingDayId(days, eventConfig.timezone, new Date()));
  const nameplate = buildNameplate(eventConfig, { language });
  const dateline = [nameplate.dates, nameplate.edition].filter(Boolean).join(' · ');
  const noon = (zone) => zonedDateTime(day?.date, '12:00', zone) ?? undefined;
  const zone = day ? zoneLabel(eventConfig.timezone, noon(eventConfig.timezone)) : null;
  // A reader on another clock gets the time switch (#1733). lib/scheduleZone.js
  // asks for every hour; noon is enough for a frame. In the demo the zone line
  // is as tall as the switch.
  const away = !IS_DEMO && Math.abs(noon(eventConfig.timezone) - noon(readerZone())) > 0;
  const daySessions = visible.filter((session) => session.dayId === day?.id);
  // The facets the page offers: formats from the sessions, tracks from config
  // (lib/scheduleView.js collectFormats, lib/scheduleTracks.js resolveTracks).
  const formats = [...new Set(visible.map((session) => words(session.type)))].filter((type) => type.trim());
  const tracks = resolveTracks(eventConfig).map(({ letter, name }) => [letter, `${letter} · ${name}`]);
  const counted = (label, test) => `${label} (${daySessions.filter(test).length})`;
  const facets = [
    [text('Format', 'Formato'), formats.map((type) => counted(type, (session) => session.type === type))],
    [text('Track', 'Tema'), tracks.map(([letter, label]) => counted(label, (session) => words(session.track).trim().toUpperCase() === letter))],
  ].filter(([, options]) => options.length > 0);
  const filters = facets.length > 0;
  // A link that opens with filters on has their chips over the program (#1734).
  // Only values the page offers count, as lib/scheduleView.js reads them. The
  // demo keeps its filters after the hash, so its build leaves this out.
  const inUse = (key, options) => options.filter(([value]) => params.get(key)?.split(',').includes(value)).map(([, label]) => label);
  const chips = IS_DEMO ? [] : [...inUse('format', formats.map((type) => [type, type])), ...inUse('track', tracks)];
  // The view the page will open in (#1735): the reader's own pick, or the
  // track grid on a wide screen with tracks. "Most saved" is always the list.
  // Rooms are only counted here; lib/scheduleGrid.js names them for the page.
  const rooms = new Set(daySessions.map((session) => session.placeId || words(session.location).trim().toLowerCase()).filter(Boolean)).size;
  const byRoom = rooms > 1 && { room: text('By room', 'Por sala') };
  const plansRooms = resolveRoomView(theme);
  const views = {
    ...(plansRooms && byRoom),
    list: text('List', 'Lista'),
    ...(tracks.length > 0 && { track: text('By track', 'Por tema') }),
    ...byRoom,
  };
  const saved = savedChoice('schedule-view');
  const layout = views[saved] ? saved : plansRooms && views.room ? 'room' : wide && views.track ? 'track' : 'list';
  const grid = layout !== 'list' && !(plansRooms && layout === 'room') && !(params.get('sort') === 'saved' && features.sessionBookmarks);
  const heads = layout === 'room' ? Array(rooms).fill(' ') : tracks.map(([, label]) => label);
  const date = day ? formatDayDate(day, eventConfig.timezone, language) : null;
  const caption = 'font-data text-caption';
  return (
    <SystemPage pageId="schedule" aboveOnly>
      <EventHero compact modePolicy={theme?.mode} image={demoHero(theme, { compact: true }) ?? getSectionBlocks?.('hero')?.find((block) => block.blockType === 'image')} />
      <header className="schedule-page-header">
        <div>
          <h1 lang={page?.publicLanguage} className={H1}>{scheduleTitle(page, text)}</h1>
          {dateline ? <p className={`schedule-dateline mt-xs ${caption}`}><Label text={dateline} /></p> : null}
          {IS_DEMO ? <p className="mt-2xs text-body"><Label text="Selected historical program. Tracks and format chips are demo groupings." /></p> : null}
          {away ? <div className="mt-xs"><Segments labels={['Event time (ET)', 'Your time (PT)']} /></div> : zone ? <p {...zoneLine}><Label text={text(`All times are shown in ${zone}.`, `El programa usa la zona horaria ${zone}.`)} /></p> : null}
          {features.sessionBookmarks ? <p className="legend no-print mt-2xs"><Label text={text('“Saved” is how many attendees bookmarked a session.', '“Guardados” indica cuántas personas guardaron la sesión.')} /></p> : null}
        </div>
      </header>
      {day && visible.length > 0 ? (
        <div className="schedule-screen">
          {days.length > 1 ? (
            <div className="schedule-days mt-sm flex flex-wrap">
              {days.map((each) => (
                <span key={each.id} className={`touch-target inline-flex items-center border-b-strong border-b-transparent px-2xs py-xs font-data text-body${each === day ? ' font-semibold' : ''}`}>
                  <Label text={each.label} />
                  <span className="schedule-day-count"><Label text={String(visible.filter((session) => session.dayId === each.id).length)} /></span>
                </span>
              ))}
            </div>
          ) : null}
          <div className="schedule-controls no-print mt-sm">
            <div className="schedule-toolbar">
              <div className="schedule-search">
                <div className="flex flex-col gap-2xs">
                  <span className={`${caption} font-semibold`}><Label text={text('Search this day', 'Buscar en este día')} /></span>
                  <div className="flex flex-wrap items-center gap-xs"><Control className={`${inputClass} sm:w-auto sm:flex-1`} /></div>
                  <p className={caption}>
                    {!IS_DEMO && (params.get('q')?.trim() || chips.length > 0) ? <Label text={text('Sessions match the selected filters', 'Sesiones con los filtros seleccionados')} /> : null}
                  </p>
                </div>
              </div>
              <div className="schedule-toolbar__actions">
                {features.sessionBookmarks ? (
                  <div className="flex flex-col gap-2xs">
                    <span className={`${caption} font-semibold`}><Label text={text('Sort sessions', 'Ordenar sesiones')} /></span>
                    <Control className={`${inputClass} sm:w-auto page-shape__select`} text={text('Most saved', 'Más guardadas')} />
                  </div>
                ) : null}
                {!compact && (views.track || views.room) ? (
                  <div className="flex flex-col items-start gap-2xs">
                    <span className={`${caption} font-semibold`}><Label text={text('Schedule view', 'Vista del programa')} /></span>
                    <Segments labels={Object.values(views)} />
                  </div>
                ) : null}
                {compact && (filters || views.track || views.room) ? (
                  <span className={`${quietActionClass} schedule-filters-toggle page-shape__control`}>
                    <Label text={text('Filters', 'Filtros')} />
                    <svg className="schedule-filters-toggle__chevron" aria-hidden="true" viewBox="0 0 16 16" />
                  </span>
                ) : null}
                {features.sessionBookmarks ? <Control className={quietActionClass} text={text('My schedule', 'Mi programa')} /> : null}
                {features.icsExport && getEventPhase(eventConfig) !== 'archived' ? <Control className={quietActionClass} text={text('Download schedule (.ics)', 'Descargar el programa (.ics)')} /> : null}
                <Control className={quietActionClass} text={text('Print the schedule', 'Imprimir el programa')} />
                {features.schedulePdf ? <Control className={quietActionClass} text={text('Download schedule (PDF)', 'Descargar el programa (PDF)')} /> : null}
              </div>
            </div>
            {filters && !compact ? (
              <div className="schedule-facets" aria-hidden="true">
                {facets.map(([legend, options]) => (
                  <div key={legend} className="schedule-facet">
                    <fieldset className="flex flex-col gap-xs border-t-hairline border-rule-hairline pt-sm">
                      <legend className={`${caption} font-semibold`}><Label text={legend} /></legend>
                      <div className="flex flex-col">
                        {options.map((option) => (
                          <label key={option} className="touch-target flex items-start gap-sm py-2xs font-body text-body">
                            <span className="relative mt-3xs inline-flex"><span className="control-choice page-shape__control" /></span>
                            <span><Label text={option} /></span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {!IS_DEMO && chips.length > 0 ? (
            <div className="schedule-chips">
              {chips.map((label) => (
                <Control key={label} className={`${quietActionClass} schedule-chip`} text={`${label} ×`} />
              ))}
              <Control className={quietActionClass} text={text('Clear all', 'Quitar todos')} />
            </div>
          ) : null}
          <div className="map-grid mt-md">
            <div aria-hidden="true">
              <SectionHead variant="folio" level={2} title={<Label text={dayLabel(day.label, language)} />}
                folio={<><PlateNumber position={days.indexOf(day) + 1} />{date ? <Label text={date} /> : null}</>} />
              <Marginalia mark="squiggle" className="mt-3xs" />
              {grid ? (
                <div className="mt-sm overflow-x-auto">
                <table className={`schedule-grid${layout === 'room' ? ' schedule-grid--rooms' : ''}`} style={{ '--schedule-columns': heads.length }}>
                  <thead>
                    <tr>
                      <th className="schedule-grid__corner" />
                      {heads.map((label, index) => (
                        <th key={index} className="schedule-grid__head"><span className="touch-target inline-flex w-full items-center"><Label text={label} /></span></th>
                      ))}
                    </tr>
                  </thead>
                </table>
                </div>
              ) : null}
            </div>
            <div className={grid ? 'schedule-route loading-state__placeholder' : 'schedule-route loading-state__placeholder mt-sm'} data-loading-shape="schedule">
              {[0, 1, 2].map((index) => (
                <div key={index} className="loading-state__row">
                  <div className="loading-state__lead" />
                  <div className="loading-state__content">{index ? <div className="loading-state__details" /> : status}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : <div className="mt-lg">{status}</div>}
    </SystemPage>
  );
}

function SpeakersShape({ status }) {
  const { getPage } = usePublicContent();
  const { text } = usePublicLanguage();
  const drawsFaces = useDrawsFaces();
  const loaded = useLoadedSpeakers();
  const page = getPage?.('speakers');
  const look = usePageLook();
  // As many plates as the page draws, up to four, from the speakers when
  // they are loaded and otherwise from the count in the initial snapshot.
  const plates = Math.min((loaded ?? { length: speakerShelf.count }).length, 4);
  // One photo anywhere on the shelf frames every plate, as on the page.
  const frame = drawsFaces || (loaded ? loaded.some(hasHeadshot) : speakerShelf.photos > 0);
  return (
    <SystemPage pageId="speakers" aboveOnly data-page-look={look}>
      {({ arrangement }) => (
        <>
          <h1 lang={page?.publicLanguage} className={H1}>{speakersTitle(page, text)}</h1>
          {plates === 0 ? <div className="mt-lg">{status}</div> : (
            <div className={shelfClass(frame, arrangement)}>
              {Array.from({ length: plates }, (_, index) => (
                <div key={index} className={look ? 'portrait-shelf__plate site-card' : 'portrait-shelf__plate'}>
                  {frame ? <div className="portrait-shelf__frame" /> : null}
                  <div className={frame ? '' : 'mt-xs'}>
                    {index ? (
                      <>
                        <div className="font-heading text-h3 font-semibold"><Bar wide /></div>
                        <p className="mt-2xs font-data text-caption"><Bar /></p>
                      </>
                    ) : status}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </SystemPage>
  );
}

function SpeakerShape({ status }) {
  const { text } = usePublicLanguage();
  const { slug } = useParams();
  const drawsFaces = useDrawsFaces();
  const loaded = useLoadedSpeakers();
  const speaker = loaded ? loaded.find((candidate) => candidate.slug === slug) : IS_DEMO ? null : readServedSpeaker(slug);
  const native = typeof globalThis.navigator?.share === 'function';
  const affiliation = speaker ? [words(speaker.jobTitle), words(speaker.organization)].filter(Boolean).join(', ') : '';
  const socials = speaker?.socialHandles ? Object.entries(speaker.socialHandles) : [];
  return (
    <article className="reading-page">
      <p className="mb-md"><span className="font-data text-caption font-semibold"><Label text={text('← Back to speakers', '← Volver a ponentes')} /></span></p>
      <Rule weight="hairline" />
      <div className="person-head py-sm">
        <div className="flex flex-wrap items-baseline gap-x-sm gap-y-2xs">
          {(speaker ? hasHeadshot(speaker) : speakerShelf.photos > 0) || drawsFaces ? <span className="h-14 w-14 shrink-0 self-center rounded-brand bg-surface-alt" /> : null}
          {/* The name, from the loaded or the served speaker, wrapping as the
              page's does; with neither, one line at its size. */}
          <div className={speaker ? H1 : `${H1} page-shape__name`}>{speaker ? <Label text={words(speaker.displayName)} /> : <Bar wide />}</div>
        </div>
        {/* With no speaker, each line draws as most speakers' pages do (the
            shelf, #1907). */}
        {(speaker ? words(speaker.pronouns) : speakerShelf.pronouns) ? <p className="mt-2xs text-body">{speaker ? <Label text={words(speaker.pronouns)} /> : <Bar />}</p> : null}
        {(speaker ? affiliation : speakerShelf.credit) ? <p className="mt-2xs font-data text-caption">{speaker ? <Label text={affiliation} /> : <Bar wide />}</p> : null}
        {(speaker ? socials.length > 0 : speakerShelf.links) ? (
          <div className="mt-xs flex flex-wrap gap-x-md gap-y-2xs">
            {speaker ? socials.map(([label, handle]) => (
              <span key={label} className="font-data text-caption"><Label text={`${label}: ${handle}`} /></span>
            )) : <span className="font-data text-caption"><Bar /></span>}
          </div>
        ) : null}
        <div className="mt-sm flex flex-wrap items-center gap-xs">
          <Control className={quietActionClass} text={native ? text('Share speaker', 'Compartir perfil') : text('Copy speaker link', 'Copiar enlace al perfil')} />
        </div>
      </div>
      <Rule weight="hairline" />
      <div className="mt-md">{status}</div>
    </article>
  );
}

/** The attendee index's own frame, used by the route and by the page's read. */
export function IndexShape({ status }) {
  return (
    <div className="attendee-index mt-lg">
      <div aria-hidden="true">
        <SectionHead className="attendee-index__letter" variant="folio" level={2} title={<Label text="A" />} />
      </div>
      {Array.from({ length: 10 }, (_, index) => (
        <div key={index} className="attendee-index__entry flex flex-wrap items-baseline gap-x-sm gap-y-3xs">
          {index ? <><span className="page-shape__avatar" /><Bar /></> : status}
        </div>
      ))}
    </div>
  );
}

const drawNoSection = () => null;

function AttendeesShape({ status }) {
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  const { status: profile } = useProfile();
  // A private directory withholds its sections from a signed-out reader, as
  // Attendees does; before auth restores, the profile reads signed-out too.
  const withheld = !IS_DEMO && !features.publicAttendeeProfiles && profile === 'signed-out';
  return (
    <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
      <SystemPage pageId="attendees" aboveOnly renderSection={withheld ? drawNoSection : undefined}>
        <h1 className={H1}>{text('Attendees', 'Asistentes')}</h1>
        {IS_DEMO ? <p className="mt-xs text-body"><Label text={text('A sample of fictional attendees. These profiles show how the directory works.', 'Una muestra de asistentes ficticios. Estos perfiles muestran cómo funciona el directorio.')} /></p> : null}
        <IndexShape status={status} />
      </SystemPage>
      <div />
    </div>
  );
}

const SHAPE_VIEWS = { 'schedule-page': ScheduleShape, speakers: SpeakersShape, speaker: SpeakerShape, attendees: AttendeesShape };

// The feature each page needs. With it off, the page shows only its
// unavailable state, so the frame draws none of the client's content.
const SHAPE_FEATURES = { 'schedule-page': 'schedule', speakers: 'speakers', speaker: 'speakers', attendees: 'attendeeDirectory' };

export default function PageShape({ shape, status }) {
  const { features } = useEventConfig();
  const View = SHAPE_VIEWS[shape];
  return features[SHAPE_FEATURES[shape]] ? <View status={status} /> : <div className="py-xl">{status}</div>;
}
