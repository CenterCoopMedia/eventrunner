// /admin/pitches/settings: the call for sessions, the pitch form's choices,
// and the pitch emails, on one page apart from the queue (ADR 0008, admin
// review). Operators change them; staff see that only operators can.
//
// Settings save explicitly (direction: saving and publishing). The three
// forms keep their own checks and conflict notices, and an edit in any of
// them raises one save bar with Discard and Save changes.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { readPitchNoticeSettings } from 'shared/pitch';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { subscribePitchCall } from '../../lib/pitchSource.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { usePitchSettingsForms } from '../pitchSettingsForms.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import PitchCallSettings from '../components/PitchCallSettings.jsx';
import PitchFormOptions from '../components/PitchFormOptions.jsx';
import { PitchEmailSettings } from '../components/PitchEmails.jsx';
import SaveBar from '../components/SaveBar.jsx';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import AdminPageHeader, { AdminLoadingState } from '../components/adminChrome.jsx';
import { Notice } from '../components/formControls.jsx';
import { EditHold } from '../editHold.jsx';

export default function AdminPitchSettings() {
  const call = useAdminApi();
  const { isOperator } = useAuth();
  const { eventConfig } = useEventConfig();
  const [settings, setSettings] = useState(null);
  const [configError, setConfigError] = useState(false);
  const [noticeSettings, setNoticeSettings] = useState(null);
  useEffect(() => subscribePitchCall((value) => { setSettings(value); setConfigError(false); }, () => setConfigError(true)), []);
  useEffect(() => subscribeAdminDoc('session_pitch_settings/notices', (stored) => {
    setNoticeSettings({ ...readPitchNoticeSettings(stored), revision: stored?.revision ?? 0 });
  }), []);
  const forms = usePitchSettingsForms();
  const leaveGuard = useUnsavedNavigation(forms.count > 0, { blocked: forms.busy });

  // Staff read these settings; only an operator, who can change them, holds them.
  return (
    <EditHold holdKey={isOperator ? 'config/pitchCall' : null}>
    <div className="flex flex-col gap-md" inert={leaveGuard.pending ? '' : undefined}>
      <AdminPageHeader
        title="Pitch call settings"
        description="When the call is open, where people pitch, the choices on the pitch form, and the emails to people who pitch."
        breadcrumb={[{ label: 'Program' }, { label: 'Session pitches', to: '/admin/pitches' }]}
      />
      {!isOperator ? <Notice tone="info" message="Only operators can change these settings. Ask an operator to open or close the call." /> : null}
      {configError ? <Notice tone="caution" message="The call settings did not load, so they cannot be changed yet. Reload the page in a minute." /> : null}
      {isOperator && !settings && !configError ? <AdminLoadingState label="Loading the call settings…" /> : null}
      {isOperator && settings && !configError ? (
        <>
          <PitchCallSettings settings={settings} call={call} timeZone={eventConfig?.timezone} control={forms.control} />
          <PitchFormOptions settings={settings} call={call} control={forms.control} />
        </>
      ) : null}
      {isOperator && noticeSettings ? <PitchEmailSettings settings={noticeSettings} call={call} control={forms.control} /> : null}
      <SaveBar count={forms.count} where="in the pitch call settings" onSave={forms.saveAll} onDiscard={forms.discardAll} busy={forms.busy} />
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </div>
    </EditHold>
  );
}
