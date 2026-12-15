import { forwardRef } from 'react';
import { createPortal } from 'react-dom';
import AdminIcon from './AdminIcon.jsx';
import useControlTooltip, { BESIDE } from './useControlTooltip.js';
import './adminInteraction.css';

/**
 * Names stay available to assistive technology and on hover or keyboard focus.
 * A tap on a touch screen acts at once, with no name shown first. That is the
 * standard editor and toolbar pattern, and every action these controls take
 * can be undone (coordinator ruling on sbx-iconbar review, Dec. 14, 2026).
 */
const AdminIconControl = forwardRef(function AdminIconControl({
  as: Control = 'button', label, tooltip, shortcut, placement = BESIDE, icon, busy = false, className = '', onClick, onKeyDown, ...props
}, forwardedRef) {
  const hint = useControlTooltip({ help: Boolean(tooltip), placement, content: tooltip ?? label });
  const { visible, controlRef, tooltipId } = hint;

  return (
    <>
      <Control
        {...(Control === 'button' ? { type: 'button' } : {})}
        {...props}
        ref={(node) => {
          controlRef.current = node;
          if (typeof forwardedRef === 'function') forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        }}
        aria-label={label}
        aria-labelledby={visible && !tooltip ? tooltipId : undefined}
        className={`admin-icon-control ${className}`}
        {...hint.controlProps}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && visible) {
            hint.close();
            event.preventDefault();
            event.stopPropagation();
          }
          hint.controlProps.onKeyDown(event);
          onKeyDown?.(event);
        }}
        onClick={(event) => { if (tooltip) hint.open(); else hint.close(); onClick?.(event); }}
      >
        {busy ? <span className="admin-busy-mark" aria-hidden="true" /> : <AdminIcon name={icon} />}
      </Control>
      {visible ? createPortal(
        <span {...hint.tooltipProps} aria-hidden={tooltip ? true : undefined} className="admin-control-tooltip"><span className="admin-control-tooltip__text">{tooltip ?? label}{shortcut ? (
          // Outside the accessible name, which aria-labelledby takes from this tooltip.
          <kbd aria-hidden="true" className="admin-control-tooltip__shortcut">{shortcut}</kbd>
        ) : null}</span></span>,
        // A native modal's top layer must also contain its tooltip.
        controlRef.current?.closest('dialog[open]') ?? document.body,
      ) : null}
    </>
  );
});

export default AdminIconControl;
