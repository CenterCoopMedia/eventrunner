// Venue networks fail between two taps, and a page whose code was never
// loaded cannot open then. So a person with a ticket or a registration gets
// the pages they need there early (lib/venueData.js), from the day before the
// event until it ends (docs/performance/public-bundle-budget.md).
import { useEffect } from 'react';
import { getEventPhase } from 'shared/config/lifecycle';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {{ routes: object[] }} props the public routes (lib/venueData.js) */
export default function VenuePages({ routes }) {
  const { eventConfig, features } = useEventConfig();
  const { user } = useAuth();
  const { profile } = useProfile();
  const now = useEventClock();
  // An event can start and end within the next 24 hours, so "started by then" also counts "ended by then".
  const near = ['ticketed', 'approved'].includes(profile?.registrationStatus)
    && !['draft', 'ended', 'archived'].includes(getEventPhase(eventConfig, now))
    && ['in_progress', 'ended'].includes(getEventPhase(eventConfig, new Date(now.getTime() + DAY_MS)));
  useEffect(() => {
    const connection = navigator.connection;
    if (!near || !user || connection?.saveData || /2g/.test(connection?.effectiveType)) return undefined;
    let open = true;
    let stop;
    import('../lib/venueData.js').then(({ loadVenue }) => {
      if (open) stop = loadVenue({ user, features, routes });
    }, () => {});
    return () => {
      open = false;
      stop?.();
    };
  }, [near, routes, features, user]);
  return null;
}
