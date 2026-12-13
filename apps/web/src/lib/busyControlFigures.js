import { STAGES } from './useLoadingStage.js';
import { figureOwner, join, leave, subscribe } from './heldFigures.js';
import '../components/heldFigure.css';

// Busy public controls mark themselves with aria-busy, so one observer serves
// every control instead of a copy in each component. It writes the control's
// waiting stage to `data-held-stage` while the control owns the figure, and
// heldFigure.css draws the ampersand from it. React never sets that
// attribute, so a render leaves it alone. `data-held-still` marks a control
// whose stage its author sets, as the specimen book does. A text control has
// no padding to draw the figure in (#618): it joins the queue only when it
// carries its own 1em glyph slot (`data-held-slot`, the bookmark), where
// heldFigure.css draws the ampersand, so the owner always draws the figure.
const BUSY = ':is(.public-action, .public-text-control[data-held-slot])[aria-busy="true"]:not([data-held-still])';
const timers = new WeakMap();
const stages = new Map();

function showStages() {
  for (const [control, stage] of stages) {
    if (control === figureOwner()) control.setAttribute('data-held-stage', stage);
    else control.removeAttribute('data-held-stage');
  }
}

function hold(control) {
  if (timers.has(control)) return;
  timers.set(control, STAGES.map(([at, stage]) => setTimeout(() => {
    if (!control.isConnected) {
      settle(control);
      return;
    }
    stages.set(control, stage);
    if (control === figureOwner()) showStages();
    else join(control);
  }, at)));
}

function settle(control) {
  timers.get(control)?.forEach((timer) => clearTimeout(timer));
  timers.delete(control);
  stages.delete(control);
  control.removeAttribute('data-held-stage');
  leave(control);
}

/** Watches `root` for busy public controls; returns the cleanup. */
export function installBusyControlFigures(root = document) {
  const unsubscribe = subscribe(showStages);
  root.querySelectorAll(BUSY).forEach(hold);
  // Observer callbacks run before the next paint, so a control that settles
  // loses its figure in the same frame as its result.
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target.matches(BUSY)) hold(record.target);
        else if (timers.has(record.target)) settle(record.target);
      }
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(BUSY)) hold(node);
        node.querySelectorAll(BUSY).forEach(hold);
      }
      for (const node of record.removedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        for (const control of stages.keys()) if (node === control || node.contains(control)) settle(control);
      }
    }
  });
  // A bookmark can lose its glyph slot while still busy (a new account's
  // profile loading); watching the slot mark too lets it leave the queue.
  observer.observe(root, { subtree: true, childList: true, attributeFilter: ['aria-busy', 'data-held-slot'] });
  return () => {
    observer.disconnect();
    unsubscribe();
  };
}
