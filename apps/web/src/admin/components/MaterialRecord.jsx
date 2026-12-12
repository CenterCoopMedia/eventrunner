// One session material in the shared list: its cells, its row actions, its
// side panel, and the archive action of the rows that are ticked. Reads and
// writes stay with the page.
import { useEffect, useRef, useState } from 'react';
import { isSafeUrl } from 'shared/urlSafety';
import ExternalLink from '../../components/ExternalLink.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import SidePanel from './SidePanel.jsx';
import { REVIEW_LABEL, fileCount } from './MaterialsTable.jsx';
import { StatusBadge } from './adminChrome.jsx';
import { DestructiveConfirm, FieldError, Notice, SaveStatus, linkButtonClass, secondaryButtonClass } from './formControls.jsx';

// The word is always there and is the first signal; the tint is the second.
const REVIEW_TONE = { pending: 'caution', approved: 'ok', rejected: 'error' };

export const materialName = (material) => material.filename || 'Untitled';
export const materialKind = (material) => (material.type === 'file' ? 'File' : 'Link');
export const materialChanged = (material) => (
  Number.isFinite(material.updatedAt) ? new Date(material.updatedAt).toLocaleString() : 'Unknown'
);

export function ReviewBadge({ material }) {
  return (
    <StatusBadge tone={REVIEW_TONE[material.reviewStatus] ?? 'neutral'}>
      {REVIEW_LABEL[material.reviewStatus] ?? 'Unknown'}
    </StatusBadge>
  );
}

/**
 * What delete does. A link stays on the web. The projection trigger deletes
 * a browser upload. A legacy file can share an operator-managed object, so
 * that object stays.
 */
function deleteConsequence(material) {
  if (material.type === 'link') return 'This material leaves the session list, and the page at that address stays.';
  if (material.managedStorageObject === true) return 'This material leaves the session list, and its stored file is deleted.';
  return 'This material leaves the session list, and the stored file stays.';
}

/** Download or open, then the verdict: the same controls on the row and in the panel. */
export function MaterialActions({ material, work = {}, onDownload, onReview }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-xs">
      {material.type === 'file' ? (
        <AdminIconControl
          className={secondaryButtonClass}
          onClick={() => onDownload(material)}
          aria-busy={work.downloading ? 'true' : undefined}
          aria-disabled={work.downloading ? 'true' : undefined}
          busy={work.downloading === true}
          label={work.downloading ? 'Downloading the file…' : 'Download'}
          icon="download"
        />
      ) : isSafeUrl(material.url) ? (
        <ExternalLink href={material.url} className={linkButtonClass}>Open link</ExternalLink>
      ) : (
        <span className="text-admin-sm text-admin-ink-secondary">This address is not a web link.</span>
      )}
      {[['approved', 'Approve'], ['rejected', 'Reject']].map(([verdict, label]) => (material.reviewStatus === verdict ? null : (
        <button key={verdict} type="button" className={linkButtonClass} disabled={work.busy} onClick={() => onReview(material, verdict)}>
          {label}
        </button>
      )))}
    </span>
  );
}

export function MaterialPanel({ material, sessionTitle, work = {}, onDownload, onReview, onRemove, onClose, returnFocusRef }) {
  const name = materialName(material);
  return (
    <SidePanel title={name} status={<ReviewBadge material={material} />} busy={work.busy === true} onClose={onClose} returnFocusRef={returnFocusRef}>
      <div className="flex flex-col gap-md">
        <dl className="text-admin-base text-admin-ink">
          <dt className="text-admin-sm font-semibold">Session</dt>
          <dd className="mb-xs wrap-anywhere">{sessionTitle ?? 'Session unavailable'}</dd>
          <dt className="text-admin-sm font-semibold">Type</dt>
          <dd className="mb-xs">{materialKind(material)}</dd>
          <dt className="text-admin-sm font-semibold">Changed</dt>
          <dd className="tabular-nums">{materialChanged(material)}</dd>
        </dl>
        <MaterialActions material={material} work={work} onDownload={onDownload} onReview={onReview} />
        <FieldError role="alert" message={work.error} />
        <section aria-labelledby="material-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
          <h3 id="material-remove" className="font-admin-ui text-admin-lg font-bold text-admin-ink">Delete</h3>
          <DestructiveConfirm
            trigger="Delete"
            triggerIcon="delete"
            title={`Delete ${name}`}
            confirmLabel="Delete this material"
            busy={work.busy === true}
            disabled={work.busy === true}
            consequence={deleteConsequence(material)}
            permanence="This cannot be undone."
            onConfirm={() => onRemove(material)}
          />
        </section>
      </div>
    </SidePanel>
  );
}

/**
 * The archive download and its result. The page holds it, because the list
 * takes its actions off the screen when no row matches, and a download that
 * fails then still has to say so when the list comes back.
 */
export function useMaterialsArchive({ maxFiles, download }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const busyRef = useRef(false);

  async function run(ids) {
    if (busyRef.current) return;
    if (ids.length === 0) return setResult({ tone: 'caution', message: 'Select at least one file.' });
    if (ids.length > maxFiles) {
      return setResult({ tone: 'caution', message: `An archive holds at most ${maxFiles} files. ${ids.length} are selected.` });
    }
    busyRef.current = true;
    setBusy(true);
    setResult(null);
    const failure = await download(ids);
    setResult(failure ? { tone: 'error', message: failure } : { tone: 'ok', message: `Downloaded an archive of ${fileCount(ids.length)}.` });
    busyRef.current = false;
    setBusy(false);
    return undefined;
  }

  return { busy, result, run, forget: () => setResult(null) };
}

/**
 * "Download as archive" on the ticked files. It stays enabled with nothing
 * or too much ticked and says why. `scope` is the session filter: a change
 * clears the ticks, so an archive never holds a file from another view.
 */
export function ArchiveAction({ files, clear, scope, archive }) {
  const { busy, result, run } = archive;
  const latest = useRef(null);
  latest.current = { clear, forget: archive.forget };
  const ids = files.map((file) => file.id);
  const key = ids.join('\n');
  const keyRef = useRef(key);
  useEffect(() => { latest.current.clear(); }, [scope]);
  // A changed selection ends the last result. A return to the screen does not.
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    latest.current.forget();
  }, [key]);

  return (
    <>
      <AdminIconControl label={busy ? 'Preparing archive…' : 'Download as archive'} icon="download" className={secondaryButtonClass}
        onClick={() => run(ids)} busy={busy} aria-busy={busy ? 'true' : undefined} aria-disabled={busy ? 'true' : undefined} />
      {result?.tone === 'ok' ? <SaveStatus message={result.message} /> : null}
      {result && result.tone !== 'ok' ? <Notice tone={result.tone} message={result.message} /> : null}
    </>
  );
}
