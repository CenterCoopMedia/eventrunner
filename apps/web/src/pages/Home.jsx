// Home owns the visible hero heading, CMS actions, and optional artwork.
// Other CMS sections stay in their authored order through SystemPage.
import { dayLabel } from 'shared/dayLabel';
import { lazy, Suspense, useId, useState } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import SystemPage from '../components/SystemPage.jsx';
import CtaBlock from '../components/blocks/CtaBlock.jsx';
import { TICKET_ROW_ALIGN_CLASSES, secondaryActionClass } from '../components/controlClasses.js';
import { useHomePhase } from '../lib/useHomePhase.js';
import { usePitchCallOpen } from '../lib/usePitchCallOpen.js';
import EventCountdown, { countdownDraws } from '../components/EventCountdown.jsx';
import InfoCards, { groupIntoCards } from '../components/InfoCards.jsx';
import EventHero from '../components/EventHero.jsx';
import { demoHero } from '../lib/demoHero.js';
import { uploadedBrandingSrc } from '../lib/mediaSource.js';
import { storedImageSize } from '../lib/storedImageSize.js';
import { THEME_HERO_LOGOS, resolveHeroLayout, resolveHomeLook, resolveHomeForm, resolveSiteStyle } from 'shared/themeAppearance';
import { buildNameplate } from '../components/editorial/Nameplate.jsx';
import LiveUpdatesCard from '../components/LiveUpdatesCard.jsx';
import {
  RegistrationLink, useRegistrationLink,
} from '../components/RegistrationAction.jsx';
import TicketPrice from '../components/TicketPrice.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { sectionNaming } from '../components/sectionNaming.jsx';
import SectionEditLink from '../components/SectionEditLink.jsx';
import { SponsorStrip } from '../components/SponsorWall.jsx';
import HistorySection from '../components/HistorySection.jsx';
import HomeFigures from '../components/HomeFigures.jsx';
import { HomeLookContext, useHomeLook } from '../components/homeLook.js';
import { sectionLayoutOf } from '../lib/pageLayout.js';
import { withoutSwitchedOffLinks } from '../lib/linkTargets.js';
import { eventDateRangeLabel, formatDayDate, formatDayHours } from '../lib/eventTime.js';
import { SEED_WHEN_PLACEHOLDER, isStarterContent } from 'shared/seed';

// Its code stays out of the first script. The page is complete without it, so
// a chunk that does not load draws nothing.
const OnNow = lazy(() => import('../components/OnNow.jsx').catch(() => ({ default: () => null })));

/**
 * Whether each day can carry its place in the event as a large figure. Not
 * where a label has another number of its own ("Day 1" after a preconference
 * day, "March 15"): two numbers on one card would disagree.
 */
function daysAreNumbered(days) {
  return days.length > 1 && days.every((day, index) => {
    const own = /\d+/.exec(day.label ?? '');
    return !own || Number(own[0]) === index + 1;
  });
}

/**
 * The one composed moment on the first screen: three equal cells across the
 * stage — the dates, the key facts, and the clock — separated by a hairline
 * in the gutter, each opening on its own section boundary. Below `lg` the
 * row stacks and each cell's own rule is what separates it.
 *
 * Exported so the specimen book draws this row rather than a copy of it.
 * The book is where a reviewer sees the composition in six styles, and a
 * copy would be the one version of it nobody keeps in step.
 *
 * A cell that has nothing to say is not drawn, so the row is a row of two
 * or of one where the event has not recorded its days, the operator has
 * turned the dates off (the home page's `hideDates`, issue #1574) or has
 * not written the facts. A row with no cell at all draws nothing.
 *
 * `action` is the control of the section the row stands for (issue #198):
 * it sits in the facts cell's head, or after the row when that cell is not
 * drawn, so the row keeps it either way.
 *
 * @param {{
 *   days: object[],
 *   timezone?: string,
 *   eventConfig: object,
 *   facts: { id: string, title: string, titleHidden?: boolean, cards: object[], action?: import('react').ReactNode } | null,
 *   action?: import('react').ReactNode,
 *   className?: string,
 * }} props
 */
export function SummaryRow({ days, timezone, eventConfig, facts, action = null, className = '' }) {
  const { language, text } = usePublicLanguage();
  const uid = useId();
  const clock = countdownDraws(eventConfig);
  const cards = useHomeLook();
  const rowClass = ['stage-row', className].filter(Boolean).join(' ');
  if (days.length === 0 && !facts && !clock) return cards ? <HomeFigures days={0} row={rowClass} action={action} /> : null;
  const factsNaming = facts ? sectionNaming({ id: facts.id, title: facts.title, lang: facts.language, hidden: facts.titleHidden }, uid) : null;
  const row = (
    <div className={rowClass}>
      {/* The dates as a ruled list, not a set of cards: the label in the
          heading face, the day's date and hours in the mono face so the
          figures line up as a column (brief §2.1, §3.2). */}
      {days.length === 0 ? null : (
        <section aria-labelledby="event-days" data-reveal="">
          <SectionHead level={2} id="event-days" title={text('Dates', 'Fechas')} />
          <ul className={cards ? 'home-days' : 'mt-sm'} data-numbered={(cards && daysAreNumbered(days)) || undefined}>
            {days.map((day) => {
              // A style can draw the day of the month as a figure, over the
              // weekday and in place of the name that setup gave the day.
              const date = formatDayDate(day, timezone, language);
              const [weekday, ...rest] = (date ?? `${day.date ?? ''}`).split(/(?=,)/);
              return (
              <li
                key={day.id}
                className={cards ? 'site-card home-day' : 'flex flex-wrap items-baseline justify-between gap-x-md gap-y-3xs border-t-hairline border-t-rule-hairline py-sm'}
                style={cards && date ? { '--day': Number(day.date.slice(8, 10)) } : undefined}
              >
                <h3 className="font-heading text-h3 font-semibold text-text-primary" data-setup-label={(cards && dayLabel(day.label, 'es') !== day.label) || undefined}>
                  {dayLabel(day.label, language)}
                </h3>
                <p className={cards ? 'text-body text-text-secondary' : 'font-mono text-caption text-text-secondary'}>
                  <time dateTime={day.date}>{weekday}<span>{rest}</span></time>
                  {cards ? <br /> : null}
                  {day.startTime && day.endTime
                    ? `${cards ? '' : ' · '}${formatDayHours(day.startTime, day.endTime, language) ?? `${day.startTime}–${day.endTime}`}`
                    : null}
                </p>
              </li>
              );
            })}
          </ul>
        </section>
      )}
      {cards ? <HomeFigures days={days.length} /> : null}
      {facts ? (
        <section {...factsNaming.section} data-reveal="">
          {factsNaming.name}
          {facts.titleHidden ? null : <SectionHead level={2} id={facts.id} title={facts.title} lang={facts.language} action={facts.action} />}
          <div className="mt-sm">
            {/* One cell wide, so the cards run down it rather than across
                a track that cannot hold three of them. */}
            <InfoCards cards={facts.cards} columns={cards ? 'auto' : 'single'} />
          </div>
          {facts.titleHidden && facts.action ? <div className="mt-sm">{facts.action}</div> : null}
        </section>
      ) : null}
      <EventCountdown eventConfig={eventConfig} />
    </div>
  );
  if (facts || !action) return row;
  return (
    <>
      {row}
      {action}
    </>
  );
}

/**
 * The seeded When fact reads the dates live.
 *
 * The seed writes the event's date range into `info__when` so the card is
 * right the moment init runs (scripts/lib/seed.cjs), and the Dates list
 * beside it reads config/event live — so the moment an operator moved a day,
 * the two disagreed (adversarial review of the 2026-09-10 wave). While the
 * fact is still the SEED'S (`seeded: true`, the flag the CMS clears on the
 * first edit, §5.4), its value is the live range; once an operator has
 * edited it, it reads as they wrote it. Keyed on the seed's own field id,
 * which is the seed's contract with this page and nothing an operator types.
 *
 * @param {object} block
 * @param {object} eventConfig
 * @returns {object}
 */
export function withLiveDates(block, eventConfig, language) {
  if (block?.blockType !== 'fact' || block.seeded !== true || block.field !== 'when') return block;
  const live = eventDateRangeLabel(eventConfig, language);
  if (live) return { ...block, value: live };
  // The settings state a day list that holds no date: the dates are not
  // set, so the card says what the seed would write now, never the range
  // init copied in (connector review of PR 270). Settings with no day list
  // at all keep the stored value.
  return Array.isArray(eventConfig?.days) ? { ...block, value: SEED_WHEN_PLACEHOLDER } : block;
}

export default function Home() {
  const { language, text } = usePublicLanguage();
  const { eventConfig, features, theme } = useEventConfig();
  const { pages, getPage, getSectionBlocks, getBlock, source, contentSource, pageHasTimelineBlock } = useContent();
  const registrationAction = useRegistrationLink();
  const homePhase = useHomePhase();
  // A call with no deadline stays open until staff close it. The home page
  // stops asking for sessions once the event starts.
  const pitchOpen = usePitchCallOpen() && !homePhase.started;

  const page = getPage('home') ?? getPage('/');
  const showNow = homePhase.running && page?.showNow === true;
  // A page that opens with On now waits for its code behind the page's own
  // loading state, so nothing moves. One that gains it later does not hide.
  const [opensWithNow] = useState(showNow);
  const title = getBlock('hero', 'title');

  if (!page && !title) {
    return (
      <EmptyState
        page
        title="This site has no content yet"
        description="Once an editor publishes the home page, it appears here."
      />
    );
  }

  const subtitle = getBlock('hero', 'subtitle');
  // The stored hero title is this page's heading. Where an editor has not
  // written one, the event's own name stands in — the page states what the
  // data says and never invents a headline of its own.
  const leadTitle =
    typeof title?.value === 'string' && title.value.trim()
      ? title.value
      : eventConfig.name;
  // config/event is runtime data, so the tagline may arrive as an empty
  // string. Test for content, not for the type: an empty string would
  // otherwise render an empty paragraph and its margin as a stray gap.
  const tagline =
    typeof eventConfig.tagline === 'string' && eventConfig.tagline.trim()
      ? eventConfig.tagline
      : null;
  const heroBlocks = getSectionBlocks('hero');
  // An action that leads to a section that is off, or to a page that is not
  // public, is not drawn, and is not counted either, so a lead whose only
  // action leads there draws no empty action row (lib/linkTargets.js).
  const heroCtas = withoutSwitchedOffLinks(heroBlocks, features, pages).filter((block) => block.blockType === 'cta');
  const [phaseCta] = withoutSwitchedOffLinks(homePhase.cta ? [homePhase.cta] : [], features, pages);
  // Every hero text block the editor accepts is drawn (#1571): the title as
  // the heading, then the subtitle, then any other text in the editor's order.
  const heroTexts = [
    subtitle,
    ...heroBlocks.filter((block) => block.blockType === 'text' && block.field !== 'title' && block.field !== 'subtitle'),
  ].filter((block) => typeof block?.value === 'string' && block.value.trim());
  // config/event is runtime data, so `days` may arrive as anything.
  const days = Array.isArray(eventConfig.days) ? eventConfig.days : [];
  // The days the summary row lists. An operator who turned the dates off
  // in the page editor gets none here; the event days themselves, the
  // schedule and the lead's date line still read `days` (issue #1574).
  const listedDays = page?.hideDates === true ? [] : days;
  // Where the summary row is drawn. The row belongs to the key facts
  // section, so it renders in that section's own place (renderHomeSection
  // below). A page whose operator never had that section — or has deleted
  // it — still has dates and a clock to state, so the core draws the row
  // itself in that one case, with two cells instead of three.
  const hasFactsSection = (page?.sections ?? []).some((section) => section?.id === 'info');
  // THREE SECTIONS THIS PAGE DRAWS ITSELF, AND ALL STAY IN THE OPERATOR'S
  // ORDER. None is a list of blocks the generic renderer can draw — the
  // key facts group is an arrangement of its section's blocks (M7 issue 9),
  // the sponsor strip reads cmsOrganizations entirely (M7 issue 10), and
  // the history section adds the cmsTimeline editions (issue #194) —
  // but "the page draws it" used to mean "excluded from the section list
  // and rendered at a fixed point in the core", which silently took both
  // out of the ordering. An operator could drag either one anywhere in the
  // admin, or move it to another slot, and nothing on the page moved.
  //
  // `renderSection` replaces only what is drawn INSIDE a section's own
  // place. Every other section gets `undefined` and renders exactly as it
  // did before, and any of these deleted from the page document is simply
  // gone, like any other deleted section.
  // Each receives the section's edit link (issue #198) and draws it in its
  // own head, the way the default draw does. The key facts row with no card
  // has no head of its own, so its link sits after the row.
  const hasTimelineBlock = pageHasTimelineBlock(page);
  const renderHomeSection = (section, blocks, editLink) => {
    if (section.id === 'info') {
      // Read with starter text kept, not from `blocks`: the seeded When
      // fact holds starter text until it is filled from the event's dates
      // here, so the starter check runs after that, not before. The seeded
      // When fact stays out while the event has days, even with the Dates
      // list turned off: off takes the dates out of the row (issue #1574).
      // It stays as a fact with nothing to draw, so it still opens its card
      // and the lines written under it do not join the card above (#1577).
      const infoBlocks = getSectionBlocks('info', { keepStarter: true });
      // Grouped before the section is opened, because a section whose
      // blocks are all of some type this arrangement does not draw would
      // otherwise print its heading over nothing.
      const cards = groupIntoCards(
        infoBlocks
          .map((block) =>
            days.length > 0 && block.blockType === 'fact' && block.seeded === true && block.field === 'when'
              ? { id: block.id, section: block.section, field: block.field, blockType: 'fact' }
              : withLiveDates(block, eventConfig, language),
          )
          .filter((block) => !isStarterContent(block)),
      );
      // THE KEY FACTS ARE ONE CELL OF THE SUMMARY ROW, and the row is drawn
      // HERE, in this section's own place in the operator's order. Moving
      // the section in the admin moves the whole row, which is the control
      // the operator already has; excluding the section and drawing the row
      // at a fixed point in the core would make that control look like it
      // works and do nothing.
      return (
        <SummaryRow
          className="page-section"
          days={listedDays}
          timezone={eventConfig.timezone}
          eventConfig={eventConfig}
          facts={cards.length ? { id: `section-${section.id}`, title: section.label, titleHidden: section.hideLabel === true, language: section.publicLanguage, cards, action: editLink } : null}
          action={
            <SectionEditLink pageId={page.id} sectionId={section.id} label={section.label} className="mt-sm" />
          }
        />
      );
    }
    if (section.id === 'sponsors') {
      // The feature is off: no strip, and no empty heading standing in for
      // one either.
      if (!features?.sponsors) return null;
      // The section's one text block is an optional line above the wall.
      // Tested for content, not for the type: an editor who cleared it
      // leaves an empty string behind, and an empty paragraph renders as
      // its own margin — a stray gap between the heading and the wall.
      const lede = blocks.find(
        (block) =>
          block.blockType === 'text' && typeof block.value === 'string' && block.value.trim(),
      );
      return (
        <SponsorStrip
          id={`section-${section.id}`}
          title={section.label}
          lang={section.publicLanguage}
          titleHidden={section.hideLabel === true}
          lede={lede?.value ?? null}
          action={editLink}
        />
      );
    }
    if (section.id === 'history') {
      // The section's own blocks, then the past editions from the Timeline
      // list (issue #194), in this section's own place in the order.
      return (
        <HistorySection
          id={`section-${section.id}`}
          title={section.label}
          lang={section.publicLanguage}
          titleHidden={section.hideLabel === true}
          blocks={blocks}
          layout={sectionLayoutOf(section)}
          action={editLink}
          showTimeline={!hasTimelineBlock}
        />
      );
    }
    return undefined;
  };
  // One lead image at most. An editor who stores several images in the
  // opening section gets the first one, never a gallery.
  const lead = heroBlocks.find((block) => block.blockType === 'image') ?? null;
  // The lead is the core, so its section's edit link is drawn here, last in
  // the lead, and only where the page states a hero section to open.
  const heroSection = (page?.sections ?? []).find((section) => section?.id === 'hero');
  const plate = buildNameplate(eventConfig, { language });
  const homeLook = resolveHomeLook(theme);
  const homeForm = resolveHomeForm(theme);

  // The content-specific signal distinguishes the cmsContent listener
  // from other live collections that may still show snapshot text.
  //
  // The lead is the core (brief §6.2), so the `hero` section is the core's
  // own and never renders again as a slot section. Every other section
  // this page draws itself is drawn through `renderSection`, in its own
  // place in the operator's order.
  //
  // The `footer` section is not this page's to draw at all: it holds the
  // grouped links the site footer renders on every page (Layout.jsx,
  // FooterLinkGroups). Drawn here too, it printed a "Footer links"
  // heading in the home body (launch rehearsal, v1280-home.png).
  return (
    <HomeLookContext.Provider value={homeLook}>
    <SystemPage
      pageId={['home', '/']}
      exclude={['hero', 'footer']}
      renderSection={renderHomeSection}
      data-content-source={source}
      data-cms-content-source={contentSource}
      data-home-look={homeLook === 'plain' ? undefined : homeLook}
      data-home-form={homeForm ?? undefined}
    >
      <section
        {...(leadTitle ? { 'aria-labelledby': 'hero-title' } : { 'aria-label': 'Introduction' })}
      >
        <EventHero
          name={title?.publicLanguage && title.value === leadTitle ? <span lang={title.publicLanguage}>{leadTitle}</span> : leadTitle}
          nameAs="h1"
          nameId="hero-title"
          dates={plate.dates}
          place={plate.edition}
          tagline={tagline}
          image={demoHero(theme) ?? lead}
          modePolicy={theme?.mode}
          logo={uploadedBrandingSrc(theme?.logos?.primary)}
          logoSize={storedImageSize(theme?.logos?.primary)}
          logoPlacement={THEME_HERO_LOGOS.includes(theme?.heroLogo) ? theme.heroLogo : 'off'}
          {...resolveHeroLayout(theme)}
          siteStyle={resolveSiteStyle(theme)}
          accentWords={theme?.headlineAccentWords}
          accentOwnLine={theme?.headlineAccentOwnLine}
          form={homeForm}
          scrollCueTarget="home-content"
        >
          {homePhase.line ? <p className="mt-md text-body font-semibold text-text-primary text-pretty">{homePhase.line}</p> : null}
          {heroTexts.map((block) => (
            <p key={`${block.section}__${block.field}`} lang={block.publicLanguage} className="mt-sm text-body text-text-secondary text-pretty">{block.value}</p>
          ))}
          {phaseCta || registrationAction || heroCtas.length || pitchOpen ? (
            <div className={`no-print mt-lg flex flex-wrap gap-sm ${TICKET_ROW_ALIGN_CLASSES[registrationAction?.button?.align] ?? ''}`.trimEnd()}>
              {phaseCta ? <CtaBlock block={phaseCta} /> : null}
              <RegistrationLink action={registrationAction} placement="lead" />
              <TicketPrice action={registrationAction} />
              {heroCtas.map((block) => <CtaBlock key={`${block.section}__${block.field}`} block={block} />)}
              {pitchOpen ? <Link to="/pitch" className={secondaryActionClass}>{text('Pitch a session', 'Proponer una sesión')}</Link> : null}
            </div>
          ) : null}
          {heroSection ? (
            <SectionEditLink pageId={page.id} sectionId="hero" label={heroSection.label} className="mt-sm" />
          ) : null}
        </EventHero>
      </section>
      <span id="home-content" tabIndex={-1} />

      {showNow ? (opensWithNow ? <OnNow /> : <Suspense fallback={null}><OnNow /></Suspense>) : null}

      {features?.liveUpdates ? (
        <div className="my-xl">
          <LiveUpdatesCard brief />
        </div>
      ) : null}

      {hasFactsSection ? null : (
        <SummaryRow
          className="page-section"
          days={listedDays}
          timezone={eventConfig.timezone}
          eventConfig={eventConfig}
          facts={null}
        />
      )}
    </SystemPage>
    </HomeLookContext.Provider>
  );
}
