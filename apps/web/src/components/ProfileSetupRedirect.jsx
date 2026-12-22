// Routes a freshly signed-in attendee into the profile setup flow once —
// and only once (issue #17 review finding).
//
// `needsProfileSetup` was computed but nothing acted on it, so a new account
// only reached /profile by guessing the URL. The rules here keep it a nudge
// rather than a trap:
//
//   • It fires only from the two post-sign-in landing spots, '/' and
//     '/signin'. A deep link (a session someone opened from a schedule
//     link) is never hijacked.
//   • It fires at most once per mount, tracked by a ref — someone who
//     navigates away from /profile without finishing is not dragged back.
//   • It waits for status 'ready': during 'pending-account' there is
//     nothing to complete yet.
//   • It skips an organization site (ADR 0012), which has no attendees.
//   • It skips an admin, who opens the site to see it, not to attend, and
//     waits for that answer, because a redirect can't be taken back.
//
// ProfileSidebar carries the standing invitation for everyone this skips.
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';

const LANDING_PATHS = ['/', '/signin'];

export default function ProfileSetupRedirect() {
  const { adminStatus } = useAuth();
  const { features } = useEventConfig();
  const { status, needsProfileSetup } = useProfile();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const redirected = useRef(false);

  useEffect(() => {
    if (redirected.current || features.events === true) return;
    if (adminStatus !== 'denied' || status !== 'ready' || !needsProfileSetup) return;
    if (!LANDING_PATHS.includes(pathname)) return;
    redirected.current = true;
    navigate('/profile', { replace: true });
  }, [adminStatus, features.events, status, needsProfileSetup, pathname, navigate]);

  return null;
}
