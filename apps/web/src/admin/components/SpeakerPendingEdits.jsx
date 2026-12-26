// The changes waiting for review on a speaker (`speakers.pendingEdits`), each
// beside the value the profile has now, so staff read them before they apply
// or discard. The look is the organization editor's "Edit waiting for review".
import { defaultAvatarUrl } from '../../lib/mediaSource.js';
import AssetImage from '../../components/media/AssetImage.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { listWords } from '../listWords.js';
import { changedFieldsOf, pendingFieldsOf, speakerFieldText } from '../speakerRecord.js';
import { formatPublishedAt, toMillis } from '../versionHistory.js';
import { DestructiveConfirm, Panel, primaryButtonClass } from './formControls.jsx';

function FieldValue({ column, field, value, name, empty }) {
  const text = speakerFieldText(value);
  return (
    <dd className="min-w-0 text-admin-sm">
      <span className="block text-admin-xs text-admin-ink-secondary">{column}</span>
      {!text ? <span className="text-admin-ink-secondary">{empty}</span>
        : field === 'headshotPath' ? (
          <AssetImage path={text} alt={`${column} ${defaultAvatarUrl(text) ? 'default avatar' : `photo of ${name}`}`}
            className="aspect-square w-40 max-w-full rounded-admin bg-admin-ground-input object-cover" />
        ) : <span className="whitespace-pre-line wrap-anywhere text-admin-ink">{text}</span>}
    </dd>
  );
}

/**
 * @param {{ speaker: object, labels: Record<string, string>, timeZone?: string,
 *           busy: string|null, disabled: boolean,
 *           onApply: (pendingEditsAt: number|null) => void,
 *           onDiscard: (pendingEditsAt: number|null) => void }} props
 *   `labels` also sets the order of the fields. Both actions name the changes
 *   by their stamp, so the server refuses a press about changes that the
 *   speaker has replaced since (#1790).
 */
export default function SpeakerPendingEdits({ speaker, labels, timeZone, busy, disabled, onApply, onDiscard }) {
  const pending = pendingFieldsOf(speaker);
  if (pending.length === 0) return null;
  const queued = Object.keys(labels).filter((field) => pending.includes(field));
  const differs = changedFieldsOf(speaker);
  const changed = queued.filter((field) => differs.includes(field));
  const same = queued.filter((field) => !differs.includes(field));
  const words = (fields) => listWords(fields.map((field) => labels[field]));
  const name = speaker.displayName || 'this speaker';
  const queuedPhoto = speaker.pendingEdits?.headshotPath;
  const discardsPhoto = typeof queuedPhoto === 'string' && queuedPhoto !== speaker.headshotPath
    && queuedPhoto.startsWith(`speaker-photos/${speaker.id}/`);
  const stamp = toMillis(speaker.pendingEditsAt);
  const at = formatPublishedAt(stamp, timeZone);
  const sent = [speaker.pendingEditsBy ? `by ${speaker.pendingEditsBy}` : '', at ? `on ${at}` : ''].filter(Boolean).join(' ');
  return (
    <div role="region" aria-label="Changes to review" className="mb-md">
      <Panel
        title="Changes to review"
        description={`${sent ? `Last sent ${sent}. ` : ''}Apply replaces the current profile values.${changed.includes('headshotPath') ? ' The previous photo stays if another speaker or site content uses it.' : ''}`}
      >
        {changed.length ? (
          <dl className="flex flex-col gap-sm">
            {changed.map((field) => (
              <div key={field} className="grid gap-2xs border-b-admin-hairline border-admin-rule-hairline pb-sm last:border-b-0 sm:grid-cols-[8rem_1fr_1fr]">
                <dt className="text-admin-sm font-semibold text-admin-ink">{labels[field]}</dt>
                <FieldValue column="Current" field={field} value={speaker[field]} name={name} empty="Empty" />
                <FieldValue column="Proposed" field={field} value={speaker.pendingEdits[field]} name={name} empty="Empty. Apply clears the field." />
              </div>
            ))}
          </dl>
        ) : null}
        {same.length ? <p className="text-admin-sm text-admin-ink-secondary">No change in {words(same)}.</p> : null}
        <div className="mt-sm flex flex-wrap items-center gap-xs">
          <button type="button" className={primaryButtonClass} onClick={() => onApply(stamp)}
            disabled={disabled && busy !== 'apply'} aria-busy={busy === 'apply' || undefined}>
            <BusyLabel busy={busy === 'apply'} pending="Applying the changes…">Apply changes</BusyLabel>
          </button>
          <DestructiveConfirm
            trigger="Discard changes"
            title={`Discard changes to ${name}`}
            confirmLabel="Discard pending changes"
            consequence={`This removes the proposed changes to ${words(changed.length ? changed : same)}. The profile stays as it is.${discardsPhoto ? ' Cleanup permanently deletes an unused queued photo. The photo stays if another speaker or site content uses it.' : ''}`}
            permanence="This cannot be undone."
            busy={busy === 'discard'}
            busyLabel="Discarding the changes…"
            disabled={disabled}
            seen={stamp}
            onConfirm={onDiscard}
          />
        </div>
      </Panel>
    </div>
  );
}
