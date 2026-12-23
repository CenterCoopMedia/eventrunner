// While the site is closed, a publish changes nothing a visitor sees, yet
// every editor says "Published." and every record list says "Live" (#2434).
// One line on every admin page says so and leads to the one place that
// opens the site. That page has the button itself, so the line stays off it.
//
// The line shows only when the build snapshot and the live document both say
// closed. It is drawn in the first frame or never, so it cannot push the page
// down when the live value arrives. A deploy rebuilds the snapshot when the
// site opens or closes. Once the live document says open, the line goes.
// A close seen in this tab after the server said open brings it back at once:
// that change follows a press, so it is not a shift on load.
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { snapshotComingSoon, useLaunchState } from '../../lib/launchSource.js';
import { Notice } from './formControls.jsx';

const OPEN_PAGE = '/admin/unpublished';

export default function AdminClosedSiteNotice() {
  const { comingSoon, confirmed } = useLaunchState();
  const { pathname } = useLocation();
  const [seenOpen, setSeenOpen] = useState(false);
  // A failed read also settles, and then shows the snapshot: only the server counts.
  if (confirmed && !comingSoon && !seenOpen) setSeenOpen(true);
  if (!comingSoon || !(snapshotComingSoon() || seenOpen) || pathname === OPEN_PAGE) return null;
  return (
    <div className="px-md py-sm">
      <Notice message="Your site is still closed. Visitors see only the coming-soon page, not what you publish, until you open it. ">
        <Link to={OPEN_PAGE} className="font-semibold text-admin-ink-link underline underline-offset-2">Open the site</Link>
      </Notice>
    </div>
  );
}
