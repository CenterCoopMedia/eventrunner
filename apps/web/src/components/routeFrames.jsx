import { useContext } from 'react';
import { useLocation, useParams } from 'react-router';
import { pageHeading } from 'shared/page';
import { VENUE_MAP_PAGE_ID } from 'shared/venue';
import { siteHasRoute } from 'shared/routing';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { useContent } from '../contexts/ContentContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { longestWord } from '../lib/longestWord.js';
import { registrationEnded } from '../lib/registrationAvailability.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { RouteWaitContext } from '../lib/routeLoading.jsx';
import { imageBoxStyle, storedImageSize } from '../lib/storedImageSize.js';
import LoadingState from './LoadingState.jsx';
import SystemPage from './SystemPage.jsx';
import { Bar, Control, Label } from './PageShape.jsx';
import { usePageLook } from './homeLook.js';

export { default as PageShape, PAGE_SHAPES } from './PageShape.jsx';
import { primaryActionClass, secondaryActionClass } from './controlClasses.js';
import { backToSponsors, updatesTitle } from '../lib/pageTitles.js';

// A page whose first wait sits under its own heading, or in its own column,
// names that frame here. The route's chunk fallback draws its figure inside
// the same frame, so when the page takes over, its wait appears in the same
// place instead of jumping (issue 1090). routeFrames.test.jsx checks that
// each route's fallback and its page's first wait share one frame.
const H1 = 'font-heading text-h1 font-semibold text-text-primary';

function Narrow({ heading, gap = false, className = 'mx-auto max-w-md', children }) {
  return (
    <article className={className}>
      <h1 className={H1}>{heading}</h1>
      {gap ? <div className="mt-lg">{children}</div> : children}
    </article>
  );
}

function SignInFrame({ children }) {
  const { text } = usePublicLanguage();
  return <Narrow className="reading-page mx-auto max-w-md" heading={text('Sign in', 'Iniciar sesión')}>{children}</Narrow>;
}

function InvitationFrame({ children }) {
  const { text } = usePublicLanguage();
  return <Narrow heading={text('Your invitation', 'Tu invitación')} gap>{children}</Narrow>;
}

function ClaimFrame({ children }) {
  const { text } = usePublicLanguage();
  return <Narrow heading={text('Claim your ticket', 'Reclama tu entrada')}>{children}</Narrow>;
}

function PitchFrame({ children }) {
  const { text } = usePublicLanguage();
  const { eventConfig: event } = useEventConfig();
  return (
    <article className="w-full space-y-lg">
      <header className="space-y-sm">
        <h1 className={H1}>{text('Pitch a session', 'Propón una sesión')}</h1>
        <p className="text-lead text-text-secondary">{text(
          `Share an idea for ${event.shortName}. Tell the organizers what people will learn and how you will involve them.`,
          `Comparte una idea para ${event.shortName}. Cuenta a los organizadores qué va a aprender la gente y cómo va a participar.`,
        )}</p>
        <section className="space-y-xs border-t-hairline border-rule-hairline pt-sm">
          <h2 className="sr-only">{text('Call for sessions', 'Convocatoria de sesiones')}</h2>
          {children}
        </section>
      </header>
    </article>
  );
}

// The tops of the pages that draw their title themselves. A title the page
// reads from a record (a session, an update, a person) is gray text at its
// wrap when the content is already loaded, and a bar until it is. Lines the
// page writes from its data are bars; its fixed words are gray text.
const H1_PLAIN = 'font-heading text-h1 font-semibold';
const Title = ({ text, className = H1 }) => <div className={className}>{text ? <Label text={text} /> : <Bar wide />}</div>;
const Line = ({ className = 'mt-2xs font-data text-caption', text }) => <p className={className}>{text ? <Label text={text} /> : <Bar />}</p>;
const Back = ({ text }) => <p className="mb-md"><span className="font-data text-caption font-semibold"><Label text={text} /></span></p>;
const Below = ({ gap = 'mt-lg', children }) => <div className={gap}>{children}</div>;
const ACCOUNT_PAGE = 'min-w-0 space-y-lg text-body text-text-primary';

function SessionFrame({ children }) {
  const { scheduleData = [] } = usePublicContent();
  const { sessionId } = useParams();
  const { text } = usePublicLanguage();
  const session = scheduleData.find((each) => each.id === sessionId && each.visible);
  return (
    <article>
      <Back text={text('← Back to the schedule', '← Volver al programa')} />
      <header className="session-head">
        <div className="[container-type:inline-size] flex flex-wrap items-baseline gap-x-sm gap-y-2xs">
          <div style={{ '--title-word-chars': longestWord(session?.title) }} className="title-fits-words font-heading font-semibold">{session?.title ? <Label text={session.title} /> : <Bar wide />}</div>
        </div>
        <Line className="session-head__when mt-2xs min-w-40 font-data text-caption" />
      </header>
      <Below>{children}</Below>
    </article>
  );
}

function UpdateFrame({ children }) {
  const { updates = [] } = useContent();
  const { text } = usePublicLanguage();
  const { id } = useParams();
  return (
    <article className="reading-page">
      <Back text={text('← Back to updates', '← Volver a novedades')} />
      <header className="reading-head"><Title text={updates.find((update) => update.id === id)?.title} /><Line className="mt-2xs min-w-40 font-data text-caption" /></header>
      <Below>{children}</Below>
    </article>
  );
}

function UpdatesFrame({ children }) {
  const { getPage } = usePublicContent();
  const { text } = usePublicLanguage();
  const page = getPage?.('updates');
  return (
    <SystemPage pageId="updates" aboveOnly className="reading-page">
      <h1 lang={page?.publicLanguage} className={H1}>{updatesTitle(page, text)}</h1>
      <div className="update-feed mt-lg">{children}</div>
    </SystemPage>
  );
}

function SponsorsFrame({ children }) {
  const { getPage } = usePublicContent();
  const { text } = usePublicLanguage();
  const look = usePageLook();
  const page = getPage?.('sponsors');
  return (
    <SystemPage pageId="sponsors" aboveOnly data-page-look={look}>
      <h1 lang={page?.publicLanguage} className={H1}>{pageHeading(page) || text('Sponsors', 'Patrocinadores')}</h1>
      {children}
    </SystemPage>
  );
}

function SponsorFrame({ children }) {
  const { organizationsData = [], getPage } = usePublicContent();
  const { text } = usePublicLanguage();
  const { slug } = useParams();
  const org = organizationsData.find((item) => item.id === slug);
  return (
    <article className="reading-page">
      <span className="font-data text-caption"><Label text={`← ${backToSponsors(getPage?.('sponsors'), text)}`} /></span>
      <header className="reading-head mt-lg">
        {org?.logoPath ? <div className="mb-lg max-w-sm"><div className="sponsor-logo max-h-40 bg-surface-alt" style={imageBoxStyle(storedImageSize(org.logoPath), '10rem') ?? { width: '100%', height: '10rem' }} /></div> : null}
        <Title text={org?.name} />
      </header>
      <Below>{children}</Below>
    </article>
  );
}

// A site page (the catch-all route) is known before its code loads: its
// heading is drawn as the page draws it. An address with no page waits plain.
function ContentFrame({ children }) {
  const { getPublicPage } = usePublicContent();
  const { features } = useEventConfig();
  const { pathname } = useLocation();
  const look = usePageLook();
  const page = getPublicPage?.(pathname, features);
  return page ? <article className="reading-page" data-page-look={page.id === VENUE_MAP_PAGE_ID ? look : undefined}><h1 lang={page.publicLanguage} className={`pb-lg ${H1}`}>{pageHeading(page)}</h1>{children}</article> : children;
}

// An account page whose fixed intro and refresh button sit above its wait.
// Each argument is [English, Spanish].
const AccountFrame = (heading, intro, action) => function AccountPage({ children }) {
  const { text } = usePublicLanguage();
  return (
    <article className={ACCOUNT_PAGE}>
      <h1 className={H1_PLAIN}>{text(...heading)}</h1>
      {intro ? <div className="space-y-sm"><p><Label text={text(...intro)} /></p><Control className={secondaryActionClass} text={text(...action)} /></div> : null}
      {children}
    </article>
  );
};

// A stepped form page: title and intro over the steps, with their Spanish when the page has it.
const StepsFrame = (heading, intro, headingEs = heading, introEs = intro) => function StepsPage({ children }) {
  const { text } = usePublicLanguage();
  return (
    <article className="w-full space-y-lg">
      <header className="space-y-xs"><h1 className={`wrap-anywhere ${H1}`}>{text(heading, headingEs)}</h1><p className="text-body"><Label text={text(intro, introEs)} /></p></header>
      {children}
    </article>
  );
};

function ProfileFrame({ children }) {
  const { needsProfileSetup } = useProfile();
  const { text } = usePublicLanguage();
  return <article className="w-full"><h1 className={H1}>{needsProfileSetup ? text('Complete your profile', 'Completa tu perfil') : text('Your profile', 'Tu perfil')}</h1><Line className="mt-xs text-body" /><Below gap="mt-xl">{children}</Below></article>;
}

// An event past registration shows its closed page under "Tickets".
function TicketsFrame({ children }) {
  const { eventConfig } = useEventConfig();
  const { text } = usePublicLanguage();
  const look = usePageLook();
  if (!isReadOnlyDemo(eventConfig) && registrationEnded(eventConfig, new Date())) return <article className="space-y-md" data-page-look={look}><h1 className={H1}>{text('Tickets', 'Entradas')}</h1>{children}</article>;
  return <article className="space-y-md" data-page-look={look}><div className="space-y-xs"><h1 className={H1}>{text('Get tickets', 'Obtén entradas')}</h1></div>{children}</article>;
}

function MyScheduleFrame({ children }) {
  const { text } = usePublicLanguage();
  return (
    <article>
      <header className="flex flex-wrap items-baseline justify-between gap-md"><div><h1 className={H1}>{text('My schedule', 'Mi programa')}</h1><Line /></div></header>
      <Below>{children}</Below>
    </article>
  );
}

function DashboardFrame({ children }) {
  const { features } = useEventConfig();
  const { text } = usePublicLanguage();
  return <article><header><h1 className={H1}>{text('Dashboard', 'Panel personal')}</h1><Line className="mt-xs text-body" />{siteHasRoute('tickets/mine', features) ? <Control className={`${primaryActionClass} mt-md`} text={text('Your tickets', 'Tus entradas')} /> : null}</header><Below gap="mt-xl">{children}</Below></article>;
}

function ThreadFrame({ children }) {
  const { text } = usePublicLanguage();
  return (
    <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
      <article>
        <span className="touch-target inline-flex items-center font-data text-caption font-medium"><Label text={text('Back to the attendee feed', 'Volver al muro de asistentes')} /></span>
        <h1 className={`mt-sm ${H1}`}>{text('Thread', 'Conversación')}</h1>
        <div className="mt-md">{children}</div>
      </article>
    </div>
  );
}

// `rows` and `inline` match the page's own wait, so its rows and padding
// are the fallback's too. `feature` names the switches the page needs: with
// one off, the page shows only its unavailable state, so its frame draws
// none of the page's content (InFrame).
export const ROUTE_FRAMES = {
  signin: { Frame: SignInFrame, rows: 0 },
  claim: { Frame: ClaimFrame, rows: 0 },
  invitation: { Frame: InvitationFrame },
  speakerDashboard: { Frame: ({ children }) => <div className="mt-lg">{children}</div> },
  pitch: { Frame: PitchFrame, rows: 0, inline: true },
  session: { Frame: SessionFrame, feature: 'schedule' },
  updates: { Frame: UpdatesFrame, feature: 'updates' },
  update: { Frame: UpdateFrame, feature: 'updates' },
  sponsors: { Frame: SponsorsFrame, feature: 'sponsors' },
  sponsor: { Frame: SponsorFrame, feature: 'sponsors' },
  content: { Frame: ContentFrame },
  tickets: { Frame: TicketsFrame, rows: 0 },
  order: { Frame: AccountFrame(['Order status', 'Estado del pedido']), rows: 0 },
  myTickets: { Frame: AccountFrame(['Your tickets', 'Tus entradas']), rows: 0 },
  changeRequests: { Frame: AccountFrame(['Your change requests', 'Tus solicitudes de cambio'], ['Only you and the event team can see these requests.', 'Solo tú y el equipo del evento pueden ver estas solicitudes.'], ['Refresh', 'Actualizar']), rows: 0 },
  speakerProfile: { Frame: StepsFrame('Your speaker profile', 'This is what appears on the public programme once an organizer approves it. Each step saves when you select Next.', 'Tu perfil de ponente', 'Esto es lo que aparece en el programa público cuando el equipo del evento lo aprueba. Cada paso se guarda cuando eliges Siguiente.') },
  registration: { Frame: StepsFrame('Complete your registration', 'The organizers ask everyone attending a few questions. Each step saves when you move on.', 'Completa tu inscripción', 'Los organizadores hacen algunas preguntas a cada asistente. Cada paso se guarda cuando avanzas.') },
  profile: { Frame: ProfileFrame },
  organization: { Frame: ({ children }) => <article className="w-full"><Title /><Line className="mt-xs text-body" /><Below>{children}</Below></article> },
  dashboard: { Frame: DashboardFrame },
  attendee: {
    Frame: ({ children }) => (
      <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
        <article className="min-w-0">
          <div className="flex items-start gap-sm"><span className="avatar avatar--lg" /><div className="min-w-0"><Title className={`break-words ${H1}`} /><Line /></div></div>
          <Below>{children}</Below>
        </article>
      </div>
    ),
    feature: 'attendeeDirectory',
  },
  thread: {
    Frame: ThreadFrame,
    feature: ['socialFeed', 'attendeeDirectory'],
  },
  sharedSchedule: { Frame: ({ children }) => <article><header><Title /><Line /></header><Below>{children}</Below></article>, feature: 'schedule' },
  mySchedule: { Frame: MyScheduleFrame, feature: ['schedule', 'sessionBookmarks'] },
};

/**
 * A page's own wait before it can draw its top (an account check, its
 * record's read), in the route's frame: the chunk fallback, the auth check
 * and this wait then draw the same boxes, and the page's top lands on them.
 */
export function PageWait({ label, ...more }) {
  const wait = useContext(RouteWaitContext);
  return wait ? wait(label, more) : <div className="mt-lg"><LoadingState pageLoad label={label} {...more} /></div>;
}

// A wait drawn before the page's own (the chunk fallback, the auth check)
// goes inside the route's frame, so the figure stays put at each handover.
export function InFrame({ frame, children }) {
  if (!frame) return children;
  return frame.feature ? <FeatureFrame frame={frame}>{children}</FeatureFrame> : <frame.Frame>{children}</frame.Frame>;
}

function FeatureFrame({ frame, children }) {
  const { features } = useEventConfig();
  return [frame.feature].flat().every((name) => features[name]) ? <frame.Frame>{children}</frame.Frame> : children;
}
