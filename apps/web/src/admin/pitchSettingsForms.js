// The pitch settings page saves three forms (the call, the form options and
// the emails) through one save bar. Each form keeps its own fields, checks
// and conflict handling, and tells the page how many of its fields changed,
// whether it is saving, and how to save or discard itself.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * The page side: the forms' reports, their total, and Save or Discard for
 * every changed form. Saving runs the changed forms in page order and stops
 * at the first one that refuses, so its message is the one in view.
 */
export function usePitchSettingsForms() {
  const forms = useRef(new Map()); // key -> { save, discard }
  const [states, setStates] = useState({}); // key -> { count, busy }
  const statesRef = useRef(states);
  statesRef.current = states;
  const control = useMemo(() => ({
    register(key, api) { forms.current.set(key, api); },
    unregister(key) {
      forms.current.delete(key);
      setStates((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    },
    report(key, state) {
      setStates((current) => (current[key]?.count === state.count && current[key]?.busy === state.busy
        ? current : { ...current, [key]: state }));
    },
  }), []);
  const changed = (key) => (statesRef.current[key]?.count ?? 0) > 0;
  // The bar closes once nothing is left to save, taking its focused button
  // with it, so the focus moves to the first saved form, where its result
  // shows.
  const saveAll = useCallback(async () => {
    let first = null;
    for (const [key, api] of [...forms.current]) {
      if (!changed(key)) continue;
      if (!(await api.save())) return false;
      first ??= api;
    }
    first?.focus?.();
    return true;
  }, []);
  const discardAll = useCallback(() => {
    for (const [key, api] of [...forms.current]) if (changed(key)) api.discard();
  }, []);
  const count = Object.values(states).reduce((total, state) => total + (state.count ?? 0), 0);
  const busy = Object.values(states).some((state) => state.busy);
  return { control, count, busy, saveAll, discardAll };
}

/**
 * The form side. `save` resolves true once saved, false when the form
 * refused or the server did; `discard` puts the saved values back.
 *
 * @param {ReturnType<typeof usePitchSettingsForms>['control']} control
 * @param {string} key
 * @param {{ count: number, busy: boolean, save: () => Promise<boolean>, discard: () => void, focus?: () => void }} form
 *   `focus` moves the focus to the form after the bar saved it.
 */
export function usePitchSettingsForm(control, key, { count, busy, save, discard, focus }) {
  const latest = useRef({ save, discard, focus });
  latest.current = { save, discard, focus };
  useEffect(() => {
    control.register(key, { save: () => latest.current.save(), discard: () => latest.current.discard(), focus: () => latest.current.focus?.() });
    return () => control.unregister(key);
  }, [control, key]);
  useEffect(() => { control.report(key, { count, busy }); }, [control, key, count, busy]);
}
