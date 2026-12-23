import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EMAIL_DRAFT_STATE } from '../cancelledSessionEmail.js';
import { fullDayName, movedDayEmail } from '../movedDayEmail.js';
import { Notice, secondaryButtonClass } from './formControls.jsx';

/**
 * What a new date does to the tickets sold for an event day (#2454): they
 * move with the day, and no email goes out by itself. Before the save it
 * warns; after the save it offers a draft email to exactly those holders.
 *
 * @param {{ move: { dayId: string, from: string, to: string, saved: boolean } }} props
 */
export default function MovedDayTickets({ move }) {
  const call = useAdminApi();
  const { eventConfig } = useEventConfig();
  const [count, setCount] = useState(null); // null while it loads, -1 when it cannot be read
  const { dayId, from, to, saved } = move;
  useEffect(() => {
    let current = true;
    call('ticketingCommerceAdmin', { action: 'dayTickets', dayId })
      .then((result) => { if (current) setCount(result.count); }, () => { if (current) setCount(-1); });
    return () => { current = false; };
  }, [call, dayId, saved]);

  if (!count) return null;
  const one = count === 1;
  const tickets = count === -1 ? 'Every day ticket for this day' : `${count} day ${one ? 'ticket' : 'tickets'} for this day`;
  const message = saved
    ? `${tickets} moved from ${fullDayName(from)} to ${fullDayName(to)}. The site has not sent an email about it.`
    : `${tickets} will move to ${fullDayName(to)} when you save. The site sends no email about it. After you save, you can write to the ticket holders from here.`;
  return (
    <div className="mt-sm flex flex-col items-start gap-sm">
      <Notice tone="caution" message={message} />
      {saved ? <Link to="/admin/announcements" state={{ [EMAIL_DRAFT_STATE]: movedDayEmail(move, eventConfig) }} className={secondaryButtonClass}>Write to these ticket holders</Link> : null}
    </div>
  );
}
