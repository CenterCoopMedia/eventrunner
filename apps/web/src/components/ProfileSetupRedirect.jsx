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
//   • It skips a site where people register with an account (issue 2786): the
//     dashboard comes first there and says where the registration stands.
//   • It takes a speaker to the speaker dashboard instead, whose steps ask for
//     the speaker profile, and only until a view is open in this session. It
//     waits while a first sign-in still looks for the speaker record.
//   • It skips an admin, who opens the site to see it, not to attend, and
//     waits for that answer, because a redirect can't be taken back.
//
// ProfileSidebar carries the standing invitation for everyone this skips.
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useOwnSpeaker } from '../lib/useOwnSpeaker.js';
import { readSessionView } from '../lib/accountViews.js';
import { takesSiteRegistrations } from '../lib/useRegistrationLink.js';

const LANDING_PATHS = ['/', '/signin'];

export default function ProfileSetupRedirect() {
  const { adminStatus, user } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const registersHere = takesSiteRegistrations(eventConfig, features);
  const { status, needsProfileSetup } = useProfile();
  const { localize } = usePublicLanguage();
  const { speakerId, pending: findingSpeaker } = useOwnSpeaker();
  const navigate = useNavigate();
  const { pathname, state } = useLocation();
  const registrationLanding = pathname === '/dashboard' && state?.fromSignIn === true;
  const redirected = useRef(false);

  useEffect(() => {
    if (redirected.current || features.events === true || (registersHere && !speakerId)) return;
    if (adminStatus !== 'denied' || status !== 'ready' || !needsProfileSetup) return;
    if (findingSpeaker || (speakerId && !registrationLanding && readSessionView(user?.uid))) return;
    if (!LANDING_PATHS.includes(pathname) && !(registrationLanding && speakerId)) return;
    redirected.current = true;
    navigate(localize(speakerId ? '/speaker/dashboard' : '/profile'), { replace: true });
  }, [adminStatus, user, features.events, registersHere, status, needsProfileSetup, speakerId, findingSpeaker, pathname, registrationLanding, localize, navigate]);

  return null;
}
