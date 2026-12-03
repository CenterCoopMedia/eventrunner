// The admin's control tooltip (issue #1671): a name or a help text shown on
// hover and keyboard focus. Content shown on hover must stay while the
// pointer moves onto it (WCAG 2.1, 1.4.13), so leaving the control or the
// tooltip closes it only after a short delay that the other one cancels,
// and a bridge on the tooltip (adminInteraction.css) covers the gap between
// them, so crossing it never leaves the pair. Escape closes it, and so does
// a press outside both. A scroll or resize moves it with its control; it
// closes when the control leaves the window.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

const CLOSE_DELAY_MS = 150;

// Under the control, or above it when the window has no room below. A
// tooltip can be hovered, so it does not sit over its own control, where it
// would take the click meant for it. When neither side has room (a small or
// magnified window), it goes on the roomier side, held inside the window so
// it stays readable; if that puts it over the control, it lets the pointer
// through (overControl) and cannot be hovered there.
function underOrAbove(anchor, hint, width, height, gap) {
  const left = Math.max(8, Math.min(anchor.left, width - hint.width - 8));
  const roomBelow = height - 8 - (anchor.bottom + gap);
  const roomAbove = anchor.top - gap - 8;
  if (hint.height <= roomBelow) return { side: 'below', left, top: anchor.bottom + gap };
  if (hint.height <= roomAbove) return { side: 'above', left, top: anchor.top - gap - hint.height };
  const side = roomBelow >= roomAbove ? 'below' : 'above';
  const wanted = side === 'below' ? anchor.bottom + gap : anchor.top - gap - hint.height;
  const top = Math.max(8, Math.min(wanted, height - hint.height - 8));
  const overControl = top < anchor.bottom && top + hint.height > anchor.top
    && left < anchor.right && left + hint.width > anchor.left;
  return { side, left, top, ...(overControl ? { overControl } : {}) };
}

/** Beside the control when it fits, otherwise under or above it. */
export function besideOrBelow(anchor, hint, width, height) {
  if (anchor.right + 8 + hint.width > width - 8) return underOrAbove(anchor, hint, width, height, 8);
  return {
    side: 'beside',
    left: anchor.right + 8,
    top: Math.max(8, Math.min(anchor.top + (anchor.height - hint.height) / 2, height - hint.height - 8)),
  };
}

/** Under the control, or above it when the window has no room below. */
export function below(anchor, hint, width, height) {
  return underOrAbove(anchor, hint, width, height, 6);
}

/**
 * The gap between the control and the tooltip, in the tooltip's own
 * coordinates: across the gap, and along it over both the control and the
 * tooltip, so a pointer leaving any part of the control toward the tooltip
 * stays on it. It ends at the control's edge and never covers the control.
 */
export function bridgeOver(anchor, { side, left, top }, hint) {
  if (side === 'beside') {
    const from = Math.min(anchor.top, top);
    return { x: anchor.right - left, y: from - top, w: Math.max(0, left - anchor.right),
      h: Math.max(anchor.bottom, top + hint.height) - from };
  }
  const from = Math.min(anchor.left, left);
  const w = Math.max(anchor.right, left + hint.width) - from;
  if (side === 'above') {
    return { x: from - left, y: hint.height, w, h: Math.max(0, anchor.top - (top + hint.height)) };
  }
  return { x: from - left, y: anchor.bottom - top, w, h: Math.max(0, top - anchor.bottom) };
}

/**
 * @param {{ help?: boolean, place?: typeof besideOrBelow, content?: unknown }} options
 *   help: a help text stays while its control has focus, even after the
 *   pointer leaves. content: what the tooltip shows, to re-place it.
 */
export default function useControlTooltip({ help = false, place = besideOrBelow, content } = {}) {
  const controlRef = useRef(null);
  const tooltipRef = useRef(null);
  const tooltipId = useId();
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ side: 'below', left: 0, top: 0, bridge: { x: 0, y: 0, w: 0, h: 0 } });
  const closeTimer = useRef(null);
  const focused = useRef(false);
  const hovered = useRef(false);

  const keepOpen = () => {
    clearTimeout(closeTimer.current);
    setVisible(true);
  };
  const close = () => {
    clearTimeout(closeTimer.current);
    setVisible(false);
  };
  const leave = () => {
    hovered.current = false;
    // A help text stays while its control has focus; a name stays while its
    // control shows a keyboard focus ring.
    if (help ? focused.current : controlRef.current?.matches(':focus-visible')) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setVisible(false), CLOSE_DELAY_MS);
  };
  const enter = () => { hovered.current = true; keepOpen(); };
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  useLayoutEffect(() => {
    if (!visible || !controlRef.current || !tooltipRef.current) return undefined;
    const update = () => {
      const anchor = controlRef.current?.getBoundingClientRect();
      if (!anchor || !tooltipRef.current) return;
      const hint = tooltipRef.current.getBoundingClientRect();
      const placed = place(anchor, hint, document.documentElement.clientWidth, window.innerHeight);
      setPosition({ ...placed, bridge: bridgeOver(anchor, placed, hint) });
    };
    // After a scroll or resize, follow the control, or close once it has
    // left the window. On opening, the control is where the pointer or the
    // focus is, so it is not checked.
    const moved = () => {
      const anchor = controlRef.current?.getBoundingClientRect();
      if (!anchor || anchor.bottom <= 0 || anchor.top >= window.innerHeight
        || anchor.right <= 0 || anchor.left >= document.documentElement.clientWidth) {
        setVisible(false);
        return;
      }
      update();
    };
    update();
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
  }, [visible, content, place]);

  useEffect(() => {
    if (!visible) return undefined;
    const dismiss = (event) => {
      if (event.key !== 'Escape') return;
      if (help) {
        event.preventDefault();
        event.stopPropagation();
      }
      close();
    };
    const outside = (event) => {
      if (!controlRef.current?.contains(event.target) && !tooltipRef.current?.contains(event.target)) close();
    };
    document.addEventListener('keydown', dismiss, true);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', dismiss, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [visible, help]);

  return {
    visible,
    close,
    open: keepOpen,
    controlRef,
    tooltipId,
    controlProps: {
      onFocus: () => { focused.current = true; keepOpen(); },
      onBlur: () => { focused.current = false; if (!help || !hovered.current) close(); },
      onPointerEnter: enter,
      onPointerLeave: leave,
    },
    tooltipProps: {
      ref: tooltipRef,
      id: tooltipId,
      role: 'tooltip',
      'data-side': position.side,
      'data-over-control': position.overControl ? '' : undefined,
      style: {
        left: position.left, top: position.top,
        '--bridge-x': `${position.bridge.x}px`, '--bridge-y': `${position.bridge.y}px`,
        '--bridge-w': `${position.bridge.w}px`, '--bridge-h': `${position.bridge.h}px`,
      },
      onPointerEnter: enter,
      onPointerLeave: leave,
    },
  };
}
