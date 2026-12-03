// The admin's control tooltip (issue #1671): a name or a help text shown on
// hover and keyboard focus. Content shown on hover must stay while the
// pointer moves onto it (WCAG 2.1, 1.4.13), so leaving the control or the
// tooltip closes it only after a short delay that the other one cancels,
// and a bridge on the tooltip (adminInteraction.css) covers the gap between
// them, so crossing it never leaves the pair. Escape closes it, and so does
// a press outside both. A scroll or resize moves it with its control; it
// closes when the control leaves the window or the region that scrolled.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

const CLOSE_DELAY_MS = 150;

/** The sides a tooltip may take, in order of preference, and its gap. */
export const BESIDE = Object.freeze({ sides: ['beside', 'below', 'above'], gap: 8 });
export const BELOW = Object.freeze({ sides: ['below', 'above'], gap: 6 });

function candidate(side, anchor, hint, width, height, gap) {
  if (side === 'beside') {
    return { side, left: anchor.right + gap,
      top: Math.max(8, Math.min(anchor.top + (anchor.height - hint.height) / 2, height - hint.height - 8)) };
  }
  const left = Math.max(8, Math.min(anchor.left, width - hint.width - 8));
  return { side, left, top: side === 'below' ? anchor.bottom + gap : anchor.top - gap - hint.height };
}

const fits = ({ left, top }, hint, width, height) => left >= 8 && top >= 8
  && left + hint.width <= width - 8 && top + hint.height <= height - 8;

/**
 * Where the tooltip goes. A tooltip can be hovered, so it must not sit over
 * a control and take the click meant for it: the first side in order that
 * fits the window and covers no other control wins (covers says whether a
 * place would). It never sits over its own control while a side has room.
 * If every side that fits covers another control, it takes the first and
 * lets the pointer through (passThrough: what covers says, 'bridge' when
 * only the bridge would cover one). If no side fits (a small or
 * magnified window), it goes on the roomier side, held inside the window so
 * no taller than that side's room (maxHeight; its text scrolls), so it never
 * covers its own control, and lets the pointer through if it covers another.
 */
export function placeTooltip(anchor, hint, width, height, { sides, gap }, covers = () => false) {
  const open = sides.map((side) => candidate(side, anchor, hint, width, height, gap))
    .filter((place) => fits(place, hint, width, height));
  const covered = open.map((place) => covers(place));
  const free = open.find((_place, index) => !covered[index]);
  if (free) return free;
  if (open.length) return { ...open[0], passThrough: covered[0] };
  const roomBelow = height - 8 - (anchor.bottom + gap);
  const roomAbove = anchor.top - gap - 8;
  const room = Math.max(0, roomBelow, roomAbove);
  const shown = { ...hint, height: Math.min(hint.height, room) };
  const place = { ...candidate(roomBelow >= roomAbove ? 'below' : 'above', anchor, shown, width, height, gap),
    ...(shown.height < hint.height ? { maxHeight: shown.height } : {}) };
  const cover = covers(place, shown);
  return cover ? { ...place, passThrough: cover } : place;
}

const CONTROLS = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/** The part two boxes share, or null. */
function overlap(a, b) {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return left < right && top < bottom ? { left, top, right, bottom } : null;
}

/**
 * Whether a tooltip at this place, or its bridge, would cover any part of a
 * control other than its own, among the controls in the tooltip's layer:
 * 'tooltip', 'bridge' when only the bridge would, or false. A control a
 * scrolling region has clipped is not hit at the shared part's middle, so
 * it does not count.
 */
function coversAnotherControl(place, hint, anchor, control, tooltip) {
  const bridge = bridgeOver(anchor, place, hint);
  const areas = {
    tooltip: { left: place.left, top: place.top, right: place.left + hint.width, bottom: place.top + hint.height },
    bridge: { left: place.left + bridge.x, top: place.top + bridge.y,
      right: place.left + bridge.x + bridge.w, bottom: place.top + bridge.y + bridge.h },
  };
  const layer = control.closest('dialog[open]') ?? document;
  const others = [...layer.querySelectorAll(CONTROLS)].filter((other) => !tooltip.contains(other)
    && !other.contains(control) && !control.contains(other));
  const coversOne = (area) => area.right > area.left && area.bottom > area.top && others.some((other) => {
    const box = other.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
    const shared = overlap(area, box);
    if (!shared || typeof document.elementsFromPoint !== 'function') return Boolean(shared);
    return document.elementsFromPoint((shared.left + shared.right) / 2, (shared.top + shared.bottom) / 2)
      .some((element) => other.contains(element));
  });
  if (coversOne(areas.tooltip)) return 'tooltip';
  return coversOne(areas.bridge) ? 'bridge' : false;
}

/** The control's box grown by its pointer target's outset (--admin-hit-outset). */
function hitTarget(control) {
  const box = control.getBoundingClientRect();
  const outset = parseFloat(getComputedStyle(control).getPropertyValue('--admin-hit-outset')) || 0;
  return { left: box.left - outset, top: box.top - outset, right: box.right + outset, bottom: box.bottom + outset,
    width: box.width + 2 * outset, height: box.height + 2 * outset };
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
 * @param {{ help?: boolean, placement?: typeof BESIDE, content?: unknown }} options
 *   help: a help text stays while its control has focus, even after the
 *   pointer leaves. content: what the tooltip shows, to re-place it.
 */
export default function useControlTooltip({ help = false, placement = BESIDE, content } = {}) {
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
  // Escape or a press outside removes the tooltip with no pointer leave, so
  // the hover ends here too.
  const close = () => {
    clearTimeout(closeTimer.current);
    hovered.current = false;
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
      const control = controlRef.current;
      const tooltip = tooltipRef.current;
      if (!control || !tooltip) return;
      const anchor = control.getBoundingClientRect();
      // Its full height, even while a cap from the last placement scrolls
      // its text.
      const box = tooltip.getBoundingClientRect();
      const text = tooltip.firstElementChild ?? tooltip;
      const hint = { width: box.width, height: box.height + Math.max(0, text.scrollHeight - text.clientHeight) };
      // The bridge starts at the control's pointer target, so a press there
      // reaches the control.
      const reach = hitTarget(control);
      const placed = placeTooltip(anchor, hint, document.documentElement.clientWidth, window.innerHeight, placement,
        (place, shown = hint) => coversAnotherControl(place, shown, reach, control, tooltip));
      // Help must stay hoverable (WCAG 1.4.13), so it never lets the pointer
      // through. Where it covers another control, a click on its text closes
      // it, and the next press reaches that control. Coordinator ruling on
      // #1694 (Dec. 3, 2026): keep this. Letting help pass the pointer
      // through reopens #1673 gap 6, and forwarding the first click would
      // activate a control the help text hides.
      if (help && placed.passThrough) {
        delete placed.passThrough;
        placed.covering = true;
      }
      setPosition({ ...placed, bridge: bridgeOver(reach, placed, { ...hint, height: placed.maxHeight ?? hint.height }) });
    };
    // After a scroll or resize, follow the control, or close once it has
    // left the window or the region that scrolled. On opening, the control
    // is where the pointer or the focus is, so it is not checked.
    const moved = (event) => {
      const anchor = controlRef.current?.getBoundingClientRect();
      const region = event?.target instanceof Element && event.target.contains(controlRef.current)
        ? event.target.getBoundingClientRect() : null;
      const outside = (bounds) => anchor.bottom <= bounds.top || anchor.top >= bounds.bottom
        || anchor.right <= bounds.left || anchor.left >= bounds.right;
      if (!anchor || outside({ top: 0, left: 0, bottom: window.innerHeight, right: document.documentElement.clientWidth })
        || (region && outside(region))) {
        close();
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
  }, [visible, content, placement, help]);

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
      // Focus moving on keeps the tooltip while the pointer is on the control
      // or on the tooltip.
      onBlur: () => { focused.current = false; if (!hovered.current) close(); },
      onPointerEnter: enter,
      onPointerLeave: leave,
      // Help capped by a small window scrolls its text with the arrow and
      // Page keys while its control has focus, so the keyboard reaches it.
      onKeyDown: (event) => {
        const text = tooltipRef.current?.firstElementChild;
        if (!visible || !text || text.scrollHeight <= text.clientHeight) return;
        const step = { ArrowDown: 40, ArrowUp: -40, PageDown: text.clientHeight, PageUp: -text.clientHeight }[event.key];
        if (step === undefined) return;
        event.preventDefault();
        text.scrollTop += step;
      },
    },
    tooltipProps: {
      ref: tooltipRef,
      id: tooltipId,
      role: 'tooltip',
      'data-side': position.side,
      // A name whose box covers nothing stays hoverable as on the base; only
      // a bridge over another control lets the pointer through to it.
      'data-pass-through': position.passThrough && position.passThrough !== 'bridge' ? '' : undefined,
      'data-bridge-pass-through': position.passThrough === 'bridge' ? '' : undefined,
      style: {
        left: position.left, top: position.top, maxHeight: position.maxHeight,
        '--bridge-x': `${position.bridge.x}px`, '--bridge-y': `${position.bridge.y}px`,
        '--bridge-w': `${position.bridge.w}px`, '--bridge-h': `${position.bridge.h}px`,
      },
      onPointerEnter: enter,
      onPointerLeave: leave,
      // A click, not a press, so a swipe or a scrollbar drag in capped text
      // scrolls it; a click on the scrollbar itself is not one on the text.
      onClick: position.covering ? (event) => {
        const text = event.currentTarget.firstElementChild;
        const onScrollbar = text && text.clientWidth < text.offsetWidth && event.target === text
          && event.nativeEvent.offsetX >= text.clientWidth;
        if (!onScrollbar) close();
      } : undefined,
    },
  };
}
