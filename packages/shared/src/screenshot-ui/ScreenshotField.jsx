import { useId, useRef, useState } from 'react';
import { MAX_SCREENSHOTS, MIB, screenshotTotalMib } from '../screenshotPolicy.mjs';

const ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';

// The admin and the console write English; the public site passes its own
// `text`. An error is [English, Spanish], so it follows a language switch.
const english = (words) => words;

export function useScreenshotFiles(mib) {
  const nextId = useRef(0);
  const [selection, setSelection] = useState({ files: [], error: null });
  const totalMib = screenshotTotalMib(mib);

  function add(files) {
    const additions = Array.from(files, (file) => ({ id: nextId.current++, file }));
    if (additions.length === 0) return;
    setSelection(({ files: current }) => {
      const eligible = additions.filter(({ file }) => file.size > 0 && file.size <= mib * MIB);
      const combined = [...current, ...eligible];
      const files = combined.slice(0, MAX_SCREENSHOTS);
      if (files.reduce((total, { file }) => total + file.size, 0) > totalMib * MIB) {
        return { files: current, error: [`Choose screenshots up to ${totalMib} MiB in total.`, `Elige capturas de hasta ${totalMib} MiB en total.`] };
      }
      const error = eligible.length !== additions.length
        ? [`Choose images up to ${mib} MiB each. Empty files cannot be attached.`, `Elige imágenes de hasta ${mib} MiB cada una. No se pueden adjuntar archivos vacíos.`]
        : combined.length > MAX_SCREENSHOTS ? ['Choose up to 3 screenshots.', 'Elige hasta 3 capturas.'] : null;
      return { files, error };
    });
  }

  function onPaste(event) {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    if (clipboard.getData('text/plain') && event.target.matches('textarea, input:not([type="file"])')) return;
    const images = Array.from(clipboard.files).filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) return;
    event.preventDefault();
    add(images);
  }

  return {
    ...selection, mib, totalMib, add, onPaste,
    remove: (id) => setSelection(({ files }) => ({ files: files.filter((entry) => entry.id !== id), error: null })),
    reset: () => setSelection({ files: [], error: null }),
  };
}

export default function ScreenshotField({ selection, disabled, className, legendClass, inputClass, buttonClass, text = english }) {
  const id = useId();
  const input = useRef(null);
  const { files, error, mib, totalMib, add, remove } = selection;
  return (
    <fieldset className={className} disabled={disabled}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (!disabled) add(event.dataTransfer.files);
      }}
    >
      <legend className={legendClass}><label htmlFor={id}>{text('Screenshots (optional)', 'Capturas de pantalla (opcional)')}</label></legend>
      <p id={`${id}-help`}>
        {text(
          `Choose, paste, or drop up to 3 PNG, JPEG, or WebP images here. Up to ${mib} MiB each.`,
          `Elige, pega o arrastra aquí hasta 3 imágenes PNG, JPEG o WebP. Hasta ${mib} MiB cada una.`,
        )}
        {totalMib < mib * MAX_SCREENSHOTS ? text(` Up to ${totalMib} MiB total.`, ` Hasta ${totalMib} MiB en total.`) : ''}
      </p>
      <input
        ref={input}
        id={id}
        className={inputClass}
        type="file"
        accept={ACCEPT}
        multiple
        aria-describedby={`${id}-help`}
        onChange={(event) => {
          add(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <p aria-live="polite" aria-atomic="true">
        {files.length ? text(`${files.length} of ${MAX_SCREENSHOTS} screenshots selected.`, `Capturas elegidas: ${files.length} de ${MAX_SCREENSHOTS}.`) : ''}
      </p>
      {error ? <p role="alert">{text(...error)}</p> : null}
      {files.length ? (
        <ul aria-label={text('Selected screenshots', 'Capturas elegidas')}>
          {files.map(({ file, id: fileId }, index) => (
            <li key={fileId} style={{ overflowWrap: 'anywhere' }}>
              <span>{file.name || text(`Screenshot ${index + 1}`, `Captura ${index + 1}`)}</span>{' '}
              <button
                type="button"
                className={buttonClass}
                aria-label={text(`Remove screenshot ${index + 1}, ${file.name || 'pasted image'}`, `Quitar la captura ${index + 1}, ${file.name || 'imagen pegada'}`)}
                onClick={() => {
                  remove(fileId);
                  input.current?.focus();
                }}
              >
                {text('Remove', 'Quitar')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}
