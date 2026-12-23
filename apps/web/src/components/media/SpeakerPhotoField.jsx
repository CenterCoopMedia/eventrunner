// A speaker's own headshot — the wizard's counterpart to ProfilePhotoField
// (issue #22).
//
// Unlike an attendee photo, `speaker-photos/{speakerId}/**` is
// server-authorized (storage.rules `write: if false`), so the file cannot go
// straight to the bucket — it travels through speakerPhotoUpload
// (functions/src/media/upload.cjs), which checks the caller is either an
// admin or the speaker who owns the record before it writes anything. See
// ProfilePhotoField's header for why the upload lands BEFORE the profile is
// saved, and why this field never deletes the old object itself: the same
// ordering applies here, and SpeakerProfile.jsx is what removes the
// replaced object after a save commits.
import { useEffect, useId, useRef, useState } from 'react';
import { defaultAvatarUrl } from '../../lib/mediaSource.js';
import { checkFile } from '../../lib/mediaUpload.js';
import {
  SPEAKER_PHOTO_MAX_BYTES,
  SPEAKER_PHOTO_TYPES,
  formatBytes,
  typeLabel,
  uploadSpeakerPhoto,
} from '../../lib/speakerProfileApi.js';
import { speakerRefusalWords } from '../../lib/speakerSpanish.js';
import AssetImage from './AssetImage.jsx';
import PhotoCrop from './PhotoCrop.jsx';
import DefaultAvatarPicker from './DefaultAvatarPicker.jsx';
import BusyLabel from '../BusyLabel.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

export default function SpeakerPhotoField({
  user,
  speakerId,
  value,
  onChange,
  label,
  saveNote,
  appearance = 'public',
  onBusyChange = null,
}) {
  const { text } = usePublicLanguage();
  const labelId = useId();
  const inputRef = useRef(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // The chosen-but-not-yet-cropped picture (issue #175).
  const [cropFile, setCropFile] = useState(null);
  const admin = appearance === 'admin';
  const pending = busy || cropFile != null;

  useEffect(() => {
    onBusyChange?.(pending);
  }, [onBusyChange, pending]);

  async function upload(file) {
    setBusy(true);
    setError(null);
    try {
      const { path } = await uploadSpeakerPhoto({ user, speakerId, file });
      onChange(path);
    } catch (err) {
      setError(speakerRefusalWords(err, 'Your photo could not be uploaded. Try again.', 'No se pudo subir tu foto. Inténtalo de nuevo.'));
    } finally {
      setBusy(false);
      setCropFile(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function choose(event) {
    const file = event.target.files?.[0] ?? null;
    if (!file) return;
    // Same pre-check ProfilePhotoField runs: a courtesy that turns a server
    // rejection into a sentence before a slow upload even starts, not the
    // boundary — speakerPhotoUpload enforces the same limits server-side.
    const limits = { types: SPEAKER_PHOTO_TYPES, maxBytes: SPEAKER_PHOTO_MAX_BYTES, exclusive: true };
    const problem = checkFile(file, limits);
    if (problem) {
      setError([problem, checkFile(file, { ...limits, text: (_english, spanish) => spanish })]);
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    if (inputRef.current) inputRef.current.value = '';
    setCropFile(file);
  }

  function remove() {
    onChange('');
  }

  const defaultUrl = defaultAvatarUrl(value);

  const frameClass = admin
    ? 'h-20 w-20 rounded-admin bg-admin-ground-input object-cover'
    : 'h-20 w-20 rounded-brand bg-surface-alt object-cover';
  const uploadClass = admin
    ? 'file-input-label inline-flex min-h-admin-control w-fit cursor-pointer items-center justify-center rounded-admin border-admin-hairline border-admin-rule-strong bg-admin-ground-raised px-md py-xs font-admin-ui text-admin-base font-medium text-admin-ink'
    : 'file-input-label touch-target inline-flex w-fit cursor-pointer items-center justify-center rounded-brand border border-text-primary/20 bg-surface px-4 py-2 font-semibold text-text-primary hover:bg-surface-alt';

  return (
    <div
      className={`speaker-photo-field flex flex-col gap-2${admin ? ' speaker-photo-field--admin' : ''}`}
      role="group"
      aria-labelledby={labelId}
    >
      <span id={labelId} className={admin ? 'block text-admin-base font-semibold text-admin-ink' : 'block font-semibold text-text-primary'}>{label ?? text('Photo', 'Foto')}</span>
      {/* Square portrait, brand radius (design brief §2.4) — not a circle. */}
      <div className="flex items-center gap-4">
        {value && !defaultUrl ? (
          <AssetImage
            path={value}
            alt={text('Your current speaker photo', 'Tu foto de ponente actual')}
            className={frameClass}
          />
        ) : defaultUrl ? (
          <img
            src={defaultUrl}
            alt={text('Your chosen default avatar', 'El avatar predeterminado que elegiste')}
            className={frameClass}
          />
        ) : (
          <span
            aria-hidden="true"
            className={admin
              ? 'flex h-20 w-20 items-center justify-center rounded-admin border border-dashed border-admin-rule-strong text-admin-sm text-admin-ink-secondary'
              : 'flex h-20 w-20 items-center justify-center rounded-brand border border-dashed border-text-primary/20 text-xs text-text-secondary'}
          >
            {text('None', 'Ninguna')}
          </span>
        )}
        <div className="flex flex-col gap-2">
          <label
            htmlFor="speaker-photo"
            className={uploadClass}
          >
            <BusyLabel busy={busy} pending={text('Uploading the photo…', 'Subiendo la foto…')}>{value ? text('Replace photo', 'Cambiar la foto') : text('Upload a photo', 'Subir una foto')}</BusyLabel>
          </label>
          <input
            id="speaker-photo"
            ref={inputRef}
            type="file"
            accept={SPEAKER_PHOTO_TYPES.join(',')}
            className="sr-only"
            disabled={busy}
            onChange={choose}
            aria-describedby="speaker-photo-hint"
          />
          {value ? (
            <button
              type="button"
              className={admin
                ? 'inline-flex min-h-admin-control w-fit items-center rounded-admin px-sm py-xs font-admin-ui text-admin-sm text-admin-ink-secondary underline'
                : 'touch-target inline-flex w-fit items-center rounded-brand px-3 py-2 text-text-secondary underline hover:bg-surface-alt'}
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
          label={text('your speaker photo', 'tu foto de ponente')}
          onApply={(file) => upload(file)}
          onCancel={() => setCropFile(null)}
        />
      ) : null}
      <DefaultAvatarPicker value={value} onChange={onChange} namePrefix="speaker" tone={admin ? 'admin' : 'public'} text={text} />
      <p id="speaker-photo-hint" className={admin ? 'text-admin-sm text-admin-ink-secondary' : 'text-sm text-text-secondary'}>
        {SPEAKER_PHOTO_TYPES.map(typeLabel).join(', ')} · {text('up to', 'hasta')}{' '}
        {formatBytes(SPEAKER_PHOTO_MAX_BYTES)}. {saveNote ?? text('Save to publish the change; an organizer reviews it before it appears on the public programme.', 'Guarda para publicar el cambio. El equipo del evento lo revisa antes de que aparezca en el programa público.')}
      </p>
      {error ? (
        <p role="alert" className={admin ? 'text-admin-sm text-admin-state-error' : 'text-sm text-danger'}>
          {text(...error)}
        </p>
      ) : null}
    </div>
  );
}
