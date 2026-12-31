import { useEffect, useRef, useState } from 'react';
import BusyButton from './BusyButton.jsx';
import ReportProblem from './ReportProblem.jsx';
import useMenu from './useMenu.js';
import useWide from './useWide.js';

/** The reader's email and account actions: in a row on wide screens, behind one button on phones. */
export default function Account({ user, signingOut, onSignOut }) {
  const wide = useWide();
  const { open, setOpen, toggle, close, triggerRef, onKeyDown } = useMenu();
  const box = useRef(null);
  const menu = useRef(null);
  const [reporting, setReporting] = useState(false);

  // The menu covers the page, so it closes when the reader goes back to the page.
  useEffect(() => {
    if (!open) return undefined;
    const leave = (event) => { if (!box.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', leave);
    document.addEventListener('focusin', leave);
    return () => {
      document.removeEventListener('pointerdown', leave);
      document.removeEventListener('focusin', leave);
    };
  }, [open, setOpen]);

  async function signOut() {
    await onSignOut();
    // Still here: sign-out failed, and the page behind the menu says why.
    if (menu.current) close();
  }

  const controls = (
    <>
      <span className="account-email">{user.email}</span>
      {user.emailVerified ? (
        <button type="button" className="button quiet" ref={wide ? triggerRef : undefined}
          onClick={() => { setOpen(false); setReporting(true); }}>Report a problem</button>
      ) : null}
      <BusyButton className="button quiet" busy={signingOut} pending="Signing out…" onClick={signOut}>Sign out</BusyButton>
    </>
  );

  return (
    <div className="account" ref={box} onKeyDown={onKeyDown}>
      {wide ? controls : (
        <>
          <button type="button" className="button menu-toggle" ref={triggerRef} aria-expanded={open} onClick={toggle}>Account</button>
          {open ? <div className="account-menu" ref={menu}>{controls}</div> : null}
        </>
      )}
      {user.emailVerified ? (
        <ReportProblem open={reporting} onClose={() => setReporting(false)} returnFocus={triggerRef} />
      ) : null}
    </div>
  );
}
