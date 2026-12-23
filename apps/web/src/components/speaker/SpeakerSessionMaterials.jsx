import { useEffect, useRef, useState } from 'react';
import LoadingState from '../LoadingState.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import {
  addSpeakerMaterialLink,
  listSpeakerSessionMaterials,
  updateSpeakerMaterial,
  uploadSpeakerMaterialFile,
} from '../../lib/speakerMaterialsApi.js';
import { speakerRefusalWords } from '../../lib/speakerSpanish.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useCreateOnce } from '../../lib/useCreateOnce.js';
import {
  inputClass,
  primaryActionClass,
  secondaryActionClass,
} from '../controlClasses.js';
import { TextField } from '../forms/publicForm.jsx';
import BusyLabel from '../BusyLabel.jsx';
import { isEditConflict } from '../../admin/editConflict.jsx';

const REVIEW_LABELS = Object.freeze({
  pending: ['Awaiting review', 'En espera de revisión'],
  approved: ['Approved', 'Aprobado'],
  rejected: ['Changes requested', 'Se pidieron cambios'],
});

function ReviewStatus({ value }) {
  const { text } = usePublicLanguage();
  return (
    <span className="inline-flex rounded-brand border-hairline border-rule-hairline bg-surface-alt px-xs py-3xs font-data text-caption text-text-secondary">
      {text(...(REVIEW_LABELS[value] ?? ['Review status unavailable', 'Estado de revisión no disponible']))}
    </span>
  );
}

function openedOf(material) {
  return { filename: material.filename, ...(material.type === 'link' ? { url: material.url } : {}) };
}

function MaterialEditor({ material, sessionId, user, onSaved, onCancel }) {
  const { text } = usePublicLanguage();
  const [filename, setFilename] = useState(material.filename ?? '');
  const [url, setUrl] = useState(material.url ?? '');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  // The values this editor opened, sent as `expected` (#1645). After an
  // organizer's change is refused, only the refused fields take their
  // version, so a second save replaces those on purpose and still meets a
  // later change.
  const opened = useRef(openedOf(material));
  const [conflicted, setConflicted] = useState(false);

  async function save(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateSpeakerMaterial({
        user,
        materialId: material.id,
        filename: filename.trim(),
        url: material.type === 'link' ? url.trim() : null,
        expected: opened.current,
      });
      onSaved();
    } catch (nextError) {
      if (isEditConflict(nextError)) {
        setConflicted(true);
        const refused = nextError.conflict?.fields ?? [];
        try {
          const latest = (await listSpeakerSessionMaterials({ user, sessionId })).find((item) => item.id === material.id);
          if (!latest) throw new Error('missing');
          const theirs = openedOf({ ...latest, type: material.type });
          opened.current = refused.length === 0 ? theirs : {
            ...opened.current,
            ...Object.fromEntries(refused.filter((field) => field in theirs).map((field) => [field, theirs[field]])),
          };
          setError(['Someone else changed this item after you opened it. Your edits are still here. Save again to replace their version with yours, or cancel to see theirs.', 'Otra persona cambió este material después de que lo abriste. Tus cambios siguen aquí. Guarda de nuevo para reemplazar su versión con la tuya, o cancela para ver la suya.']);
        } catch {
          setError(['Someone else changed this item after you opened it, and their version could not be read. Your edits are still here. Save again to try again, or cancel to see theirs.', 'Otra persona cambió este material después de que lo abriste, y no pudimos leer su versión. Tus cambios siguen aquí. Guarda de nuevo para volver a intentarlo, o cancela para ver la suya.']);
        }
        return;
      }
      setError(speakerRefusalWords(nextError, 'The material could not be updated.', 'No se pudo cambiar el material. Inténtalo de nuevo.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-sm grid gap-sm rounded-brand border-hairline border-rule-hairline p-sm">
      <TextField label={text('Display name', 'Nombre que se muestra')} value={filename} onChange={setFilename} required />
      {material.type === 'link' ? (
        <TextField label={text('Link URL', 'Dirección del enlace')} type="url" value={url} onChange={setUrl} required />
      ) : null}
      {error ? <p role="alert" className="text-caption text-danger">{text(...error)}</p> : null}
      <div className="flex flex-wrap gap-xs">
        <button
          type="submit"
          className={primaryActionClass}
          aria-disabled={saving ? 'true' : undefined}
          aria-busy={saving ? 'true' : undefined}
        >
          <BusyLabel busy={saving} pending={text('Saving your materials…', 'Guardando tus materiales…')}>{text('Save changes', 'Guardar los cambios')}</BusyLabel>
        </button>
        <button type="button" className={secondaryActionClass} onClick={() => onCancel(conflicted)}>
          {text('Cancel', 'Cancelar')}
        </button>
      </div>
    </form>
  );
}

function MaterialRow({ material, sessionId, speakerId, user, onSaved, onReload }) {
  const { text } = usePublicLanguage();
  const [editing, setEditing] = useState(false);
  const ownMaterial = material.submittedBySpeakerId === speakerId;
  const editable = ownMaterial && material.reviewStatus === 'pending';

  return (
    <li className="py-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0">
          <p className="break-words text-body font-semibold text-text-primary">
            {material.filename || (material.type === 'link' ? text('External link', 'Enlace externo') : text('Untitled file', 'Archivo sin nombre'))}
          </p>
          <p className="mt-3xs font-data text-caption text-text-secondary">
            {material.type === 'link' ? text('Link', 'Enlace') : text('File', 'Archivo')}
            {ownMaterial ? text(' · Submitted by you', ' · Lo enviaste tú') : text(' · Submitted for this session', ' · Enviado para esta sesión')}
          </p>
        </div>
        <ReviewStatus value={material.reviewStatus} />
      </div>
      {editable ? (
        <button
          type="button"
          className={`${secondaryActionClass} mt-sm`}
          aria-expanded={editing}
          onClick={() => setEditing((current) => !current)}
        >
          {editing ? text('Close editor', 'Cerrar el editor') : text('Edit', 'Editar')}
        </button>
      ) : null}
      {ownMaterial && material.reviewStatus !== 'pending' ? (
        <p className="mt-sm text-caption text-text-secondary">
          {text('An organizer has reviewed this item. Ask an organizer if it must change.', 'El equipo del evento ya revisó este material. Escríbele si tiene que cambiar.')}
        </p>
      ) : null}
      {editing ? (
        <MaterialEditor
          material={material}
          sessionId={sessionId}
          user={user}
          onSaved={onSaved}
          onCancel={(stale) => { setEditing(false); if (stale) onReload(); }}
        />
      ) : null}
    </li>
  );
}

export default function SpeakerSessionMaterials({ sessionId, speakerId, onMaterialsChanged }) {
  const { text } = usePublicLanguage();
  const { user } = useAuth();
  const requestIdRef = useRef(0);
  const fileInputRef = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState(null);
  const [link, setLink] = useState({ url: '', label: '' });
  const [linkState, setLinkState] = useState({ busy: false, error: null });
  const [file, setFile] = useState(null);
  const [fileState, setFileState] = useState({ busy: false, error: null });
  const [notice, setNotice] = useState(null);

  const userId = user?.uid ?? null;
  const scopeKey = `${userId ?? ''}:${speakerId ?? ''}:${sessionId ?? ''}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const createLinkOnce = useCreateOnce(scopeKey);
  const uploadFileOnce = useCreateOnce(scopeKey);
  const canRead = Boolean(user && sessionId && speakerId);
  const current = load?.scope === scopeKey && load.user === user && load.attempt === attempt;
  const loading = !current || load.status === 'loading';
  const ready = !loading && load.status === 'ready';
  const retryRead = () => setAttempt((value) => value + 1);
  useEffect(() => {
    requestIdRef.current += 1;
    setLink({ url: '', label: '' });
    setLinkState({ busy: false, error: null });
    setFile(null);
    setFileState({ busy: false, error: null });
    setNotice(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [userId, sessionId, speakerId]);

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    const request = { scope: scopeKey, user, attempt };
    setLoad({ ...request, status: 'loading' });
    if (!canRead) return undefined;

    listSpeakerSessionMaterials({ user, sessionId }).then(
      (materials) => {
        if (requestIdRef.current === requestId) {
          setLoad({ ...request, status: 'ready', materials });
        }
      },
      (error) => {
        if (requestIdRef.current === requestId) {
          setLoad({
            ...request,
            status: 'error',
            error: speakerRefusalWords(error, 'Your materials could not be loaded.', 'No se pudieron cargar tus materiales. Inténtalo de nuevo.'),
          });
        }
      },
    );
    return () => {
      if (requestIdRef.current === requestId) requestIdRef.current += 1;
    };
  }, [user, sessionId, scopeKey, canRead, attempt]);

  function refresh(message = null, expectedScope = scopeKey) {
    if (scopeKeyRef.current !== expectedScope) return;
    onMaterialsChanged?.();
    setNotice(message);
    setAttempt((value) => value + 1);
  }

  async function submitLink(event) {
    event.preventDefault();
    if (!ready || linkState.busy) return;
    const operationScope = scopeKey;
    setLinkState({ busy: true, error: null });
    try {
      const sent = { url: link.url.trim(), label: link.label.trim() };
      await createLinkOnce(sent, (createId) => addSpeakerMaterialLink({ user, sessionId, ...sent, createId }));
      if (scopeKeyRef.current !== operationScope) return;
      setLink({ url: '', label: '' });
      setLinkState({ busy: false, error: null });
      refresh(['Link sent for organizer review.', 'Enlace enviado. El equipo del evento lo revisará.'], operationScope);
    } catch (error) {
      if (scopeKeyRef.current !== operationScope) return;
      setLinkState({ busy: false, error: speakerRefusalWords(error, 'The link could not be added.', 'No se pudo agregar el enlace. Inténtalo de nuevo.') });
      if (error?.code === 'already-created') refresh(null, operationScope);
    }
  }

  async function submitFile(event) {
    event.preventDefault();
    if (!ready || fileState.busy) return;
    const operationScope = scopeKey;
    setFileState({ busy: true, error: null });
    try {
      await uploadFileOnce([file?.name, file?.size, file?.lastModified], (createId) => (
        uploadSpeakerMaterialFile({ user, sessionId, file, createId })
      ));
      if (scopeKeyRef.current !== operationScope) return;
      if (fileInputRef.current) fileInputRef.current.value = '';
      setFile(null);
      setFileState({ busy: false, error: null });
      refresh(['File sent for organizer review.', 'Archivo enviado. El equipo del evento lo revisará.'], operationScope);
    } catch (error) {
      if (scopeKeyRef.current !== operationScope) return;
      setFileState({ busy: false, error: speakerRefusalWords(error, 'The file could not be uploaded.', 'No se pudo subir el archivo. Inténtalo de nuevo.') });
      if (error?.code === 'already-created') refresh(null, operationScope);
    }
  }

  return (
    <>
      <LoadingState
        key={`${scopeKey}:${attempt}`}
        active={loading}
        label={text('Loading materials…', 'Cargando los materiales…')}
        completion={ready && !notice ? text('Session materials are ready.', 'Los materiales de la sesión están listos.') : ''}
        rows={0}
        onRetry={canRead ? retryRead : undefined}
      />
      <div role="region" aria-label={text('Session materials', 'Materiales de la sesión')} aria-busy={loading} className="grid gap-lg">
        {!loading && load.status === 'error' ? (
          <div>
            <p role="alert" className="text-body text-danger">{text(...load.error)}</p>
            <button type="button" className={`${secondaryActionClass} mt-sm`} onClick={retryRead}>
              {text('Try again', 'Inténtalo de nuevo')}
            </button>
          </div>
        ) : null}
        {ready ? <section aria-labelledby="submitted-materials-heading">
          <h3 id="submitted-materials-heading" className="font-heading text-h3 font-semibold text-text-primary">
            {text('Submitted materials', 'Materiales enviados')}
          </h3>
          {notice ? <p role="status" className="mt-xs text-caption text-text-secondary">{text(...notice)}</p> : null}
          {load.materials.length === 0 ? (
            <p className="mt-sm text-body text-text-secondary">{text('No materials have been sent for this session.', 'No se han enviado materiales para esta sesión.')}</p>
          ) : (
            <ul className="mt-sm divide-y divide-rule-hairline">
              {load.materials.map((material) => (
                <MaterialRow
                  key={material.id}
                  material={material}
                  sessionId={sessionId}
                  speakerId={speakerId}
                  user={user}
                  onSaved={() => refresh(['Material updated.', 'Material actualizado.'], scopeKey)}
                  onReload={() => refresh(null, scopeKey)}
                />
              ))}
            </ul>
          )}
        </section> : null}

        {/* Keep the browser's file selection through a read or retry. */}
        <div hidden={!ready} className={ready ? 'grid gap-lg md:grid-cols-2' : undefined}>
          <form onSubmit={submitLink} className="grid content-start gap-sm border-t-hairline border-rule-hairline pt-sm">
            <h3 className="font-heading text-h3 font-semibold text-text-primary">{text('Add a link', 'Agregar un enlace')}</h3>
            <TextField
              label={text('Link URL', 'Dirección del enlace')}
              type="url"
              value={link.url}
              onChange={(url) => setLink((current) => ({ ...current, url }))}
              required
            />
            <TextField
              label={text('Display name', 'Nombre que se muestra')}
              value={link.label}
              onChange={(label) => setLink((current) => ({ ...current, label }))}
              hint={text('Optional. If blank, the item is called External link.', 'Opcional. Si lo dejas vacío, el material se llama External link.')}
            />
            {linkState.error ? <p role="alert" className="text-caption text-danger">{text(...linkState.error)}</p> : null}
            <button
              type="submit"
              className={primaryActionClass}
              aria-disabled={linkState.busy ? 'true' : undefined}
              aria-busy={linkState.busy ? 'true' : undefined}
            >
              <BusyLabel busy={linkState.busy} pending={text('Sending the link…', 'Enviando el enlace…')}>{text('Send link', 'Enviar el enlace')}</BusyLabel>
            </button>
          </form>

          <form onSubmit={submitFile} className="grid content-start gap-sm border-t-hairline border-rule-hairline pt-sm">
            <h3 className="font-heading text-h3 font-semibold text-text-primary">{text('Upload a file', 'Subir un archivo')}</h3>
            <div className="flex flex-col gap-2xs">
              <label htmlFor={`speaker-material-file-${sessionId}`} className="font-data text-caption font-semibold text-text-primary">
                {text('File', 'Archivo')}
              </label>
              <p id={`speaker-material-file-${sessionId}-hint`} className="text-caption text-text-secondary">
                {text('The file limit is 9 MB.', 'El límite es de 9 MB por archivo.')}
              </p>
              <input
                ref={fileInputRef}
                id={`speaker-material-file-${sessionId}`}
                type="file"
                className={inputClass}
                aria-describedby={`speaker-material-file-${sessionId}-hint`}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                required
              />
            </div>
            {fileState.error ? <p role="alert" className="text-caption text-danger">{text(...fileState.error)}</p> : null}
            <button
              type="submit"
              className={primaryActionClass}
              aria-disabled={fileState.busy ? 'true' : undefined}
              aria-busy={fileState.busy ? 'true' : undefined}
            >
              <BusyLabel busy={Boolean(fileState.busy)} pending={text('Uploading the file…', 'Subiendo el archivo…')}>{text('Upload file', 'Subir archivo')}</BusyLabel>
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
