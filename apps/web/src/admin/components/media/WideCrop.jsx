// WideCrop: cut an event's picture to the wide shape that its page and its
// card show (organizer.css, 2 to 1). The cut is saved as a new image in the
// library, so other pages that use the original keep it.
import { useEffect, useRef, useState } from 'react';
import { useAdminApi } from '../../adminApi.js';
import PhotoCrop from '../../../components/media/PhotoCrop.jsx';
import { WIDE_CROP } from '../../../lib/smallEventText.js';
import { assetUrl } from '../../../lib/mediaSource.js';
import { PROFILE_PHOTO_TYPES, fileToBase64 } from '../../../lib/mediaUpload.js';
import { isReplyLost } from '../AdminPendingSave.jsx';
import { FieldError, fieldHintClass, primaryButtonClass, secondaryButtonClass } from '../formControls.jsx';

/** The original's name, the ending that the event page looks for, and the extension of the cut. */
function wideName(path, cut) {
  const name = path.split('/').pop().replace(/\.[^.]*$/, '').replace(new RegExp(`${WIDE_CROP}$`), '');
  return `${name}${WIDE_CROP}.${cut.name.split('.').pop()}`;
}

/**
 * @param {{ path: string, alt: string, onCropped: (path: string) => void }} props
 */
export default function WideCrop({ path, alt, onCropped }) {
  const call = useAdminApi();
  const [state, setState] = useState({ step: 'idle' });
  const buttonRef = useRef(null);
  // Another picture starts from the button again, and drops an answer for the old one.
  const shown = useRef(null);
  useEffect(() => {
    shown.current = path;
    setState({ step: 'idle' });
    return () => { shown.current = null; };
  }, [path]);
  const show = (next) => { if (shown.current === path) setState(next); };
  // After the render that brings the button back.
  const focusButton = () => window.setTimeout(() => buttonRef.current?.focus(), 0);
  const busy = state.step === 'opening' || state.step === 'saving';

  async function open() {
    if (busy) return;
    setState({ step: 'opening' });
    try {
      const response = await fetch(assetUrl(path));
      if (!response.ok) throw new Error(`the picture answered ${response.status}`);
      const blob = await response.blob();
      show(PROFILE_PHOTO_TYPES.includes(blob.type)
        ? { step: 'crop', file: new File([blob], 'picture', { type: blob.type }) }
        : { step: 'idle', error: 'Only a PNG, JPEG or WebP picture can be cropped here.' });
    } catch {
      show({ step: 'idle', error: 'The picture could not be opened. Check your connection and try again.' });
    }
  }

  async function save(cut) {
    setState({ step: 'saving' });
    focusButton();
    try {
      const { asset } = await call('mediaUpload', {
        folder: 'cms-images', filename: wideName(path, cut), contentType: cut.type, data: await fileToBase64(cut), alt: alt ?? '',
      }, { alreadyDone: 'unconfirmed' }); // Never a reload, which drops the form's edits.
      if (shown.current === path) onCropped(asset.path);
    } catch (error) {
      show({ step: 'idle', error: isReplyLost(error)
        ? 'We could not tell if the cropped picture was saved. The event keeps the picture it had. Look for the crop in the media library before you try again.'
        : 'The cropped picture was not saved. The event keeps the picture it had. Try again.' });
    }
  }

  function cancel() {
    setState({ step: 'idle' });
    focusButton();
  }

  if (state.step === 'crop') {
    return (
      <PhotoCrop file={state.file} label="the event picture" ratio={2} outputWidth={1600} onApply={save} onCancel={cancel}
        primaryClass={primaryButtonClass} quietClass={secondaryButtonClass} />
    );
  }
  return (
    <div className="flex flex-col items-start gap-2xs">
      <button ref={buttonRef} type="button" className={secondaryButtonClass} aria-disabled={busy || undefined} aria-busy={busy || undefined}
        aria-describedby={state.error ? 'wide-crop-hint wide-crop-error' : 'wide-crop-hint'} onClick={open}>
        {state.step === 'opening' ? 'Opening the picture…' : state.step === 'saving' ? 'Saving the crop…' : 'Crop to a wide picture'}
      </button>
      <p id="wide-crop-hint" className={fieldHintClass}>
        The event page shows the picture twice as wide as it is high, and cuts off the rest. Crop it to choose what shows. The original stays in the media library.
      </p>
      <FieldError id="wide-crop-error" role="alert" message={state.error} />
    </div>
  );
}
