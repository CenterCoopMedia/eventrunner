import AdminPendingSave, { useAdminSaveState } from '../AdminPendingSave.jsx';
import { AdminLoadingState } from '../adminChrome.jsx';
// Asset detail panel: the file's facts, its editable description, where it
// is used, and delete. Admin-only (design brief §5.2, admin story part 2
// "the cut file") — a print shop's cabinet of engravings, not a photo
// gallery. The thumbnail is evidence; the metadata is the point, so every
// fact below is set in the data face.
//
// The usage list is the reason this screen exists rather than a row of icons
// in the grid. Deleting an asset that a published page renders leaves a hole
// in the live site, so the scan runs when the modal opens and the delete
// button says what it will break. `mediaDelete` refuses an in-use asset with
// a 409 regardless — the server decides, this only makes the decision
// legible — and confirming re-sends with `force`.
//
// For staff (issue 186) a branding asset — one in the branding folder, or
// one a theme slot or the social card names — is read-only here: the words
// and the delete are the operator's, the server refuses both, and the modal
// says so once instead of offering controls that fail. `operator` is the
// caller's tier; it defaults closed.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MAX_CAPTION_LENGTH, MAX_CREDIT_LENGTH } from 'shared/imageCaption';
import { formatBytes, typeLabel } from '../../../lib/mediaUpload.js';
import {
  DestructiveConfirm,
  Notice,
  SaveStatus,
  TextAreaField,
  TextField,
  primaryButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from '../formControls.jsx';
import AssetImage from '../../../components/media/AssetImage.jsx';
import {
  BRANDING_NOTE,
  isBrandingAsset,
  mediaErrorMessage,
  referencedByBranding,
} from './mediaErrors.js';
import SidePanel from '../SidePanel.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../UnsavedChanges.jsx';
import BusyLabel from '../../../components/BusyLabel.jsx';
import AssetReplacement from './AssetReplacement.jsx';
import { EditConflictNotice, useEditConflict } from '../../editConflict.jsx';

const TEXT_LABELS = { alt: 'Image description', title: 'Title', caption: 'Caption (optional)', credit: 'Credit (optional)' };

function usageLocation(reference) {
  const [stored, id] = (reference.docPath ?? '').split('/');
  const collection = stored?.replace(/_drafts$/, '');
  const locations = {
    cmsPages: ['Page', `/admin/pages/${encodeURIComponent(id ?? '')}`],
    cmsContent: ['Content block', '/admin/pages'],
    cmsSchedule: ['Session', `/admin/sessions/${encodeURIComponent(id ?? '')}`],
    cmsOrganizations: ['Organization', `/admin/organizations/${encodeURIComponent(id ?? '')}`],
    cmsUpdates: ['Update', `/admin/updates/${encodeURIComponent(id ?? '')}`],
    cmsTimeline: ['Timeline entry', `/admin/timeline/${encodeURIComponent(id ?? '')}`],
    cmsEvents: ['Event', `/admin/events/${encodeURIComponent(id ?? '')}`],
    speakers: ['Speaker', `/admin/speakers/${encodeURIComponent(id ?? '')}`],
  };
  if (collection === 'config') {
    return { theme: ['Branding', '/admin/branding'], organizer: ['Organizer profile', '/admin/events/organizer/profile'] }[id]
      ?? ['Event settings', '/admin/settings'];
  }
  return locations[collection] ?? ['Event content', '/admin/pages'];
}

function UsageList({ references, error, onRetry }) {
  if (error) {
    return (
      <div className="space-y-xs">
        <Notice tone="error" message="Usage could not be checked. Retry before deleting this file." />
        <button type="button" className={secondaryButtonClass} onClick={onRetry}>Retry usage check</button>
      </div>
    );
  }
  if (references === null) {
    return <AdminLoadingState label="Checking usage…" onRetry={onRetry} />;
  }
  if (references.length === 0) {
    return (
      <p className="text-admin-sm text-admin-ink-secondary">
        This file is not used in your event.
      </p>
    );
  }
  return (
    <div className="rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-proof px-md py-sm">
      <p className="text-admin-base font-bold text-admin-state-caution">
        Used in {references.length} {references.length === 1 ? 'place' : 'places'}
      </p>
      <ul className="mt-2xs list-disc ps-5 text-admin-sm text-admin-ink">
        {references.map((reference, index) => {
          const [label, href] = usageLocation(reference);
          return (
            <li key={`${reference.docPath}:${reference.field}`}>
              <a href={href} className="admin-target text-admin-ink-link underline underline-offset-2" aria-label={`Open ${label.toLowerCase()} ${index + 1}`}>{label}</a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default function AssetModal({
  asset,
  latest = asset,
  onClose,
  onChanged,
  scanUsage,
  updateMetadata,
  remove,
  replace,
  renderReplacementPicker,
  operator = false,
  returnFocusRef,
}) {
  const [alt, setAlt] = useState(asset.alt ?? '');
  const [title, setTitle] = useState(asset.title ?? '');
  const [caption, setCaption] = useState(asset.caption ?? '');
  const [credit, setCredit] = useState(asset.credit ?? '');
  const savedText = useRef({ alt, title, caption, credit });
  // The words as this panel opened them; the library row may move on meanwhile.
  const opened = useEditConflict();
  const adoptOpened = opened.adopt;
  useEffect(() => { adoptOpened(asset); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the asset as opened
  const [references, setReferences] = useState(null);
  const [usageError, setUsageError] = useState(false);
  const [scanAttempt, setScanAttempt] = useState(0);
  const [status, setStatus] = useState('');
  const [saveError, setSaveError] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState('');
  const pending = useRef(false);
  const busy = Boolean(action);
  const [confirming, setConfirming] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [replacementDeletionStatus, setReplacementDeletionStatus] = useState(null);
  const replaceTrigger = useRef(null);
  const usageHeading = useRef(null);
  const locked = !operator && (isBrandingAsset(asset) || referencedByBranding(references));
  const originalDeleted = replacementDeletionStatus === 'deleted';
  const formId = useId();
  const [leaving, setLeaving] = useState(false);
  const editable = !locked && !originalDeleted;
  const unsaved = editable && Object.entries({ alt, title, caption, credit })
    .some(([field, value]) => value.trim() !== savedText.current[field].trim());
  const close = () => { if (unsaved) setLeaving(true); else onClose(); };
  const replacementDeleting = replacing && ['waiting-for-site', 'retry'].includes(replacementDeletionStatus);

  useEffect(() => {
    let active = true;
    setReferences(null);
    setUsageError(false);
    scanUsage([asset.path])
      .then((usage) => {
        if (active) setReferences(usage?.[asset.path] ?? []);
      })
      .catch(() => {
        // A scan that cannot run must not read as "unused": the delete
        // button below stays honest by saying the check failed.
        if (active) setUsageError(true);
      });
    return () => {
      active = false;
    };
  }, [asset.path, scanUsage, scanAttempt]);

  function submit(event) {
    event.preventDefault();
    save();
  }

  async function save() {
    if (pending.current || locked) return;
    const text = { alt: alt.trim(), title: title.trim(), caption: caption.trim(), credit: credit.trim() };
    const patch = Object.fromEntries(
      Object.entries(text).filter(([field, value]) => value !== savedText.current[field].trim() || opened.unsure(field)),
    );
    setSaveError(null);
    setDeleteError(null);
    if (Object.keys(patch).length === 0) {
      setStatus('No changes to save.');
      return;
    }
    if (!beginSave('save')) return;
    pending.current = true;
    setStatus('');
    try {
      await updateMetadata({ assetId: asset.id, ...patch, expected: opened.expected(Object.keys(patch), patch, latest) });
      savedText.current = text;
      adoptOpened(text);
      setStatus('Description saved.');
    } catch (err) {
      if (opened.capture(err)) return;
      opened.noteLost(err, patch);
      if (captureUnconfirmed(err)) return;
      setSaveError(mediaErrorMessage(err, 'The description could not be saved. Try again.'));
    } finally {
      pending.current = false;
      setAction('');
    }
  }

  function loadLatest() {
    const words = { alt: latest.alt ?? '', title: latest.title ?? '', caption: latest.caption ?? '', credit: latest.credit ?? '' };
    setAlt(words.alt); setTitle(words.title); setCaption(words.caption); setCredit(words.credit);
    savedText.current = words;
    setStatus('');
    adoptOpened(latest);
  }

  async function destroy(force) {
    if (pending.current || locked || references === null || usageError) return;
    pending.current = true;
    setAction('delete');
    setDeleteError(null);
    setSaveError(null);
    try {
      // A forced delete names the references this modal showed, so the
      // server refuses it if the file gained a use since (#1790).
      const reviewedUsage = force ? references.map(({ docPath, field }) => ({ docPath, field })) : undefined;
      await remove({ assetId: asset.id, force, reviewedUsage });
      onChanged?.({ type: 'deleted', asset });
      onClose();
    } catch (err) {
      if (err.code === 'asset-in-use' || err.code === 'usage-changed') {
        // The server found references this modal's own scan may have missed
        // (a doc edited since it ran). Show them and ask again.
        setReferences(err.usage ?? references ?? []);
        setConfirming(true);
      }
      setDeleteError(mediaErrorMessage(err, 'The file could not be deleted. Try again.'));
    } finally {
      pending.current = false;
      setAction('');
    }
  }

  return (
    <SidePanel
      title={asset.title || asset.filename || 'Asset'}
      holdKey={asset.id ? `media/${asset.id}` : null}
      status={unsaved ? <UnsavedEditBadge /> : null}
      onClose={close}
      busy={busy}
      returnFocusRef={returnFocusRef}
      footer={editable ? (
        <>
          {status ? <SaveStatus message={status} /> : null}
          <button type="submit" form={formId} className={`${primaryButtonClass} ms-auto self-end`} aria-disabled={busy || undefined} aria-busy={action === 'save' || undefined}>
            <BusyLabel busy={action === 'save'} pending="Saving the file details…">Save</BusyLabel>
          </button>
        </>
      ) : null}
    >
      <div className="grid gap-md sm:grid-cols-2">
        {!originalDeleted ? <AssetImage
          path={asset.path}
          alt={asset.alt ?? ''}
          className="max-h-64 w-full rounded-admin border-admin-hairline border-admin-rule-hairline object-contain"
        /> : null}
        <dl className="text-admin-sm text-admin-ink">
          <dt className="font-semibold">File name</dt>
          <dd className={`mb-2xs break-all ${rowMetaClass}`}>{asset.filename || asset.path?.split('/').pop()}</dd>
          <dt className="font-semibold">Type and size</dt>
          <dd className={`mb-2xs ${rowMetaClass}`}>
            {typeLabel(asset.contentType)} · {formatBytes(asset.size)}
          </dd>
        </dl>
      </div>

      {originalDeleted ? null : locked ? <p className="mt-md text-admin-sm text-admin-ink-secondary">{BRANDING_NOTE}</p> : (
        <form id={formId} className="mt-md flex flex-col gap-md" onSubmit={submit}>
          <TextAreaField hint="Describe what the image shows for people who cannot see it." label="Image description"  value={alt} onChange={(value) => { setAlt(value); setStatus(''); }} rows={2} disabled={busy} />
          <TextField hint="Give this file a name staff can recognize in the media library." label="Title" value={title} onChange={(value) => { setTitle(value); setStatus(''); }} disabled={busy} />
          <TextAreaField hint="Write a caption for places on the event site that use this image." label="Caption (optional)" value={caption} onChange={(value) => { setCaption(value); setStatus(''); }} rows={2} maxLength={MAX_CAPTION_LENGTH} disabled={busy} />
          <TextField hint="Name the photographer or source. The event site shows this as a credit under the image." label="Credit (optional)" value={credit} onChange={(value) => { setCredit(value); setStatus(''); }} maxLength={MAX_CREDIT_LENGTH} disabled={busy} />
          <AdminPendingSave busy={action === 'save'} unconfirmed={unconfirmed} to="/admin/media" offline={offline} />
          {saveError ? <Notice tone="error" message={saveError} /> : null}
          <EditConflictNotice
            conflict={opened.conflict}
            latest={latest}
            labels={TEXT_LABELS}
            busy={busy}
            onSaveMine={() => { opened.overrule(latest); save(); }}
            onDiscardMine={loadLatest}
          />
        </form>
      )}

      <section className="mt-md border-admin-rule-hairline border-t-admin-hairline pt-sm">
        <h3 ref={usageHeading} tabIndex={-1} className="text-admin-lg font-bold text-admin-ink">Where this is used</h3>
        {!originalDeleted ? <div className="mt-2xs">
          <UsageList references={references} error={usageError} onRetry={() => setScanAttempt((attempt) => attempt + 1)} />
        </div> : null}
        {replacing ? (
          <AssetReplacement
            asset={asset}
            scanUsage={scanUsage}
            replace={replace}
            renderPicker={renderReplacementPicker}
            onBusy={(value) => { pending.current = value; setAction(value ? 'replace' : ''); }}
            onChanged={(outcome) => {
              setReplacementDeletionStatus(outcome.deletion?.status ?? null);
              if (outcome.deletion?.status !== 'deleted') setScanAttempt((attempt) => attempt + 1);
            }}
            onClose={() => {
              if (originalDeleted) return onClose();
              setReplacing(false);
              requestAnimationFrame(() => (replaceTrigger.current ?? usageHeading.current)?.focus());
            }}
            usageLocation={usageLocation}
          />
        ) : !locked && replace && renderReplacementPicker && (references?.length ?? 0) > 0 ? (
          <button type="button" ref={replaceTrigger} className={`${secondaryButtonClass} mt-sm`} disabled={busy} onClick={() => setReplacing(true)}>
            Replace this image
          </button>
        ) : null}
        {/* Moment 3: the delete states what it costs before it runs, and
            the in-use case says how many live documents lose their file.
            A locked asset offers no delete at all: the note above says whose
            it is. */}
        <div className="mt-sm flex flex-wrap gap-xs">
          {deleteError ? <Notice tone="error" message={deleteError} /> : null}
          {locked || originalDeleted || replacementDeleting ? null : confirming || (references?.length ?? 0) > 0 ? (
            <DestructiveConfirm
              trigger="Delete this file anyway"
              triggerIcon="delete"
              title="Delete a file that is in use"
              confirmLabel="Delete this file anyway"
              busyLabel="Deleting the file…"
              busy={busy}
              disabled={busy || references === null || usageError}
              consequence={`This file is deleted, and the ${
                references?.length ?? 0
              } place${
                (references?.length ?? 0) === 1 ? '' : 's'
              } listed above will show a missing image until you choose a replacement.`}
              permanence="This cannot be undone."
              onConfirm={() => destroy(true)}
            />
          ) : (
            <DestructiveConfirm
              trigger="Delete this file"
              triggerIcon="delete"
              title="Delete this file"
              confirmLabel="Delete this file"
              busyLabel="Deleting the file…"
              busy={busy}
              disabled={busy || references === null || usageError}
              consequence="This file is deleted from your event and the media library."
              permanence="This cannot be undone."
              onConfirm={() => destroy(false)}
            />
          )}
        </div>
      </section>
      {leaving ? createPortal(
        <UnsavedChangesDialog onStay={() => setLeaving(false)} onDiscard={onClose} />,
        document.body,
      ) : null}
    </SidePanel>
  );
}
