// "Event time (ET)" or "Your time (PT)" (issue #1733). It is drawn only for
// a reader whose clock differs from the event's (lib/scheduleZone.js).
import SegmentedControl from '../forms/SegmentedControl.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

export default function ZoneSwitch({ zoneSwitch }) {
  const { text } = usePublicLanguage();
  if (!zoneSwitch) return null;
  const { names, value, onChange } = zoneSwitch;
  return (
    <div className="no-print mt-xs">
      <SegmentedControl
        label={text('Time zone', 'Zona horaria')}
        hideLabel
        options={[
          { value: 'event', label: text(`Event time (${names.event})`, `Hora del evento (${names.event})`) },
          { value: 'yours', label: text(`Your time (${names.yours})`, `Tu hora (${names.yours})`) },
        ]}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
