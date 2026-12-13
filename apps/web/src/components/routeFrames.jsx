import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';

// A page whose first wait sits under its own heading, or in its own column,
// names that frame here. The route's chunk fallback draws its figure inside
// the same frame, so when the page takes over, its wait appears in the same
// place instead of jumping (issue 1090). routeFrames.test.jsx checks that
// each route's fallback and its page's first wait share one frame.
const H1 = 'font-heading text-h1 font-semibold text-text-primary';

function Narrow({ heading, gap = false, children }) {
  return (
    <article className="mx-auto max-w-md">
      <h1 className={H1}>{heading}</h1>
      {gap ? <div className="mt-lg">{children}</div> : children}
    </article>
  );
}

function SignInFrame({ children }) {
  const { text } = usePublicLanguage();
  return <Narrow heading={text('Sign in', 'Iniciar sesión')}>{children}</Narrow>;
}

function PitchFrame({ children }) {
  const { eventConfig: event } = useEventConfig();
  return (
    <article className="w-full space-y-lg">
      <header className="space-y-sm">
        <h1 className={H1}>Pitch a session</h1>
        <p className="text-lead text-text-secondary">Share an idea for {event.shortName}. Tell the organizers what people will learn and how you will involve them.</p>
        <section className="space-y-xs border-t-hairline border-rule-hairline pt-sm">
          <h2 className="sr-only">Call for sessions</h2>
          {children}
        </section>
      </header>
    </article>
  );
}

// `rows` and `inline` match the page's own wait, so its rows and padding
// are the fallback's too.
export const ROUTE_FRAMES = {
  signin: { Frame: SignInFrame, rows: 0 },
  claim: { Frame: ({ children }) => <Narrow heading="Claim your ticket">{children}</Narrow>, rows: 0 },
  invitation: { Frame: ({ children }) => <Narrow heading="Your invitation" gap>{children}</Narrow> },
  speakerDashboard: { Frame: ({ children }) => <div className="mt-lg">{children}</div> },
  pitch: { Frame: PitchFrame, rows: 0, inline: true },
};

// A wait drawn before the page's own (the chunk fallback, the auth check)
// goes inside the route's frame, so the figure stays put at each handover.
export function InFrame({ frame, children }) {
  return frame ? <frame.Frame>{children}</frame.Frame> : children;
}
