// The browsable library: every indexed asset as a grid, with upload, search,
// per-asset details, and delete-with-usage-warning. Admin-only (design brief
// §5.2, admin story part 2 "the cut file") — a print shop's cabinet of
// engravings, not a photo gallery. Tiles show file names, sizes, and image
// descriptions beside each thumbnail.
//
// One component serves both jobs the issue names. On the Media tab it is a
// browser: clicking a tile opens its detail modal. Inside ImagePicker it is
// a chooser: `onSelect` is supplied, tiles become picker buttons, and the
// "details" affordance moves to a secondary control so a pick is never one
// mis-click from a delete dialog.
//
// The Branding drawer is the operator's (issue 186): for staff it lists and
// shows, but offers no upload, and its asset modal offers no save or
// delete. The server refuses those writes anyway; the drawer says so in one
// line rather than with buttons that fail.
import { useId, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext.jsx';
import { formatBytes } from '../../../lib/mediaUpload.js';
import { AdminEmptyState, AdminLoadingState, StatusBadge } from '../adminChrome.jsx';
import {
  Notice,
  fieldLabelClass,
  inputClass,
  primaryButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from '../formControls.jsx';
import AssetImage from '../../../components/media/AssetImage.jsx';
import { useMediaLibrary } from '../../../components/media/useMediaLibrary.js';
import AssetModal from './AssetModal.jsx';
import { BRANDING_NOTE } from './mediaErrors.js';
import UploadModal from './UploadModal.jsx';
import AdminIconControl from '../AdminIconControl.jsx';
import ModalShell from './ModalShell.jsx';

/** Case-insensitive match across the fields a person would search by. */
function matches(asset, term) {
  if (!term) return true;
  const haystack = [asset.filename, asset.title, asset.alt, asset.path]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return haystack.includes(term.toLowerCase());
}

/** A tile's frame. Selection is never colour alone: the action rule pairs
 * with the "Selected" badge rendered beside the title below. */
function tileClass(isSelected) {
  return [
    'flex flex-col overflow-hidden rounded-admin bg-admin-ground-raised',
    isSelected ? 'border-admin-strong border-admin-action' : 'border-admin-hairline border-admin-rule-hairline',
  ].join(' ');
}

export default function MediaLibrary({
  folder = 'cms-images',
  onSelect = null,
  selectedPath = null,
  selectedPaths = null,
  emptyHint = null,
  excludedAssetId = null,
}) {
  const library = useMediaLibrary({ folder });
  const { assets, loading, error, scanUsage, upload, updateMetadata, remove, replace } = library;
  const { adminTier } = useAuth();
  const operator = adminTier === 'operator';
  const brandingLocked = folder === 'branding' && !operator;
  const [term, setTerm] = useState('');
  const [uploading, setUploading] = useState(false);
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState(null);
  const searchRef = useRef(null);
  const searchId = useId();

  const visible = useMemo(() => assets.filter((asset) => asset.id !== excludedAssetId && matches(asset, term)), [assets, excludedAssetId, term]);
  const choosing = typeof onSelect === 'function';

  return (
    <div className="flex flex-col gap-sm">
      <div className="flex flex-wrap items-end justify-between gap-sm">
        <div className="flex flex-1 flex-col gap-3xs">
          {/* The label and the field read from formControls, so the search
              box is the same control as every other field in the room —
              a second copy of those class strings is a second answer to
              "what does a field look like here". */}
          <label htmlFor={searchId} className={fieldLabelClass}>
            Search the library
          </label>
          <input data-help-skip="Search field; its label identifies searching the media library."
            ref={searchRef}
            id={searchId}
            type="search"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="File name, title, or description"
            className={inputClass}
          />
        </div>
        {brandingLocked ? (
          <p className="text-admin-sm text-admin-ink-secondary">{BRANDING_NOTE}</p>
        ) : (
          <button type="button" aria-label="Upload a file" className={primaryButtonClass} onClick={() => setUploading(true)}>
            Upload
          </button>
        )}
      </div>

      {error ? (
        <Notice
          tone="caution"
          message="The library could not load. Check your connection and try again."
        />
      ) : null}
      {notice ? <Notice tone="ok" message={notice} /> : null}

      {loading ? <AdminLoadingState recover label="Loading the media library…" /> : null}

      {!loading && !error && visible.length === 0 ? (
        <AdminEmptyState
          title={term ? 'Nothing matches that search' : 'No files yet'}
          description={
            term
              ? 'Try a different word, or clear the search to see everything.'
              : brandingLocked
                ? BRANDING_NOTE
                : emptyHint ||
                'Upload an image to add it to your event.'
          }
          action={term ? (
            <AdminIconControl label="Clear search" icon="remove" onClick={() => { setTerm(''); searchRef.current?.focus(); }} />
          ) : brandingLocked ? null : (
            <button type="button" aria-label="Upload a file" className={primaryButtonClass} onClick={() => setUploading(true)}>Upload</button>
          )}
        />
      ) : null}

      {!choosing && visible.length > 0 ? (
        <p role="status" className="text-admin-sm text-admin-ink-secondary">
          {visible.length === assets.length ? assets.length : `${visible.length} of ${assets.length}`} {assets.length === 1 ? 'file' : 'files'}
        </p>
      ) : null}

      <ul className="grid grid-cols-2 gap-sm sm:grid-cols-3 lg:grid-cols-4">
        {visible.map((asset) => {
          // selectedPaths: a chooser that keeps several pictures (a gallery).
          const isSelected = selectedPaths
            ? selectedPaths.includes(asset.path)
            : selectedPath && asset.path === selectedPath;
          // The card is named by its label, then its filename when that says
          // something more, so two exports of one picture differ from the
          // first word (#2011). The image description, size and a missing
          // description are the card's description, after the name.
          const fileName = asset.filename || asset.path?.split('/').pop() || '';
          const name = asset.title?.trim() || fileName || 'Untitled file';
          const showFile = Boolean(fileName) && fileName !== name;
          const cardId = `${searchId}-asset-${asset.id}`;
          return (
            <li key={asset.id} className={tileClass(isSelected)}>
              <button
                type="button"
                className="admin-target block w-full text-left"
                aria-pressed={choosing ? Boolean(isSelected) : undefined}
                aria-haspopup={choosing ? undefined : 'dialog'}
                aria-labelledby={[`${cardId}-name`, showFile ? `${cardId}-file` : null].filter(Boolean).join(' ')}
                aria-describedby={[asset.alt ? `${cardId}-alt` : null, `${cardId}-size`, asset.alt ? null : `${cardId}-noalt`].filter(Boolean).join(' ')}
                onClick={() => (choosing ? onSelect(asset) : setDetail(asset))}
              >
                <AssetImage
                  path={asset.path}
                  alt={asset.alt ?? ''}
                  className="h-32 w-full bg-admin-ground-soft object-contain"
                />
                <span className="block px-sm py-xs">
                  <span className="flex flex-wrap items-baseline gap-x-2xs">
                    <span id={`${cardId}-name`} className="block min-w-0 wrap-anywhere text-admin-base font-semibold text-admin-ink">
                      {name}
                    </span>
                    {isSelected ? <StatusBadge tone="info">Selected</StatusBadge> : null}
                  </span>
                  {showFile ? <span id={`${cardId}-file`} className={`block wrap-anywhere ${rowMetaClass}`}>{fileName}</span> : null}
                  <span id={`${cardId}-size`} className="block font-admin-data text-admin-xs text-admin-ink-secondary">
                    {formatBytes(asset.size)}
                  </span>
                  {asset.alt ? <span id={`${cardId}-alt`} hidden>{asset.alt}</span> : (
                    <span id={`${cardId}-noalt`} className="block text-admin-xs text-admin-ink-secondary">No image description</span>
                  )}
                </span>
              </button>
              {choosing && !excludedAssetId ? (
                <AdminIconControl
                  label={`File details for ${asset.title || asset.filename || 'image'}`}
                  icon="more"
                  aria-haspopup="dialog"
                  className="self-end m-2xs"
                  onClick={() => setDetail(asset)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>

      {uploading ? (
        <UploadModal
          folder={folder}
          upload={upload}
          returnFocusRef={searchRef}
          onClose={() => setUploading(false)}
          onUploaded={(asset) => {
            setUploading(false);
            setNotice(`Uploaded ${asset?.filename ?? 'the file'}.`);
            // Picking straight after uploading is the common path: the
            // person came here to put THIS image somewhere.
            if (choosing && asset) onSelect(asset);
          }}
        />
      ) : null}

      {detail ? (
        <AssetModal
          asset={detail}
          latest={assets.find((asset) => asset.id === detail.id) ?? detail}
          scanUsage={scanUsage}
          updateMetadata={updateMetadata}
          remove={remove}
          replace={replace}
          renderReplacementPicker={({ onSelect, onClose, returnFocusRef }) => (
            <ModalShell title="Choose the replacement image" onClose={onClose} returnFocusRef={returnFocusRef}>
              <MediaLibrary folder={folder} excludedAssetId={detail.id} onSelect={onSelect} />
            </ModalShell>
          )}
          operator={operator}
          returnFocusRef={searchRef}
          onChanged={({ type, asset: changed }) => {
            if (type === 'deleted') setNotice(`Deleted ${changed.filename || changed.title || 'the file'}.`);
          }}
          onClose={() => setDetail(null)}
        />
      ) : null}

      {choosing && selectedPath ? (
        <AdminIconControl label="Clear selection" icon="remove" className={`${secondaryButtonClass} self-start`} onClick={() => onSelect(null)} />
      ) : null}
    </div>
  );
}
