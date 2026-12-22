import { useEffect, useRef } from 'react';
import { observeSize } from '../../lib/observeSize.js';
import './ticketBuyBar.css';

// The total and the next step in one row. Large text or a narrow screen wraps
// it, and the page keeps its measured height free.
export default function TicketBuyBar({ children }) {
  const ref = useRef(null);
  useEffect(() => {
    const bar = ref.current;
    const root = document.documentElement.style;
    const size = observeSize(bar, () => root.setProperty('--ticket-buy-bar-height', `${bar.offsetHeight}px`));
    return () => {
      size.disconnect();
      root.removeProperty('--ticket-buy-bar-height');
    };
  }, []);
  return <div ref={ref} className="ticket-buy-bar">{children}</div>;
}
