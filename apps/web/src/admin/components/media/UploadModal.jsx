// Upload modal: pick a file, describe it, send it to `mediaUpload`.
// Admin-only (design brief §5.2, admin story part 2 "the cut file").
//
// Alt text is asked for HERE, at the only moment the uploader is actually
// looking at the image. It is not required — an asset with no description is
// better than an upload someone abandons — but it is the first field, and
// the library marks what is missing so it can be filled in later.
//
// The file limits shown are the same constants storage.rules and
// functions/src/media/upload.cjs enforce; this form checks them before
// spending a slow upload on a file the server will refuse.
import AdminPendingSave, { useAdminSaveState } from '../AdminPendingSave.jsx';
import { MAX_CAPTION_LENGTH, MAX_CREDIT_LENGTH } from 'shared/imageCaption';
import { useState } from 'react';
import {
  MEDIA_FOLDERS,
  MEDIA_MAX_BYTES,
  checkFile,
  formatBytes,
  typeLabel,
} from '../../../lib/mediaSource.js';
import {
  FieldError,
  TextAreaField,
  TextField,
  fieldLabelClass,
  inputClass,
  primaryButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from '../formControls.jsx';
import { mediaErrorMessage } from './mediaErrors.js';
import ModalShell from './ModalShell.jsx';
import BusyLabel from '../../../components/BusyLabel.jsx';

export default function UploadModal({ folder, onClose, onUploaded, upload, returnFocusRef }) {
  const accepted = MEDIA_FOLDERS[folder] ?? MEDIA_FOLDERS['cms-images'];
  // Logos and icons never show a caption or credit, so branding uploads do not ask.
  const showsCaption = folder !== 'branding';
  const [file, setFile] = useState(null);
  const [alt, setAlt] = useState('');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [credit, setCredit] = useState('');
  const [error, setError] = useState(null);
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState(false);

  function fileProblem(chosen) {
    if (chosen && !accepted.includes(chosen.type)) return `This file type is not supported. Choose ${accepted.map(typeLabel).join(', ')}.`;
    const problem = checkFile(chosen, { types: accepted, maxBytes: MEDIA_MAX_BYTES });
    return problem && chosen ? `${problem} Choose a smaller file.` : problem;
  }

  function chooseFile(event) {
    const chosen = event.target.files?.[0] ?? null;
    setFile(chosen);
    setError(chosen ? fileProblem(chosen) : null);
  }

  async function submit(event) {
    event.preventDefault();
    const problem = fileProblem(file);
    if (problem) {
      setError(problem);
      return;
    }
    if (!beginSave(true)) return;
    setError(null);
    try {
      const asset = await upload({ file, folder, alt: alt.trim(), title: title.trim(), ...(showsCaption ? { caption: caption.trim(), credit: credit.trim() } : {}) });
      onUploaded(asset);
    } catch (err) {
      if (captureUnconfirmed(err)) return;
      setError(mediaErrorMessage(err, 'The file could not be uploaded. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title="Upload a file"
      description={`${accepted.map(typeLabel).join(', ')} · Up to ${formatBytes(MEDIA_MAX_BYTES)}`}
      onClose={onClose}
      busy={busy}
      returnFocusRef={returnFocusRef}
    >
      <form className="flex flex-col gap-sm" onSubmit={submit}>
        <div className="flex flex-col gap-3xs">
          <label htmlFor="media-upload-file" className={fieldLabelClass}>
            File
          </label>
          <input data-help-skip="File chooser; its existing file type and size guidance describes the upload."
            id="media-upload-file"
            type="file"
            accept={accepted.join(',')}
            onChange={chooseFile}
            disabled={busy}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'media-upload-error' : undefined}
            className={inputClass}
          />
          {file ? (
            <p className={rowMetaClass}>
              {file.name} · {formatBytes(file.size)}
            </p>
          ) : null}
        </div>

        <TextAreaField help="What the image shows, for someone who cannot see it. Leave blank for a purely decorative image."
          label="Image description"
          value={alt}
          onChange={setAlt}
          rows={2}
          disabled={busy}
          
        />
        <TextField data-help-skip="The label directly names the requested detail; no further explanation needed."
          label="Title (optional)"
          value={title}
          disabled={busy}
          onChange={setTitle}
          hint="A name for this file in the library."
        />
        {showsCaption ? (
          <>
            <TextAreaField help="The event site shows this under the image wherever it is placed, unless a placement has its own caption."
              label="Caption (optional)"
              value={caption}
              onChange={setCaption}
              rows={2}
              maxLength={MAX_CAPTION_LENGTH}
              disabled={busy}
            />
            <TextField help="Name the photographer or source. The event site shows this as a credit under the image."
              label="Credit (optional)"
              value={credit}
              onChange={setCredit}
              maxLength={MAX_CREDIT_LENGTH}
              disabled={busy}
            />
          </>
        ) : null}

        {/* The one thing on this surface that can be rejected, so it carries
            the announcement a ServerErrorSummary would carry on a page with
            several fields. */}
        <AdminPendingSave busy={busy} unconfirmed={unconfirmed} to="/admin/media" offline={offline} />
        <FieldError id="media-upload-error" role="alert" message={error} />

        <div className="flex flex-wrap gap-xs">
          <button type="submit" className={primaryButtonClass} disabled={busy || unconfirmed}>
            {busy ? <span className="admin-busy-mark" aria-hidden="true" /> : null}
            <BusyLabel busy={busy} pending="Uploading the file…">Upload</BusyLabel>
          </button>
          <button type="button" className={secondaryButtonClass} onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
