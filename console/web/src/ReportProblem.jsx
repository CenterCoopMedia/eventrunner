import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import BusyButton from './BusyButton.jsx';
import LoadingState from './LoadingState.jsx';

/**
 * "Report a problem": a short form that goes straight to the hosting team.
 * The form is not in the first load. It loads when the page is idle, so a tap
 * opens it at once: an iPhone shows its keyboard only for a focus inside the tap.
 */
export default function ReportProblem() {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const sent = useRef(false);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [Form, setForm] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [report, setReport] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    import('./ReportProblemForm.jsx').then((module) => setForm(() => module.default), () => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    // Safari has no requestIdleCallback.
    if (!window.requestIdleCallback) {
      const timer = setTimeout(load, 2000);
      return () => clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(load);
    return () => window.cancelIdleCallback(idle);
  }, [load]);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (open) {
      if (!node.open) {
        if (typeof node.showModal === 'function') node.showModal();
        else node.setAttribute('open', '');
      }
      node.querySelector('textarea')?.focus();
    } else if (node.open) {
      if (typeof node.close === 'function') node.close();
      else node.removeAttribute('open');
      trigger.current?.focus();
    }
  }, [open, Form]);

  function start() {
    if (!Form) {
      setFailed(false);
      load();
    }
    setOpen(true);
  }

  /** Text that was not sent stays for the next opening. A sent report makes room for a new one. */
  function close() {
    setOpen(false);
    if (!sent.current) return;
    sent.current = false;
    setReport((n) => n + 1);
  }

  return (
    <>
      <button type="button" className="button quiet" ref={trigger} onClick={start}>Report a problem</button>
      <dialog ref={dialog} className="report-dialog" aria-labelledby={titleId} onClose={close}>
        {Form ? <Form key={report} titleId={titleId} onClose={close} onSent={() => { sent.current = true; }} /> : null}
        {open && !Form ? (
          <>
            <h2 id={titleId}>Report a problem</h2>
            <div className="report-loading">
              {failed && !loading ? <p className="message error" role="alert">The form did not load. Check your connection and try again. If it still does not load, save your work and reload the page.</p>
                : <LoadingState>Loading the form.</LoadingState>}
            </div>
            <div className="report-actions">
              <button type="button" className="button" onClick={close}>Cancel</button>
              {failed ? <BusyButton className="button primary" busy={loading} pending="Trying again…" onClick={load}>Try again</BusyButton> : null}
            </div>
          </>
        ) : null}
      </dialog>
    </>
  );
}
