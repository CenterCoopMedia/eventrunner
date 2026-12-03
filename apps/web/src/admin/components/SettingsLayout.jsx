import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import AdminIcon from './AdminIcon.jsx';
import './settingsLayout.css';

/**
 * A settings page's work area: an index of its sections beside one column
 * of section cards. The index follows the scroll and marks the section in
 * view; a section with unsaved edits says "Unsaved" in words. Below 960px
 * the index becomes a "Go to section" list that stays at the top.
 *
 * Saving stays with the page: it owns the form, the SaveBar and the checks.
 *
 * @param {{
 *   label: string,
 *   sections: { id: string, label: string, changed?: boolean }[],
 *   children: React.ReactNode,
 * }} props
 */
export default function SettingsLayout({ label, sections, children }) {
  const [current, setCurrent] = useState(sections[0]?.id ?? '');
  const selectId = useId();
  const workRef = useRef(null);
  const sectionKey = sections.map((section) => section.id).join(' ');

  useEffect(() => {
    const work = workRef.current;
    if (!work) return undefined;
    const ids = sectionKey.split(' ');
    let frame = 0;
    // The section in view is the last one whose top has passed 30% of the
    // window, so two cards sharing the screen never both claim it.
    const pick = () => {
      frame = 0;
      const line = window.innerHeight * 0.3;
      let found = ids[0];
      // At the end of the page the last sections cannot reach the line;
      // there the last one on screen counts.
      const page = work.ownerDocument.scrollingElement;
      const atEnd = page && page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 2;
      for (const id of ids) {
        const element = work.ownerDocument.getElementById(id);
        const top = element?.getBoundingClientRect().top;
        if (top !== undefined && top <= (atEnd ? window.innerHeight - 48 : line)) found = id;
      }
      setCurrent(found);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(pick);
    };
    // Capture, so a scroll in any container the page sits in counts.
    work.ownerDocument.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      work.ownerDocument.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [sectionKey]);

  const go = (id) => {
    const target = workRef.current?.ownerDocument.getElementById(id);
    if (!target) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    setCurrent(id);
    // The section's heading takes the focus, so the keyboard lands there too.
    const heading = target.querySelector('h2');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
  };

  return (
    <div className="admin-settings-layout">
      <nav className="admin-settings-index" aria-label={label}>
        <ul>
          {sections.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                aria-current={current === section.id ? 'true' : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  go(section.id);
                }}
              >
                <span>{section.label}</span>
                {section.changed ? <span className="admin-settings-index__changed">Unsaved</span> : null}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="admin-settings-jump">
        <label htmlFor={selectId}>Go to section</label>
        <select id={selectId} value={current} onChange={(event) => go(event.target.value)}>
          {sections.map((section) => (
            <option key={section.id} value={section.id}>
              {section.changed ? `${section.label} (unsaved)` : section.label}
            </option>
          ))}
        </select>
      </div>
      <div ref={workRef} className="admin-settings-work">{children}</div>
    </div>
  );
}

/**
 * One entry of the index: a group of cards under one id and name.
 *
 * @param {{ id: string, label: string, children: React.ReactNode }} props
 */
export function SettingsSection({ id, label, children }) {
  // A named region, not a <section>: its cards are sections themselves, and
  // a section around them would make "the section that holds this card"
  // name two elements.
  return (
    <div id={id} role="region" aria-label={label} className="admin-settings-section">
      {children}
    </div>
  );
}

/** The error text a field names in aria-describedby, without its "!" mark. */
function errorTextOf(control) {
  const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const element = control.ownerDocument.getElementById(id);
    if (element && /-error$/.test(id) && element.textContent.trim()) {
      return element.textContent.replace(/^\s*!\s*/, '').trim();
    }
  }
  const label = control.labels?.[0]?.textContent?.trim() || control.getAttribute('aria-label');
  return label ? `Check ${label}.` : 'Check this field.';
}

/**
 * The linked summary at the top of a settings form after a save attempt:
 * "Fix 2 things before saving." and one link per marked field. It reads the
 * fields the form marked (aria-invalid) rather than a list of its own, so
 * any field that marks itself is listed, and it follows them as they are
 * fixed. `attempt` counts refused saves; each one moves focus here.
 *
 * @param {{ formRef: React.RefObject<HTMLFormElement>, attempt: number, active: boolean }} props
 */
export function SettingsErrorSummary({ formRef, attempt, active }) {
  const [items, setItems] = useState([]);
  const summaryRef = useRef(null);
  const focusedAttempt = useRef(0);

  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || !active) {
      setItems([]);
      return undefined;
    }
    const read = () => {
      const controls = [...form.querySelectorAll('[aria-invalid="true"]')];
      const next = controls.map((control) => ({ control, message: errorTextOf(control) }));
      setItems((previous) => (
        previous.length === next.length
        && previous.every((item, index) => item.control === next[index].control && item.message === next[index].message)
          ? previous
          : next
      ));
    };
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(read);
    observer.observe(form, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-invalid', 'aria-describedby'] });
    return () => observer.disconnect();
  }, [formRef, active, attempt]);

  useEffect(() => {
    // The page counts again from 1 after a save or a discard.
    if (!attempt) focusedAttempt.current = 0;
    if (!active || !attempt || focusedAttempt.current === attempt || items.length === 0) return;
    focusedAttempt.current = attempt;
    summaryRef.current?.focus();
  }, [active, attempt, items.length]);

  if (!active || items.length === 0) return null;
  return (
    <div ref={summaryRef} tabIndex={-1} role="alert" className="admin-settings-errors">
      <AdminIcon name="alert" />
      <div>
        <p className="admin-settings-errors__title">
          Fix {items.length === 1 ? '1 thing' : `${items.length} things`} before saving.
        </p>
        <ul>
          {items.map(({ control, message }, index) => (
            <li key={`${index}-${message}`}>
              <button
                type="button"
                onClick={() => {
                  control.scrollIntoView?.({ block: 'center' });
                  control.focus();
                }}
              >
                {message}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * What the save bar counts on a settings page. A save in flight keeps the
 * bar (and the leave guard) up even if the form is typed back to its saved
 * values meanwhile, because the request can still write what it sent. A
 * save whose answer was lost holds the draft, so the bar goes.
 *
 * @param {number} count the unsaved changes
 * @param {{ saving: boolean, unconfirmed: boolean }} state
 */
export function saveBarCount(count, { saving, unconfirmed }) {
  if (unconfirmed) return 0;
  return saving ? Math.max(count, 1) : count;
}
