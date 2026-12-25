import { useEffect, useState } from 'react';
import AdminPendingSave, { useAdminSaveState } from './AdminPendingSave.jsx';
import { AdminLoadingState } from './adminChrome.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { FEATURE_CHOICES } from '../featureChoices.js';
import { settingsConflict } from '../settingsChanges.js';
import FeatureOffConfirmation from './FeatureOffConfirmation.jsx';
import { Notice, SaveStatus } from './formControls.jsx';
import Switch from './Switch.jsx';

/** Uses the same operator-only save as the Features page. */
export default function FeatureSwitch({ featureKeys }) {
  const { isOperator } = useAuth();
  const { features, liveFeatures, sources } = useEventConfig();
  const call = useAdminApi();
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [awaiting, setAwaiting] = useState(null);
  const [turningOff, setTurningOff] = useState(null);
  const ready = sources?.features === 'live';

  useEffect(() => {
    if (awaiting && (features?.[awaiting.key] === true) === awaiting.enabled) setAwaiting(null);
  }, [features, awaiting]);

  async function change(featureKey, checked) {
    if (!isOperator || !ready || awaiting) return;
    if (!checked) {
      setTurningOff(featureKey);
      return;
    }
    await save(featureKey, checked);
  }

  async function save(featureKey, checked) {
    if (!isOperator || !ready || awaiting || !beginSave(true)) return;
    setError('');
    setSaved('');
    try {
      await call('updateFeatures', {
        features: {
          changes: { [featureKey]: checked },
          expected: { [featureKey]: (liveFeatures ?? features)?.[featureKey] ?? null },
        },
      }, { alreadyDone: 'unconfirmed' });
      setAwaiting({ key: featureKey, enabled: checked });
      setSaved(`${FEATURE_CHOICES[featureKey].label} setting saved.`);
    } catch (err) {
      if (captureUnconfirmed(err)) return;
      setError(settingsConflict(err, { [`features.${featureKey}`]: FEATURE_CHOICES[featureKey].label })?.message ?? err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-xs">
      {featureKeys.map((key) => {
        const label = FEATURE_CHOICES[key].label;
        const enabled = features?.[key] === true;
        return isOperator ? (
          <Switch
            key={key}
            name={key}
            label={label}
            checked={enabled}
            onChange={(checked) => change(key, checked)}
            disabled={!ready || saving || Boolean(awaiting)}
            aria-busy={saving || undefined}
            hint={saving ? 'Saving the setting…' : !ready || awaiting ? 'Waiting for the current settings…' : 'Changes save immediately.'}
          />
        ) : (
          <p key={key} className="text-admin-sm text-admin-ink-secondary">{label}: {enabled ? 'On' : 'Off'}. Only an operator can change this setting.</p>
        );
      })}
      <AdminPendingSave busy={saving} unconfirmed={unconfirmed} to="/admin/features" offline={offline} />
      {isOperator && (!ready || awaiting) ? <AdminLoadingState recover quiet label="Loading the current settings…" /> : null}
      {error ? <Notice tone="error" message={error} /> : null}
      {saved ? <SaveStatus message={saved} /> : null}
      {turningOff ? (
        <FeatureOffConfirmation
          labels={[FEATURE_CHOICES[turningOff].label]}
          onConfirm={() => { setTurningOff(null); save(turningOff, false); }}
          onClose={() => setTurningOff(null)}
        />
      ) : null}
    </div>
  );
}
