import { useLayoutEffect, useRef } from 'react';
import { observeSize } from '../../lib/observeSize.js';
import './adminTableScroll.css';

/**
 * A table's own scroll box must leave room for its wrapped sticky head, and
 * mark which edge hides more columns, so a phone reader knows to scroll.
 */
export default function AdminTableScroll({ children, className = '', ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    const head = box.querySelector('thead');
    function measure() {
      if (head) box.style.setProperty('--admin-table-head-height', `${head.getBoundingClientRect().height}px`);
      const left = Math.abs(box.scrollLeft);
      const more = [left > 1 ? 'start' : '', box.scrollWidth - box.clientWidth - left > 1 ? 'end' : ''].filter(Boolean).join(' ');
      if (more) box.dataset.more = more; else delete box.dataset.more;
    }
    measure();
    const observers = [observeSize(box, measure), head ? observeSize(head, measure) : null].filter(Boolean);
    box.addEventListener('scroll', measure, { passive: true });
    return () => {
      box.removeEventListener('scroll', measure);
      observers.forEach((observer) => observer.disconnect());
    };
  }, [children]);
  return <div {...props} ref={ref} className={`admin-table-scroll relative ${className}`}>{children}</div>;
}
