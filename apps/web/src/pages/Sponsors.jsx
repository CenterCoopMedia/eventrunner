// Sponsors page — the public directory of supporting organizations.
// Feature-gated by config/features.sponsors — the nav link already hides
// when the feature is off, but the route itself must gate too, since direct
// navigation bypasses the nav (matches the Schedule.jsx pattern).
//
// The wall itself is components/SponsorWall.jsx. It lived here until the
// home page started showing the same acknowledgement (M7 issue 10); the
// composition, the tier rules, and why the operator's own order sets the
// mark size are all documented there. This page is now what it always was
// around it: the route, the feature gate, the heading, and the empty state.
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { pageHeading } from 'shared/page';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import SystemPage from '../components/SystemPage.jsx';
import SponsorWall, { visibleOrganizations } from '../components/SponsorWall.jsx';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentPending } from '../components/useContentWait.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { usePageLook } from '../components/homeLook.js';

export default function Sponsors() {
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  const { organizationsData, getPage } = useContent();
  const page = getPage?.('sponsors');
  const look = usePageLook();
  const pageTitle = pageHeading(page) || text('Sponsors', 'Patrocinadores');
  const visible = visibleOrganizations(organizationsData);

  useRouteResult(features.sponsors);
  const { pending: waiting, onRetry } = useContentPending('cmsOrganizations');

  if (!features.sponsors) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have public sponsors', 'Este evento no tiene patrocinadores públicos')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  return (
    <SystemPage pageId="sponsors" data-page-look={look}>
      {({ arrangement }) => (
        <>
          <h1 lang={page?.publicLanguage} className="font-heading text-h1 font-semibold text-text-primary">{pageTitle}</h1>
          {visible.length === 0 && waiting ? (
            <div className="mt-lg">
              <LoadingState pageLoad label={text('Loading sponsors…', 'Cargando…')} recover onRetry={onRetry} />
            </div>
          ) : visible.length === 0 ? (
            <div className={look === 'centered' ? 'mt-lg text-center text-balance [--motif-side:center]' : 'mt-lg'}>
              <EmptyState
                title={text('Sponsors have not been announced yet', 'Todavía no se anunciaron patrocinadores')}
                description={text('Supporting organizations appear here once they are published.', 'Las organizaciones que apoyan el evento aparecerán aquí cuando se publiquen.')}
              />
            </div>
          ) : (
            <SponsorWall organizations={visible} arrangement={arrangement} leadsPage tierCards={Boolean(look)} />
          )}
        </>
      )}
    </SystemPage>
  );
}
