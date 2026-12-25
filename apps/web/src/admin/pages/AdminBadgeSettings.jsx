import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
// Badge configuration (issue #14), wired to updateBadges.
//
// config/badges is `{ categories: [{ id, label, maxPicks, badges: [{ id,
// label }] }] }` — attendees self-select from this set, capped per category
// by maxPicks. Whole-doc replace, so the form always sends the
// complete set of categories.
//
// config/badges has no build-time snapshot (badges are live-only), so this
// form starts empty until the runtime doc arrives.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import SavedUndo from '../savedUndo.jsx';
import { FieldError, Panel, ServerErrorSummary, TextField } from '../components/formControls.jsx';
import FeatureSwitch from '../components/FeatureSwitch.jsx';
import AdminPageHeader from '../components/adminChrome.jsx';
import SaveBar from '../components/SaveBar.jsx';
import { saveBarCount } from '../components/SettingsLayout.jsx';
import { AddItemButton, RemoveItemButton, afterRender } from '../components/listItemControls.jsx';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import '../components/settingsLayout.css';
import { EditHold } from '../editHold.jsx';

/** The form's id, so the save bar's Save changes submits it. */
const FORM_ID = 'admin-badge-settings';

function toForm(badges) {
  const categories = Array.isArray(badges?.categories) ? badges.categories : [];
  return categories.map((category) => ({
    id: category?.id ?? '',
    label: category?.label ?? '',
    maxPicks: Number.isInteger(category?.maxPicks) ? category.maxPicks : 1,
    badges: Array.isArray(category?.badges)
      ? category.badges.map((badge) => ({ id: badge?.id ?? '', label: badge?.label ?? '' }))
      : [],
  }));
}

function toPayload(categories) {
  return {
    categories: categories.map((category) => {
      const maxPicks = Number(category.maxPicks);
      return {
        id: category.id,
        label: category.label,
        maxPicks: Number.isInteger(maxPicks) ? maxPicks : category.maxPicks,
        badges: category.badges.map((badge) => ({ id: badge.id, label: badge.label })),
      };
    }),
  };
}

const CONFLICT_LABELS = { categories: 'Categories' };

function shownField(field, value) {
  if (field !== 'categories' || !Array.isArray(value) || value.length === 0) return 'Empty';
  return value.map((category) => category?.label || 'Unnamed category').join(', ');
}

export default function AdminBadgeSettings() {
  const { badges, sources } = useEventConfig();
  const call = useAdminApi();
  const { showToast } = useToast();

  const [categories, setCategories] = useState(() => toForm(badges));
  const [error, setError] = useState(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, dismiss, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  // The last save, with its Undo. It shows until the set is edited again;
  // once Undo is pressed it stays, so a refusal is always said.
  const [outcome, setOutcome] = useState(null);
  const saveCount = useRef(0);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const listRef = useRef(null);
  const addCategoryRef = useRef(null);
  const pendingRef = useRef(null);
  // Keyed on CONFIG/BADGES' own readiness (never the aggregate `source`):
  // this doc is overlay-only and a whole-doc replace, so saving before it has
  // arrived would replace the configured set with an empty one.
  const adoptedRef = useRef(sources.badges === 'live');
  // The set this page last loaded or saved: the save bar's count and
  // Discard's target. State, so the count follows a save.
  const [saved, setSaved] = useState(categories);
  const edit = useEditConflict();
  const badgesOpened = useRef(false);
  useEffect(() => {
    if (badgesOpened.current || sources.badges !== 'live') return;
    badgesOpened.current = true;
    edit.adopt(badges);
  }, [sources.badges, badges, edit]);

  useEffect(() => {
    if (adoptedRef.current || sources.badges !== 'live') return;
    adoptedRef.current = true;
    const adopted = toForm(badges);
    setSaved(adopted);
    setCategories(adopted);
  }, [sources.badges, badges]);

  // The live set that a Discard after a lost save put in the form. A set with
  // no edit follows it until the next save, because it can lag behind the save.
  const followed = useRef(null);
  function showLive() {
    followed.current = badges;
    const shown = toForm(badges);
    setSaved(shown);
    setCategories(shown);
    edit.reopen(badges);
  }
  useEffect(() => {
    if (followed.current && followed.current !== badges && categories === saved) showLive();
  });

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // When a save's answer is lost, the focus goes to the notice that says
  // what to do.
  useEffect(() => {
    if (unconfirmedSave) pendingRef.current?.focus();
  }, [unconfirmedSave]);

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  const errorFor = (field) => fieldErrors.get(field);

  // The whole set is saved at once, so any difference is one change per
  // category or badge row that differs, plus each added or removed row.
  const changeCount = useMemo(() => {
    let count = Math.abs(saved.length - categories.length);
    categories.forEach((category, index) => {
      const before = saved[index];
      if (!before) return;
      const { badges: rows, ...fields } = category;
      const { badges: savedRows, ...savedFields } = before;
      if (JSON.stringify(fields) !== JSON.stringify(savedFields)) count += 1;
      count += Math.abs(rows.length - savedRows.length);
      rows.forEach((row, rowIndex) => {
        if (savedRows[rowIndex] && JSON.stringify(row) !== JSON.stringify(savedRows[rowIndex])) count += 1;
      });
    });
    return count;
  }, [categories, saved]);
  const leaveGuard = useUnsavedNavigation(changeCount > 0 || saving, { blocked: saving });

  const setCategory = (index, patch) =>
    setCategories((current) =>
      current.map((category, i) => (i === index ? { ...category, ...patch } : category)),
    );

  const categoryAt = (index) => listRef.current?.children[index] ?? null;

  function addCategory() {
    setCategories((current) => [...current, { id: '', label: '', maxPicks: 1, badges: [] }]);
    afterRender(() => categoryAt(categories.length)?.querySelector('input')?.focus());
  }

  function removeCategory(index) {
    setCategories((current) => current.filter((_, i) => i !== index));
    // Focus goes to the remove control now in its place, or to Add category.
    afterRender(() => {
      const next = (categoryAt(index) ?? categoryAt(index - 1))?.querySelector('[data-remove-category] button');
      (next ?? addCategoryRef.current)?.focus();
    });
  }

  function addBadge(index) {
    const category = categories[index];
    setCategory(index, { badges: [...category.badges, { id: '', label: '' }] });
    afterRender(() => categoryAt(index)?.querySelector('[data-badges] > li:last-child input')?.focus());
  }

  function removeBadge(index, badgeIndex) {
    const category = categories[index];
    setCategory(index, { badges: category.badges.filter((_, j) => j !== badgeIndex) });
    afterRender(() => {
      const rows = categoryAt(index)?.querySelectorAll('[data-badges] > li') ?? [];
      const next = rows[badgeIndex] ?? rows[badgeIndex - 1];
      (next?.querySelector('[data-remove-badge-holder] button') ?? categoryAt(index)?.querySelector('[data-add-badge] button'))?.focus();
    });
  }

  // Put back the set as this page last loaded or saved it, or as the site has
  // it when a lost save may have changed it.
  function discard() {
    if (edit.unsure('categories')) showLive();
    else setCategories(saved);
    dismiss();
    setError(null);
    setOutcome((current) => (current?.pressed ? current : null));
    showToast('Changes discarded.');
  }

  function submit(event) {
    event.preventDefault();
    save();
  }

  async function save() {
    if (saving) return;
    if (!beginSave(true)) return;
    setError(null);
    setOutcome(null);
    const sent = categories;
    const doc = {
      ...toPayload(sent),
      ...(Array.isArray(badges?.customBadgeBlockList)
        ? { customBadgeBlockList: badges.customBadgeBlockList } : {}),
      // The policy version travels with the list it describes (ADR 0011).
      ...(typeof badges?.customBadgePolicyVersion === 'string'
        ? { customBadgePolicyVersion: badges.customBadgePolicyVersion } : {}),
    };
    try {
      // The whole doc is replaced, so every key opened or sent is checked.
      const expected = edit.expectedWhole(doc, badges);
      await call('updateBadges', { badges: doc, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      edit.adopt(doc);
      followed.current = null;
      setSaved(sent);
      const prior = toForm(expected);
      saveCount.current += 1;
      setOutcome({
        key: saveCount.current,
        set: sent,
        undo: async () => {
          setOutcome((current) => (current ? { ...current, pressed: true } : current));
          const back = { ...doc, ...toPayload(prior) };
          await call('updateBadges', { badges: back, expected: doc });
          edit.adopt(back);
          setSaved(prior);
          setCategories((current) => (current === sent ? prior : current));
        },
      });
    } catch (err) {
      if (edit.capture(err)) return;
      edit.noteLost(err, doc);
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <EditHold holdKey="config/badges">
    <form id={FORM_ID} ref={formRef} className="flex flex-col gap-md" onSubmit={submit}>
      <AdminPageHeader
        title="Badges"
        description="The badges attendees pick for their profiles, in categories, with a limit on how many each person may choose in each."
        identifiers={`${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}`}
      />

      <FeatureSwitch featureKeys={['badges', 'customBadges']} />

      {/* One sentence from the first frame, so a save result never moves the work. */}
      <p className="admin-settings-status admin-settings-status--undo" role="status">
        {outcome && (outcome.pressed || outcome.set === categories) ? (
          <SavedUndo key={outcome.key} inline message="Saved. Attendees see the new set immediately."
            undo={outcome.undo} undone="Undone. Attendees see the earlier set again." />
        ) : <span>Changes reach attendee profiles as soon as you save them.</span>}
      </p>
      <div ref={pendingRef} tabIndex={-1} className="admin-settings-pending">
        <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
      </div>
      <EditConflictNotice
        conflict={edit.conflict}
        latest={badges}
        labels={CONFLICT_LABELS}
        format={shownField}
        busy={saving}
        onSaveMine={() => { edit.overrule(badges); save(); }}
        onDiscardMine={() => {
          const latest = toForm(badges);
          setSaved(latest);
          setCategories(latest);
          edit.adopt(badges);
        }}
      />
      <ServerErrorSummary error={error} errorRef={errorRef} formRef={formRef} />

      <Panel
        title="Categories"
        description="Attendees choose badges within each category, up to its limit."
        actions={<AddItemButton ref={addCategoryRef} onClick={addCategory}>Add category</AddItemButton>}
      >
        {categories.length === 0 ? (
          <p className="text-admin-sm text-admin-ink-secondary">No badge categories yet. Add one to let attendees pick badges.</p>
        ) : (
          <ol ref={listRef} className="admin-settings-row-list">
            {categories.map((category, index) => {
              const at = `badges.categories[${index}]`;
              const n = index + 1;
              const name = category.label.trim();
              return (
                <li key={index} className="admin-settings-row-card" aria-labelledby={`badge-category-${n}`}>
                  <div className="admin-settings-row-heading">
                    <h3 id={`badge-category-${n}`} className="min-w-0 break-words text-admin-base font-bold text-admin-ink">
                      Category {n}{name ? <span className="font-normal text-admin-ink-secondary">: {name}</span> : null}
                    </h3>
                    <span data-remove-category>
                      <RemoveItemButton
                        name={`Remove category ${n}${name ? `, ${name}` : ''}`}
                        onClick={() => removeCategory(index)}
                      />
                    </span>
                  </div>
                  <div className="admin-settings-fields">
                    <TextField
                      label={`Category ${n} label`}
                      hint="The name attendees see above these badges."
                      value={category.label}
                      onChange={(value) => setCategory(index, { label: value })}
                      error={errorFor(`${at}.label`)}
                    />
                    <TextField
                      label={`Category ${n} id`}
                      hint="Lowercase letters, numbers and hyphens. Keep it once attendees have picked badges."
                      className="font-admin-data"
                      value={category.id}
                      onChange={(value) => setCategory(index, { id: value })}
                      error={errorFor(`${at}.id`)}
                    />
                    <TextField
                      label={`Category ${n} max picks`}
                      hint="How many badges one person may choose here."
                      type="number"
                      min="1"
                      width="xs"
                      className="tabular-nums"
                      value={category.maxPicks}
                      onChange={(value) =>
                        setCategory(index, { maxPicks: value === '' ? '' : Number(value) })
                      }
                      error={errorFor(`${at}.maxPicks`)}
                    />
                  </div>

                  <div className="mt-sm flex flex-wrap items-center justify-between gap-xs" data-add-badge>
                    <h4 className="font-admin-ui text-admin-base font-bold text-admin-ink">Badges</h4>
                    <AddItemButton onClick={() => addBadge(index)}>
                      Add badge<span className="sr-only"> to category {n}</span>
                    </AddItemButton>
                  </div>
                  {category.badges.length === 0 ? (
                    <p className="mt-xs text-admin-sm text-admin-ink-secondary">No badges in this category yet.</p>
                  ) : (
                    <ol className="mt-xs flex flex-col gap-sm" data-badges>
                      {category.badges.map((badge, badgeIndex) => (
                        <li key={badgeIndex} className="grid items-end gap-sm sm:grid-cols-[1fr,1fr,auto]">
                          <TextField
                            label={`Badge ${badgeIndex + 1} label — category ${n}`}
                            value={badge.label}
                            onChange={(value) =>
                              setCategory(index, {
                                badges: category.badges.map((b, j) => (j === badgeIndex ? { ...b, label: value } : b)),
                              })
                            }
                          />
                          <TextField
                            label={`Badge ${badgeIndex + 1} id — category ${n}`}
                            className="font-admin-data"
                            value={badge.id}
                            onChange={(value) =>
                              setCategory(index, {
                                badges: category.badges.map((b, j) => (j === badgeIndex ? { ...b, id: value } : b)),
                              })
                            }
                            error={errorFor(`${at}.badges[${badgeIndex}].id`)}
                          />
                          <span data-remove-badge-holder>
                            <RemoveItemButton
                              name={`Remove badge ${badgeIndex + 1}${badge.label.trim() ? `, ${badge.label.trim()}` : ''}, from category ${n}`}
                              onClick={() => removeBadge(index, badgeIndex)}
                            />
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {/* The total over all categories has no one field (#2616). */}
        {errorFor('badges') ? <div className="mt-sm"><FieldError message={errorFor('badges')} /></div> : null}
      </Panel>

      <SaveBar
        count={saveBarCount(changeCount, { saving, unconfirmed: unconfirmedSave })}
        where="in badges"
        form={FORM_ID}
        onDiscard={discard}
        busy={saving}
      />
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </form>
    </EditHold>
  );
}
