// ImagePicker: one image slot, backed by the media library. Admin-only
// (design brief §5.2, admin story part 2 "the cut file").
//
// The reusable half of this issue. Any admin form with an image field —
// the branding logo slots today, the speaker wizard's headshot and CMS
// image blocks as they land — renders this instead of a bare path input and
// gets browse, upload, preview, and clear for free.
//
// The stored VALUE is the Storage object path, not a download URL. Download
// URLs carry a token, expire in the sense that they change when an object is
// replaced, and would pin config/theme to one bucket; the path is the stable
// identity every consumer (and scanMediaUsage) already speaks.
//
// The slot names the picture by its file name, the last part of the path. A
// person who is not technical never sees the path (#2434). The path stays
// editable behind "Type a file address": assets seeded by init
// (`branding/logo.svg`) or served from the bundle have no media_assets row
// to click, and a picker that could not express them would be a downgrade
// from the plain field it replaces. An error on the path opens that field.
//
// ALT TEXT FOLLOWS THE PICTURE. Choosing a different library image calls
// onSelectionChange(path, libraryAlt) with the alt text saved on that asset
// ('' when it has none), on one line: alt fields are single-line inputs and
// some forms refuse line breaks. A cleared slot passes ''. Choosing the
// picture already in the slot (spaces around a typed path aside) is not a
// selection: it calls onChange with the library's exact path, which keeps the
// alt. So every onSelectionChange means a different picture or none, and a
// form with an alt field sets alt to libraryAlt even when it is '': the old
// sentence described the old picture.
import { useId, useRef, useState } from 'react';
import {
  FieldError,
  withHelp,
  fieldHintClass,
  fieldLabelClass,
  linkButtonClass,
  secondaryButtonClass,
} from '../formControls.jsx';
import { assetUrl, brandingSrc } from '../../../lib/mediaSource.js';
import { safeImageSrc } from '../../../lib/safeImageSrc.js';
import AssetSlotStatus, { ASSET_SLOT_STATUS, assetFailureKind } from './AssetSlotStatus.jsx';
import ModalShell from './ModalShell.jsx';
import MediaLibrary from './MediaLibrary.jsx';
import { RemoveItemButton } from '../listItemControls.jsx';

// Branding slots and the page preview must ask the same origin. The preview
// uses brandingSrc: a flat seeded path is a bundle file, and only a library
// upload is a Storage object. assetUrl sends every flat path to Storage.
function slotSrc(folder, value) {
  if (!value) return null;
  return safeImageSrc(folder === 'branding' ? brandingSrc(value) : assetUrl(value));
}

/** The file name at the end of a stored path, as a person reads it. */
export function pictureName(path) {
  const last = String(path ?? '').trim().split('/').filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

// The frame clips the picture only. The status sentence is a sibling below the row.
// Its cap keeps it inside a narrow pane when large text scales the rem width.
const frameClass =
  'asset-slot-frame flex h-24 w-24 max-w-[40%] shrink-0 items-center justify-center overflow-hidden rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-soft';

/** A library asset's alt text on one line, or ''. */
export function libraryAltText(asset) {
  return typeof asset?.alt === 'string' ? asset.alt.replace(/\s+/g, ' ').trim() : '';
}

function initialPhase(value, src) {
  if (!value) return 'idle';
  if (!src) return 'unavailable';
  return 'loading';
}

export default function ImagePicker({
  label,
  value,
  onChange,
  onSelectionChange,
  folder = 'cms-images',
  hint = null,
  help,
  error = null,
}) {
  const id = useId();
  hint = withHelp(hint, help);
  // Without onSelectionChange a pick is an ordinary change of the path.
  const select = onSelectionChange ?? ((path) => onChange(path));
  const src = slotSrc(folder, value);
  const identity = `${value ?? ''}\0${src ?? ''}`;
  const generation = useRef(0);
  const [browsing, setBrowsing] = useState(false);
  const [typing, setTyping] = useState(false);
  const [reload, setReload] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [phase, setPhase] = useState(() => initialPhase(value, src));
  const [seenIdentity, setSeenIdentity] = useState(identity);
  const [seenReload, setSeenReload] = useState(0);

  // Reset while rendering. A passive effect runs too late: a cached image can
  // already have reported load, and the effect would hide it again.
  let shownPhase = phase;
  let shownRetrying = retrying;
  if (seenIdentity !== identity || seenReload !== reload) {
    generation.current += 1;
    const identityChanged = seenIdentity !== identity;
    const nextReload = identityChanged ? 0 : reload;
    if (identityChanged) {
      setSeenIdentity(identity);
      setRetrying(false);
      shownRetrying = false;
      if (reload !== 0) setReload(0);
    }
    if (seenReload !== nextReload) setSeenReload(nextReload);
    shownPhase = nextReload === 0 ? initialPhase(value, src) : (src ? 'loading' : initialPhase(value, src));
    if (shownPhase !== phase) setPhase(shownPhase);
  }

  function accept(ticket) {
    if (ticket !== generation.current) return;
    setPhase('ready');
  }

  function bindImage(node) {
    if (node && node.complete && node.naturalWidth > 0) accept(Number(node.dataset.generation));
  }

  function onLoad(event) {
    accept(Number(event.currentTarget.dataset.generation));
  }

  function onError(event) {
    const ticket = Number(event.currentTarget.dataset.generation);
    const url = event.currentTarget.currentSrc || event.currentTarget.src;
    if (ticket !== generation.current || !url) return;
    // GET is the method a Storage bucket allows the browser to read. HEAD is
    // rejected before a 404 or 403 can be seen.
    fetch(url, { method: 'GET' })
      .then((response) => {
        const cancel = response.body?.cancel?.();
        if (cancel && typeof cancel.then === 'function') cancel.catch(() => {});
        if (ticket !== generation.current) return;
        setPhase(assetFailureKind(response.status));
      })
      .catch(() => {
        if (ticket !== generation.current) return;
        setPhase('failed');
      });
  }

  const statusId = `${id}-status`;
  const showTyped = typing || Boolean(error);

  return (
    <div className="flex min-w-0 flex-col gap-2xs">
      <label htmlFor={id} className={fieldLabelClass}>{label}</label>
      {hint ? (
        <p id={`${id}-hint`} className={fieldHintClass}>
          {hint}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-start gap-sm">
        {value ? (
          <span className={`${frameClass} relative`}>
            {shownPhase === 'loading' ? <span className="admin-busy-mark absolute text-admin-ink-secondary" aria-hidden="true" /> : null}
            {src ? (
              <img
                key={`${src}:${reload}`}
                src={src}
                alt=""
                data-generation={generation.current}
                ref={bindImage}
                className={`h-full w-full object-contain${shownPhase === 'ready' ? '' : ' invisible'}`}
                onLoad={onLoad}
                onError={onError}
              />
            ) : null}
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`${frameClass} border-dashed text-admin-xs text-admin-ink-secondary`}
          >
            No image
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="min-h-admin-control py-xs text-admin-sm text-admin-ink wrap-anywhere">{value ? pictureName(value) : 'No image chosen'}</p>
          <div id={`${id}-typed`} hidden={!showTyped}>
            <input
              id={id}
              className="min-h-admin-control min-w-0 w-full rounded-admin border-admin-hairline border-admin-rule-control bg-admin-ground-input px-sm py-xs font-admin-data text-admin-sm text-admin-ink-data aria-[invalid=true]:border-admin-rule-alarm"
              value={value ?? ''}
              onChange={(event) => onChange(event.target.value)}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={
                [hint ? `${id}-hint` : null, shownPhase === 'loading' || !ASSET_SLOT_STATUS[shownPhase] ? null : statusId, error ? `${id}-error` : null]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              placeholder="Choose an image"
            />
          </div>
          <div className="mt-2xs flex flex-wrap gap-2xs">
            <button type="button" className={secondaryButtonClass} onClick={() => setBrowsing(true)}>
              Choose or upload…
            </button>
            {value ? (
              <RemoveItemButton name={`Remove ${label.toLowerCase()}`} onClick={() => select('', '')} />
            ) : null}
            <button type="button" className={linkButtonClass} aria-expanded={showTyped} aria-controls={`${id}-typed`}
              onClick={() => setTyping(!showTyped)}>
              Type a file address
            </button>
          </div>
        </div>
      </div>
      <AssetSlotStatus
        phase={shownPhase}
        id={statusId}
        retrying={shownRetrying}
        onRetry={() => {
          setRetrying(true);
          setReload((n) => n + 1);
        }}
      />

      <FieldError id={`${id}-error`} message={error} />

      {browsing ? (
        <ModalShell
          title="Choose an image"
          description="Pick a file from the library, or upload a new one."
          onClose={() => setBrowsing(false)}
        >
          <MediaLibrary
            folder={folder}
            selectedPath={value || null}
            onSelect={(asset) => {
              if (asset && asset.path === (value ?? '').trim()) {
                if (asset.path !== value) onChange(asset.path);
              } else {
                select(asset ? asset.path : '', libraryAltText(asset));
              }
              if (asset) setBrowsing(false);
            }}
          />
        </ModalShell>
      ) : null}
    </div>
  );
}
