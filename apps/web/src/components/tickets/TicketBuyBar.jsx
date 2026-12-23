import { useLayoutEffect, useRef } from 'react';
import { observeSize } from '../../lib/observeSize.js';
import './ticketStep.css';

// The total and the next step in one row. Large text or a narrow screen wraps
// it, and the page keeps its measured height free.
export default function TicketBuyBar({ children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    const root = document.documentElement.style;
    const keep = () => root.setProperty('--ticket-buy-bar-height', `${bar.offsetHeight}px`);
    // Before the first paint too, so what sits on the bar starts in its place.
    keep();
    const size = observeSize(bar, keep);
    return () => {
      size.disconnect();
      root.removeProperty('--ticket-buy-bar-height');
    };
  }, []);
  return <div ref={ref} className="ticket-buy-bar">{children}</div>;
}
