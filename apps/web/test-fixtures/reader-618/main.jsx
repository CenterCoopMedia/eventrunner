// Temporary (#618): one real BusyLabel in a button whose work stays busy for
// BUSY_MS. The page logs, by beacon, each press, every text written to a
// live region, and where focus is each second.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import BusyLabel from '../../src/components/BusyLabel.jsx';
import '../../src/generated/theme.css';
import '../../src/index.css';

const BUSY_MS = 40000;
const round = new URLSearchParams(location.search).get('round') || '0';
const log = (ev, extra = {}) => navigator.sendBeacon('/log', JSON.stringify({ round, ev, t: Date.now(), ...extra }));

new MutationObserver((records) => {
  for (const record of records) {
    const region = record.target.nodeType === 1 ? record.target.closest?.('[aria-live]') : record.target.parentElement?.closest('[aria-live]');
    if (region) log('region-text', { live: region.getAttribute('aria-live'), text: region.textContent });
  }
}).observe(document.body, { subtree: true, childList: true, characterData: true });

setInterval(() => {
  const active = document.activeElement;
  log('focus', { on: active?.id || active?.tagName });
}, 1000);

function App() {
  const [busy, setBusy] = useState(false);
  const press = () => {
    if (busy) return;
    log('press');
    setBusy(true);
    setTimeout(() => { setBusy(false); log('rest'); }, BUSY_MS);
    // Control: a plain polite region, written 20 s after the press, shows
    // whether the reader log can see live-region speech at all.
    setTimeout(() => {
      const control = document.getElementById('control');
      control.textContent = 'Control line for the reader check.';
      log('control-text', { text: control.textContent });
    }, 20000);
  };
  return (
    <main className="stage py-md">
      <h1>Late line check</h1>
      <p>Press the button. Its work stays busy for forty seconds.</p>
      {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the reader starts on the control */}
      <button id="save" type="button" autoFocus aria-busy={busy || undefined} onClick={press} className="btn btn-primary">
        <BusyLabel busy={busy} pending="Saving the session…">Save the session</BusyLabel>
      </button>
      <div id="control" aria-live="polite" aria-atomic="true" className="sr-only" />
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
log('load');
