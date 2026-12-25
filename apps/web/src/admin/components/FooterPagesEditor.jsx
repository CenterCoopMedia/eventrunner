import { useEffect, useRef, useState } from 'react';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { navItemFor } from '../../lib/siteNavigation.js';
import { useAdminApi } from '../adminApi.js';
import { applySettingsChanges, settingsChanges, settingsConflict, undoneSettings, withLostSettings } from '../settingsChanges.js';
import { mayBeStored } from './AdminPendingSave.jsx';
import SavedUndo from '../savedUndo.jsx';
import { moveItem } from '../reorder.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import { ActionFeedback } from './ActionFeedback.jsx';
import { OrderAnnouncement, ReorderControls, bindReorderDrop } from './ReorderControls.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import {
  CheckboxField, Panel, SelectField, TextField, fieldHintClass, fieldLabelClass, linkButtonClass, primaryButtonClass,
} from './formControls.jsx';

export default function FooterPagesEditor({ pageRows, ready, disabled, onEditStateChange }) {
  const { eventConfig, liveEventConfig, features, available } = useEventConfig();
  const call = useAdminApi();
  const stored = eventConfig?.footerPageGroup;
  const storedLight = eventConfig?.lightViewPageIds;
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const saveCount = useRef(0);
  const [announcement, setAnnouncement] = useState('');
  const saving = useRef(false);
  const baseline = useRef(null);
  // The changes of saves whose answer was lost: the site may have them.
  const lost = useRef(null);
  const current = saved && saved.base === stored ? saved.group : stored;
  const currentLight = saved && saved.lightBase === storedLight ? saved.lightPageIds : storedLight;
  const { lightPageIds, ...group } = draft
    ?? { ...(current ?? { heading: '', pageIds: null }), lightPageIds: Array.isArray(currentLight) ? currentLight : [] };
  const picks = pageRows
    .map(({ id, live }) => ({ id, order: live?.order ?? 0, system: live?.systemPage === true, item: navItemFor(live, features) }))
    .filter(({ item }) => item && !item.custom)
    .sort((a, b) => a.order - b.order || a.item.label.localeCompare(b.item.label));
  const selected = Array.isArray(group.pageIds) ? group.pageIds : null;
  const names = new Map(picks.map(({ id, item }) => [id, item.label]));
  const lightPicks = picks.filter(({ system }) => !system).map(({ id }) => id);
  // A chosen page that is hidden now stays listed, so it can be cleared.
  const lightRows = [...lightPicks, ...lightPageIds.filter((id) => !lightPicks.includes(id))];
  const dirty = draft !== null;
  const locked = !ready || !available?.event || disabled || busy || undoing;

  useEffect(() => {
    onEditStateChange({ dirty, busy: busy || undoing });
  }, [dirty, busy, undoing, onEditStateChange]);
  useEffect(() => () => onEditStateChange({ dirty: false, busy: false }), [onEditStateChange]);

  function change(fields) {
    setFeedback(null);
    setOutcome(null);
    if (!dirty) baseline.current = {
      form: { footerPageGroup: { heading: group.heading || null, pageIds: selected }, lightViewPageIds: lightPageIds },
      stored: {
        footerPageGroup: current !== stored ? current : (liveEventConfig ?? eventConfig)?.footerPageGroup,
        lightViewPageIds: currentLight !== storedLight ? currentLight : (liveEventConfig ?? eventConfig)?.lightViewPageIds,
      },
    };
    setDraft({ ...group, lightPageIds, ...fields });
  }

  function move(from, to) {
    if (locked || !selected) return false;
    const next = moveItem(selected, from, to);
    if (next === selected) return false;
    setAnnouncement(`${names.get(next[to]) ?? next[to]} moved to position ${to + 1} of ${next.length}.`);
    change({ pageIds: next });
    return true;
  }

  async function save() {
    if (locked || !dirty || saving.current) return;
    const next = { heading: group.heading?.trim() || null, pageIds: selected };
    saving.current = true;
    setBusy(true);
    setFeedback(null);
    const loaded = { ...baseline.current, stored: withLostSettings(baseline.current.stored, lost.current, liveEventConfig ?? eventConfig) };
    baseline.current = loaded;
    const sent = settingsChanges(
      loaded.form, { footerPageGroup: next, lightViewPageIds: lightPageIds }, loaded.stored, lost.current,
    );
    try {
      await call('updateEventConfig', { event: sent }, { alreadyDone: 'unconfirmed' });
      lost.current = null;
      setSaved({ base: stored, group: next, lightBase: storedLight, lightPageIds });
      setDraft(null);
      saveCount.current += 1;
      setOutcome({
        key: saveCount.current,
        undo: async () => {
          setUndoing(true);
          try {
            await call('updateEventConfig', { event: undoneSettings(sent) });
            setSaved(null);
          } finally {
            setUndoing(false);
          }
        },
      });
    } catch (error) {
      if (mayBeStored(error)) lost.current = applySettingsChanges(lost.current, sent.changes);
      setFeedback({ tone: 'error', message: settingsConflict(error)?.message ?? error.message });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Panel title="Footer pages">
      <div className="flex flex-col gap-sm">
        <TextField label="Group heading" value={group.heading ?? ''} placeholder="Site pages"
          hint="Leave blank to use Site pages."
          disabled={locked} onChange={(heading) => change({ heading })} />
        <CheckboxField label="Choose which pages appear" checked={selected !== null} disabled={locked}
          hint="With this off, the footer follows the order of your public pages."
          onChange={(checked) => change({ pageIds: checked ? picks.map(({ id }) => id) : null })} />
        {selected ? (
          <>
            <SelectField label="Add a page" value="" disabled={locked}
              options={[{ value: '', label: 'Select a page' }, ...picks
                .filter(({ id }) => !selected.includes(id))
                .map(({ id, item }) => ({ value: id, label: item.label }))]}
              onChange={(id) => { if (id) change({ pageIds: [...selected, id] }); }} />
            <OrderAnnouncement message={announcement} />
            {selected.length ? (
              <ol className="divide-y divide-admin-rule-hairline">
                {selected.map((id, index) => {
                  const label = names.get(id) ?? id;
                  return (
                    <li key={id} className="flex flex-wrap items-center justify-between gap-xs py-2xs"
                      {...bindReorderDrop('footer-pages:', index, move)}>
                      <span className="break-words">{label}{names.has(id) ? null : ' (unavailable)'}</span>
                      <div className="flex items-center gap-xs">
                        <ReorderControls label={label} index={index} count={selected.length}
                          dragToken={`footer-pages:${index}`} onMove={move} disabled={locked} />
                        <AdminIconControl label={`Remove ${label}`} icon="delete" className={linkButtonClass} disabled={locked}
                          onClick={() => change({ pageIds: selected.filter((item) => item !== id) })} />
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : null}
          </>
        ) : null}
        {features?.lightView === true && lightRows.length ? (
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-xs">
            <legend className={fieldLabelClass}>Pages in the light version</legend>
            <p className={fieldHintClass}>
              The text of these pages also appears on the light version, under the schedule and speakers.
            </p>
            {lightRows.map((id) => (
              <CheckboxField key={id} label={`${names.get(id) ?? id}${names.has(id) ? '' : ' (unavailable)'}`}
                checked={lightPageIds.includes(id)}
                onChange={(checked) => change({
                  lightPageIds: lightRows.filter((row) => (row === id ? checked : lightPageIds.includes(row))),
                })} />
            ))}
          </fieldset>
        ) : null}
        <div className="flex flex-wrap items-center gap-xs">
          <button type="button" className={primaryButtonClass} disabled={(locked && !busy) || !dirty}
            aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={save}>
            <BusyLabel busy={busy} pending="Saving the footer pages…">Save footer pages</BusyLabel>
          </button>
          {dirty ? <button type="button" className={linkButtonClass} disabled={busy}
            onClick={() => { setDraft(null); setAnnouncement(''); setFeedback(null); }}>Cancel</button> : null}
        </div>
        {outcome ? <SavedUndo key={outcome.key} message="Footer pages saved." undo={outcome.undo} undone="Undone. The footer pages are back to how they were before your change." /> : null}
        {feedback ? <ActionFeedback {...feedback} /> : null}
      </div>
    </Panel>
  );
}
