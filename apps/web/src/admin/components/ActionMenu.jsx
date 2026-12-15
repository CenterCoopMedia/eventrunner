// The ⋯ menu: the actions on one page or one item that are not its one
// filled action (docs/interface-guidelines.md, The admin surface). It is the
// WAI-ARIA menu button: Enter, Space or Down opens on the first item, Up on
// the last; the arrow keys, Home and End move; Escape closes and returns
// focus to the button; Tab closes and moves on from the button. An item
// with `checked` is a menuitemcheckbox that shows its state with a check.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import AdminIcon from './AdminIcon.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import { secondaryButtonClass } from './formControls.jsx';
import './actionMenu.css';

const itemClass =
  'admin-action-menu__item flex min-h-admin-control w-full items-center gap-xs rounded-admin-small px-xs ' +
  'text-start text-admin-sm text-admin-ink no-underline';

/**
 * @param {object} props
 * @param {string} props.label the button's accessible name, such as "More speaker actions"
 * @param {{ label: string, onSelect?: () => void, to?: string, tone?: 'danger', icon?: string, checked?: boolean }[]} props.items
 * @param {string} [props.buttonClassName] the button's frame, which defaults to a secondary button
 */
export default function ActionMenu({ label, items, buttonClassName = secondaryButtonClass }) {
  const [open, setOpen] = useState(false);
  const [alignStart, setAlignStart] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const focusOnOpen = useRef('first');
  const menuId = useId();

  const menuItems = () => [...(menuRef.current?.querySelectorAll('[role^="menuitem"]') ?? [])];

  // The list hangs from the button's end; near the window's start edge it
  // hangs from the button's start instead, so it never leaves the window.
  useLayoutEffect(() => {
    if (!open) { setAlignStart(false); return; }
    if ((menuRef.current?.getBoundingClientRect().left ?? 0) < 0) setAlignStart(true);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const list = menuItems();
    (focusOnOpen.current === 'last' ? list.at(-1) : list[0])?.focus();
    function outside(event) {
      if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  if (items.length === 0) return null;

  function openAt(where) {
    focusOnOpen.current = where;
    setOpen(true);
  }

  function close({ refocus = true } = {}) {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  }

  function onButtonKeyDown(event) {
    if (event.key === 'ArrowDown') { event.preventDefault(); openAt('first'); }
    if (event.key === 'ArrowUp') { event.preventDefault(); openAt('last'); }
  }

  function onMenuKeyDown(event) {
    const list = menuItems();
    const index = list.indexOf(document.activeElement);
    const move = {
      ArrowDown: (index + 1) % list.length,
      ArrowUp: (index - 1 + list.length) % list.length,
      Home: 0,
      End: list.length - 1,
    }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      list[move]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      // Focus the button before the item goes, so the browser's own Tab
      // moves on from the menu's place in the page.
      close();
    }
  }

  return (
    <div className="admin-action-menu relative">
      <AdminIconControl
        ref={buttonRef}
        label={label}
        icon="more"
        className={`${buttonClassName} admin-action-menu__button px-0`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close() : openAt('first'))}
        onKeyDown={onButtonKeyDown}
      />
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          className={`admin-action-menu__list absolute ${alignStart ? 'start-0' : 'end-0'} top-full z-30 mt-2xs grid min-w-52 rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised p-2xs shadow-admin-float`}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item) => {
            const tone = item.tone === 'danger' ? ' text-admin-state-error' : '';
            if (item.to) {
              return (
                <Link key={item.label} role="menuitem" tabIndex={-1} to={item.to} className={itemClass + tone} onClick={() => close({ refocus: false })}>
                  {item.label}
                </Link>
              );
            }
            const checkable = item.checked !== undefined;
            return (
              <button
                key={item.label}
                type="button"
                role={checkable ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={checkable ? item.checked : undefined}
                tabIndex={-1}
                className={itemClass + tone}
                onClick={() => { close(); item.onSelect?.(); }}
              >
                {item.icon ? <AdminIcon name={item.icon} /> : null}
                <span className="flex-1">{item.label}</span>
                {item.checked ? <AdminIcon name="check" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
