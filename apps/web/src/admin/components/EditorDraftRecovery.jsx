import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { sameValue } from '../editConflict.jsx';
import { useLocalDraft } from '../useLocalDraft.js';
import { Panel, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function restoreValue(current, original, copy) {
  if (sameValue(original, copy)) return current;
  if (![current, original, copy].every(isRecord)) return copy;

  const fields = new Set([...Object.keys(current), ...Object.keys(copy)]);
  return Object.fromEntries([...fields].flatMap((field) => {
    if (Object.hasOwn(copy, field)) return [[field, restoreValue(current[field], original[field], copy[field])]];
    return Object.hasOwn(original, field) ? [] : [[field, current[field]]];
  }));
}

export function useEditorDraftRecovery({ docPath, revision, value, baseline, dirty, enabled = true }) {
  const { user } = useAuth();
  const { eventConfig } = useEventConfig();
  const initial = JSON.stringify(baseline);
  const local = useLocalDraft({
    accountId: user?.uid, docPath, version: String(revision ?? 'new'),
    value: JSON.stringify(value), baseline: initial, dirty,
    enabled: enabled && baseline != null && !isReadOnlyDemo(eventConfig),
  });
  function restore() {
    const raw = local.restore(initial);
    if (raw === null) return null;
    try {
      const original = JSON.parse(local.recovery.baseline);
      const copy = JSON.parse(raw);
      return Object.fromEntries(Object.entries(value).map(([field, current]) => [
        field,
        Object.hasOwn(copy, field) ? restoreValue(current, original[field], copy[field]) : current,
      ]));
    } catch {
      local.discard();
      return null;
    }
  }
  return {
    recovery: local.recovery, changed: local.recovery?.baseline !== initial,
    restore, discard: local.discard,
    saved: (submitted, shown = submitted) => local.saved(JSON.stringify(submitted), JSON.stringify(shown)),
  };
}

export default function EditorDraftRecovery({ draft, onRestore }) {
  if (!draft.recovery) return null;
  return (
    <Panel title="Unsaved text found on this browser">
      <p>{draft.changed
        ? 'The saved version changed since this copy was kept. Review the restored fields before you save.'
        : 'Restore your unsaved text, or discard this local copy.'}</p>
      <div className="flex flex-wrap gap-sm">
        <button type="button" className={primaryButtonClass} onClick={() => {
          const restored = draft.restore();
          if (restored) onRestore(restored);
        }}>Restore</button>
        <button type="button" className={secondaryButtonClass} onClick={draft.discard}>Discard local copy</button>
      </div>
    </Panel>
  );
}
