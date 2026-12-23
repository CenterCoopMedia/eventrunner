// While the site is closed, a publish changes nothing a visitor sees, yet
// every editor says "Published." and every record list says "Live" (#2434).
// One line on every admin page says so and leads to the one place that
// opens the site. That page has the button itself, so the line stays off it.
import { Link, useLocation } from 'react-router';
import { useLaunchState } from '../../lib/launchSource.js';
import { Notice } from './formControls.jsx';

const OPEN_PAGE = '/admin/unpublished';

export default function AdminClosedSiteNotice() {
  const { comingSoon: closed } = useLaunchState();
  const { pathname } = useLocation();
  if (!closed || pathname === OPEN_PAGE) return null;
  return (
    <div className="px-md py-sm">
      <Notice message="Your site is still closed. Visitors see only the coming-soon page, not what you publish, until you open it. ">
        <Link to={OPEN_PAGE} className="font-semibold text-admin-ink-link underline underline-offset-2">Open the site</Link>
      </Notice>
    </div>
  );
}
