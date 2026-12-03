// The pitch settings page saves three forms (the call, the form options and
// the emails) through one save bar. Each form keeps its own fields, checks
// and conflict handling, and tells the page how many of its fields changed,
// whether it is saving, and how to save or discard itself.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** The form that can open intake; the save bar saves it after the others. */
const CALL = 'call';

/**
 * The page side: the forms' reports, their total, and Save or Discard for
 * every changed form. Saving runs the changed forms in page order, except
 * the call form, which runs last: it can open intake, and intake must not
 * open while the options or emails it shows can still fail to save. Saving
 * stops at the first form that refuses and moves the focus to that form, so
 * its message is brought into view even when the bar was pressed far from it.
 */
export function usePitchSettingsForms() {
  const forms = useRef(new Map()); // key -> { save, discard, focus, reveal }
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
    const pageOrder = [...forms.current];
    const saveOrder = [...pageOrder.filter(([key]) => key !== CALL), ...pageOrder.filter(([key]) => key === CALL)];
    const saved = new Set();
    for (const [key, api] of saveOrder) {
      if (!changed(key)) continue;
      if (!(await api.save())) {
        api.reveal();
        return false;
      }
      saved.add(key);
    }
    pageOrder.find(([key]) => saved.has(key))?.[1].focus();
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
 * @param {{ count: number, busy: boolean, save: () => Promise<boolean>, discard: () => void, formRef: { current: HTMLElement | null } }} form
 *   `formRef` is the focusable form: it takes the focus after the bar saved
 *   it, and after it refused unless it already moved the focus to a field.
 */
export function usePitchSettingsForm(control, key, { count, busy, save, discard, formRef }) {
  const latest = useRef({ save, discard });
  latest.current = { save, discard };
  useEffect(() => {
    control.register(key, {
      save: () => latest.current.save(),
      discard: () => latest.current.discard(),
      focus: () => formRef.current?.focus(),
      reveal: () => {
        const form = formRef.current;
        if (form && !form.contains(form.ownerDocument.activeElement)) form.focus();
      },
    });
    return () => control.unregister(key);
  }, [control, key, formRef]);
  useEffect(() => { control.report(key, { count, busy }); }, [control, key, count, busy]);
}
