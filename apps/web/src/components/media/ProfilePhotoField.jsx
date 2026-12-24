// Profile photos use a bounded server upload endpoint. The browser keeps
// the cropped file local until Save; the saved photo is never overwritten.
//
// The cropped file stays in the browser until the profile save succeeds.
// `profile-photos` allows a public read, so an upload before save would
// publish a photo the attendee has not kept (issues 363 and 372). The save
// uploads first and then writes the path. The local file stays until that
// write succeeds, so a failed save can delete the new object and try the
// same file again. If that delete fails, the next save retries the same
// object. A neutral avatar or Remove drops the local file first. This
// field never deletes a path the saved profile still names.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_TYPES,
  checkFile,
  formatBytes,
  typeLabel,
} from '../../lib/mediaUpload.js';
import { defaultAvatarUrl } from '../../lib/mediaSource.js';
import { deleteOwnPhoto, uploadProfilePhoto } from '../../lib/photoUpload.js';
import AssetImage from './AssetImage.jsx';
import PhotoCrop from './PhotoCrop.jsx';
import DefaultAvatarPicker from './DefaultAvatarPicker.jsx';
import BusyLabel from '../BusyLabel.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

const ProfilePhotoField = forwardRef(function ProfilePhotoField({ uid, value, onChange, onPendingChange }, ref) {
  const { text } = usePublicLanguage();
  const inputRef = useRef(null);
  const [error, setError] = useState(null); // [English, Spanish]
  const [busy, setBusy] = useState(false);
  // The chosen-but-not-yet-cropped picture (issue #175): the crop step sits
  // between the file picker and the local preview.
  const [cropFile, setCropFile] = useState(null);
  const [pendingFile, setPendingFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  // Refs, not state: commit() stores the uploaded path and the parent
  // discards it in the same turn, before a re-render can publish state.
  const pendingFileRef = useRef(null);
  const stagedPathRef = useRef(null);
  const stagedExpiryRef = useRef(null);
  // A profile write may name the staged path (#1525):
  //   inWriteRef  from commit() until the parent settles the write with
  //               release() (stored) or discard() (refused);
  //   keptRef     after protect(): a write whose answer was lost may have
  //               stored it, so nothing here deletes it again.
  // A later save that stores another path leaves a kept object orphaned,
  // which is safer than a broken profile image.
  const inWriteRef = useRef(false);
  const keptRef = useRef(false);
  // A staged path the attendee replaced while a write might store it. The
  // parent's settlement decides: discard() deletes it, release() and
  // protect() leave it, because a stored profile may name it.
  const droppedRef = useRef(null);
  // Dropped paths whose delete failed after a refused write. No profile
  // names them, so each later settlement tries every delete again.
  const orphansRef = useRef(new Set());

  function retryOrphans() {
    for (const orphan of orphansRef.current) {
      deleteOwnPhoto(orphan).then(() => orphansRef.current.delete(orphan), () => {});
    }
  }

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  function reportPending(pending) {
    onPendingChange?.(pending);
  }

  function replacePreview(file) {
    const next = URL.createObjectURL(file);
    setPreviewUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return next;
    });
  }

  function rememberFile(file) {
    pendingFileRef.current = file;
    setPendingFile(file);
  }

  function rememberStaged(path, expiresAtMs = null) {
    stagedPathRef.current = path;
    stagedExpiryRef.current = Number.isFinite(expiresAtMs) ? expiresAtMs : null;
    inWriteRef.current = false;
    keptRef.current = false;
  }

  /** Delete the staged object, unless a profile write may name it. */
  async function deleteStaged(staged) {
    if (inWriteRef.current && !keptRef.current) droppedRef.current = staged;
    else if (!keptRef.current) await deleteOwnPhoto(staged);
    rememberStaged(null);
  }

  const dropLocal = useCallback(() => {
    setPreviewUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return null;
    });
    rememberFile(null);
    setCropFile(null);
    onPendingChange?.(false);
  }, [onPendingChange]);

  async function hold(file) {
    if (busy) return;
    const staged = stagedPathRef.current;
    if (staged) {
      try {
        await deleteStaged(staged);
      } catch {
        setError(['Your new photo is still public. Try again.', 'Tu foto nueva sigue siendo pública. Inténtalo de nuevo.']);
        return;
      }
    }
    setError(null);
    setCropFile(null);
    rememberFile(file);
    replacePreview(file);
    reportPending(false);
    if (inputRef.current) inputRef.current.value = '';
  }

  async function clearLocal(nextPath) {
    if (busy) return;
    const staged = stagedPathRef.current;
    if (staged) {
      try {
        await deleteStaged(staged);
      } catch {
        setError(['Your new photo is still public. Try again.', 'Tu foto nueva sigue siendo pública. Inténtalo de nuevo.']);
        return;
      }
    }
    dropLocal();
    onChange(nextPath);
  }

  useImperativeHandle(ref, () => ({
    hasPending() {
      return pendingFileRef.current !== null;
    },
    async commit() {
      const file = pendingFileRef.current;
      if (!file) return null;
      const staged = stagedPathRef.current;
      if (staged && (stagedExpiryRef.current === null || stagedExpiryRef.current > Date.now())) {
        inWriteRef.current = true;
        onChange(staged);
        return staged;
      }
      setBusy(true);
      onPendingChange?.(true);
      setError(null);
      try {
        if (staged) await deleteStaged(staged);
        const { path, expiresAtMs } = await uploadProfilePhoto({ uid, file });
        rememberStaged(path, expiresAtMs);
        inWriteRef.current = true;
        onChange(path);
        return path;
      } catch (error) {
        setError(['Your photo could not be uploaded. Try again.', 'No se pudo subir tu foto. Inténtalo de nuevo.']);
        throw error;
      } finally {
        setBusy(false);
        onPendingChange?.(false);
      }
    },
    release() {
      dropLocal();
      rememberStaged(null);
      droppedRef.current = null;
      retryOrphans();
    },
    async discard() {
      // The parent settles its write as refused: only a kept object stays.
      retryOrphans();
      const dropped = droppedRef.current;
      if (dropped) {
        droppedRef.current = null;
        try {
          await deleteOwnPhoto(dropped);
        } catch (error) {
          orphansRef.current.add(dropped);
          throw error;
        }
      }
      const staged = stagedPathRef.current;
      if (!staged) return;
      inWriteRef.current = false;
      await deleteStaged(staged);
    },
    protect() {
      droppedRef.current = null;
      if (stagedPathRef.current) keptRef.current = true;
    },
  }), [dropLocal, onChange, onPendingChange, uid]);

  async function choose(event) {
    const file = event.target.files?.[0] ?? null;
    if (!file) return;
    const limits = {
      types: PROFILE_PHOTO_TYPES,
      maxBytes: PROFILE_PHOTO_MAX_BYTES,
      // The upload endpoint refuses a file of exactly 2 MiB.
      exclusive: true,
    };
    const problem = checkFile(file, limits);
    if (problem) {
      setError([problem, checkFile(file, { ...limits, text: (_english, spanish) => spanish })]);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    // The upload starts only once the picture has been squared (issue
    // #175); the picker's input is cleared now, so choosing again after a
    // cancel re-fires the change event.
    if (inputRef.current) inputRef.current.value = '';
    setCropFile(file);
    reportPending(true);
  }

  function remove() {
    // Drop the unsaved file and clear the form path. The saved object stays
    // until the profile save lands and syncUserPublic deletes it.
    clearLocal('');
  }

  const defaultUrl = defaultAvatarUrl(value);

  return (
    <div className="flex flex-col gap-2">
      <span className="block font-semibold text-text-primary">{text('Photo', 'Foto')}</span>
      {/* Square portrait, brand radius (design brief §2.4) — not a circle. */}
      <div className="flex flex-wrap items-center gap-4">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={text('Your new profile photo', 'Tu nueva foto de perfil')}
            className="h-20 w-20 rounded-brand bg-surface-alt object-cover"
          />
        ) : value && !defaultUrl ? (
          <AssetImage
            path={value}
            alt={text('Your current profile photo', 'Tu foto de perfil actual')}
            className="h-20 w-20 rounded-brand bg-surface-alt object-cover"
          />
        ) : defaultUrl ? (
          <img
            src={defaultUrl}
            alt={text('Your chosen default avatar', 'El avatar predeterminado que elegiste')}
            className="h-20 w-20 rounded-brand bg-surface-alt object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-20 w-20 items-center justify-center rounded-brand border border-dashed border-text-primary/20 text-xs text-text-secondary"
          >
            {text('None', 'Ninguna')}
          </span>
        )}
        <div className="flex flex-col gap-2">
          <label
            htmlFor="profile-photo"
            className="file-input-label touch-target inline-flex w-fit cursor-pointer items-center justify-center rounded-brand border border-text-primary/20 bg-surface px-4 py-2 font-semibold text-text-primary hover:bg-surface-alt"
          >
            <BusyLabel busy={busy} pending={text('Uploading your photo…', 'Subiendo tu foto…')}>{(value || pendingFile) ? text('Replace photo', 'Cambiar la foto') : text('Upload a photo', 'Subir una foto')}</BusyLabel>
          </label>
          <input
            id="profile-photo"
            ref={inputRef}
            type="file"
            accept={PROFILE_PHOTO_TYPES.join(',')}
            className="sr-only"
            disabled={busy}
            onChange={choose}
            aria-describedby="profile-photo-hint"
          />
          {(value || pendingFile) ? (
            <button
              type="button"
              className="touch-target inline-flex w-fit items-center rounded-brand px-3 py-2 text-text-secondary underline hover:bg-surface-alt"
              onClick={remove}
              disabled={busy}
            >
              {text('Remove photo', 'Quitar la foto')}
            </button>
          ) : null}
        </div>
      </div>
      {cropFile ? (
        <PhotoCrop
          file={cropFile}
          label={text('your profile photo', 'tu foto de perfil')}
          onApply={(file) => hold(file)}
          onCancel={() => {
            setCropFile(null);
            reportPending(false);
          }}
        />
      ) : null}
      <DefaultAvatarPicker value={value} onChange={clearLocal} namePrefix="profile" text={text} />
      <p id="profile-photo-hint" className="text-sm text-text-secondary">
        {PROFILE_PHOTO_TYPES.map(typeLabel).join(', ')} · {text('up to', 'hasta')}{' '}
        {formatBytes(PROFILE_PHOTO_MAX_BYTES)}. {text('Save your profile to publish the change.', 'Guarda tu perfil para publicar el cambio.')}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {text(...error)}
        </p>
      ) : null}
    </div>
  );
});

export default ProfilePhotoField;
