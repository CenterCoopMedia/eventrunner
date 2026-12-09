import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import WaitingBuddy from './WaitingBuddy.jsx';

const SLOW_MESSAGE = 'This is taking longer than expected.';
const STAGES = { active: 1000, slow: 10000, extended: 60000 };

/**
 * A decorative activity indicator beside the console's actual status. A wait
 * that usually runs several seconds (`long`) gets the jogging badge instead
 * of the small ring.
 *
 * `onRetry` is for a read only: past ten seconds a Try again control repeats
 * it. The caller makes the new read win over the one that has not answered
 * (a fresh effect run); the wait starts again from the press. The control
 * stays where the keyboard is, busy, until the new read answers or reaches
 * ten seconds itself. When the content or an error replaces it, focus moves
 * to the page's heading, else the first control there (a failed read's
 * refresh), else the main region, rather than falling to the document.
 * A write never gets one, because a second write could race the first.
 */
export default function LoadingState({ children, className = '', long = false, onRetry }) {
  const [stage, setStage] = useState('initial');
  const [attempt, setAttempt] = useState(0);
  const retryRef = useRef(null);
  useLayoutEffect(() => () => {
    if (!retryRef.current || document.activeElement !== retryRef.current) return;
    queueMicrotask(() => {
      const main = document.querySelector('main');
      (main?.querySelector('h1') || main?.querySelector('button:not([disabled]), a[href]') || main)?.focus();
    });
  }, []);
  useEffect(() => {
    const timers = Object.entries(STAGES).map(([name, delay]) => setTimeout(() => setStage(name), delay));
    return () => timers.forEach(clearTimeout);
  }, [attempt]);
  const detail = stage === 'slow' ? SLOW_MESSAGE
    : stage === 'extended' ? 'No result yet. You can keep waiting or check your connection.' : '';
  const retrying = attempt > 0 && !detail;
  function retry() {
    if (!detail) return;
    setStage('initial');
    setAttempt(attempt + 1);
    onRetry();
  }
  return (
    <>
      <p role="status" aria-atomic="true" data-loading-stage={stage} className={`console-loading ${className}`}>
        <span className="console-loading-indicator" aria-hidden="true">
          {long ? <WaitingBuddy /> : <span className="console-spinner" />}
        </span>
        <span className="console-loading-copy">
          {children}
          {detail || onRetry ? <span className="console-loading-detail" data-reserve={SLOW_MESSAGE}>{detail}</span> : null}
        </span>
      </p>
      {onRetry ? <p className="console-loading-retry" aria-hidden={!(detail || retrying)}>
        <button ref={retryRef} type="button" className="button" aria-busy={retrying}
          aria-disabled={retrying} onClick={retry}>{retrying ? 'Trying again…' : 'Try again'}</button>
      </p> : null}
    </>
  );
}
