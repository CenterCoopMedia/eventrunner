// PhotoCrop — the crop step a photo field opens once a picture is chosen
// (issue #175). The frame is square; an event's picture takes a wide one.
//
// THE KEYBOARD IS THE FIRST-CLASS POINTER. The frame takes focus, and the
// arrow keys move the crop one step (Shift moves ten); the zoom control is
// a native range input, which the keyboard already operates; Apply and
// Cancel are real buttons. Dragging also works, because a mouse is fine —
// but nothing here requires one, which is the whole point: a control that
// can only be dragged is a control a keyboard reader cannot use.
//
// THE NUMBERS LIVE IN lib/photoCrop.js, and this component only draws
// them: the zoom's smallest value is the size at which the picture covers
// the square, and the offsets clamp so the frame never shows empty ground.
// The canvas cuts exactly the square the reader positioned, scaled to
// CROP_OUTPUT_SIZE, and hands the result upward as a File the field
// uploads through its existing path.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { CROP_OUTPUT_SIZE, clampOffset, coverLayout, cropRectangle } from '../../lib/photoCrop.js';
import { observeSize } from '../../lib/observeSize.js';
import { primaryActionClass, quietActionClass } from '../controlClasses.js';
import LoadingState from '../LoadingState.jsx';

const SQUARE = 224; // px, the frame on screen
const WIDE = 288; // until the wide frame is measured: it fills its column
// At most 20rem high, and never more than 45% of a low screen.
const WIDE_MAX = 'min(40rem, 90dvh)';
const PAN_STEP = 12; // px per arrow press
const ZOOM_STEP = 0.15;
const ZOOM_MIN = 1;
const ZOOM_MAX = 4;

/**
 * @param {{
 *   file: File,
 *   label: string,              // what this photo is, for the copy: "your profile photo"
 *   onApply: (file: File) => void,
 *   onCancel: () => void,
 *   ratio?: number,             // the frame's width over its height
 *   outputWidth?: number,       // px; a frame that is not square never enlarges the picture to it
 *   primaryClass?: string, quietClass?: string, // the caller's own button classes
 * }} props
 */
export default function PhotoCrop({
  file, label, onApply, onCancel, ratio = 1, outputWidth = CROP_OUTPUT_SIZE,
  primaryClass = primaryActionClass, quietClass = quietActionClass,
}) {
  const { text } = usePublicLanguage();
  const [viewport, setViewport] = useState(ratio === 1 ? SQUARE : WIDE);
  const viewportHeight = viewport / ratio;
  const [image, setImage] = useState(null); // HTMLImageElement, once loaded
  const [zoom, setZoom] = useState(ZOOM_MIN);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const dragRef = useRef(null);
  const frameRef = useRef(null);
  const openRef = useRef(null); // the address of the picture in the frame
  const stepRef = useRef(null);

  // The form cannot be saved until the crop is used, so the crop must be seen.
  useEffect(() => { stepRef.current?.scrollIntoView?.({ block: 'center' }); }, [file, failed]);

  useEffect(() => {
    // A second photo starts over: nothing of the first can be saved for it.
    setImage(null);
    setFailed(false);
    setZoom(ZOOM_MIN);
    setOffset({ x: 0, y: 0 });
    const url = URL.createObjectURL(file);
    const element = new Image();
    element.onload = () => setImage(element);
    element.onerror = () => setFailed(true);
    element.src = url;
    openRef.current = url;
    return () => {
      // The address is gone, so a picture still loading from it would fail.
      element.onload = null;
      element.onerror = null;
      URL.revokeObjectURL(url);
      openRef.current = null;
    };
  }, [file]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (ratio === 1 || !frame) return undefined;
    let drawn = viewport;
    const measure = () => {
      const width = frame.offsetWidth;
      if (!width || width === drawn) return;
      // The same part of the picture stays in the frame.
      const scale = width / drawn;
      drawn = width;
      setViewport(width);
      setOffset((was) => ({ x: was.x * scale, y: was.y * scale }));
    };
    measure();
    const observer = observeSize(frame, measure);
    return () => observer.disconnect();
    // `viewport` is only the size to start from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratio, failed]);

  const layout = useMemo(
    () =>
      image
        ? coverLayout({
            imageWidth: image.naturalWidth,
            imageHeight: image.naturalHeight,
            viewport,
            viewportHeight,
            zoom,
          })
        : null,
    [image, viewport, viewportHeight, zoom],
  );

  useEffect(() => {
    // A zoom change re-clamps the pan: the frame must stay on the picture.
    if (!layout) return;
    setOffset((was) => {
      const next = clampOffset(was.x, was.y, layout);
      return next.x === was.x && next.y === was.y ? was : next;
    });
  }, [layout]);

  const pan = useCallback(
    (dx, dy) => {
      if (!layout) return;
      setOffset((was) => clampOffset(was.x + dx, was.y + dy, layout));
    },
    [layout],
  );

  function onKeyDown(event) {
    const step = event.shiftKey ? PAN_STEP * 5 : PAN_STEP;
    switch (event.key) {
      case 'ArrowLeft': pan(-step, 0); break;
      case 'ArrowRight': pan(step, 0); break;
      case 'ArrowUp': pan(0, -step); break;
      case 'ArrowDown': pan(0, step); break;
      default: return;
    }
    event.preventDefault();
  }

  function onPointerDown(event) {
    dragRef.current = { x: event.clientX, y: event.clientY, start: offset };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function onPointerMove(event) {
    if (!dragRef.current || !layout) return;
    const dx = event.clientX - dragRef.current.x;
    const dy = event.clientY - dragRef.current.y;
    setOffset(clampOffset(dragRef.current.start.x + dx, dragRef.current.start.y + dy, layout));
  }
  function onPointerUp() {
    dragRef.current = null;
  }

  function apply() {
    if (!image) return;
    // The cut is exactly what the reader positioned, scaled to the output
    // size (lib/photoCrop.js owns the rectangle). cropRectangle recomputes from the same state the frame is drawn
    // with, so what was on screen is what lands in the file.
    const rect = cropRectangle({
      imageWidth: image.naturalWidth,
      imageHeight: image.naturalHeight,
      viewport,
      viewportHeight,
      zoom,
      offsetX: offset.x,
      offsetY: offset.y,
    });
    const element = document.createElement('canvas');
    element.width = ratio === 1 ? outputWidth : Math.min(outputWidth, Math.round(rect.sWidth));
    element.height = Math.round(element.width / ratio);
    const context = element.getContext('2d');
    if (!context) {
      setFailed(true);
      return;
    }
    context.drawImage(image, rect.sx, rect.sy, rect.sWidth, rect.sHeight, 0, 0, element.width, element.height);
    const cut = openRef.current;
    element.toBlob((blob) => {
      // Cancel, or another picture, while the browser still encoded this one.
      if (openRef.current !== cut) return;
      if (!blob) {
        setFailed(true);
        return;
      }
      const extension = blob.type === 'image/png' ? 'png' : 'jpg';
      onApply(new File([blob], `cropped.${extension}`, { type: blob.type }));
    }, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.92);
  }

  if (failed) {
    return (
      <div role="alert" className="mt-sm font-data text-caption text-danger">
        {text('That picture could not be opened. Try a different file.', 'No se pudo abrir esa imagen. Prueba con otro archivo.')}
        <div className="mt-xs">
          <button type="button" className={quietClass} onClick={onCancel}>
            {text('Back', 'Volver')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={stepRef} className="mt-sm flex flex-col gap-sm">
      <LoadingState active={!image} label={text('Loading the image…', 'Cargando la imagen…')} completion={text('The image is ready to crop.', 'La imagen está lista para recortar.')} rows={0} />
      <div className="flex flex-wrap items-start gap-md">
        {/* The frame. One tab stop; the instructions are its accessible
            description, and every arrow is a real, stated move. */}
        <div
          ref={frameRef}
          role="application"
          aria-label={text(`Position the crop for ${label}`, `Ajusta el recorte de ${label}`)}
          aria-busy={!image}
          aria-describedby={`crop-instructions-${file.name.length}`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          className="relative cursor-move touch-none overflow-hidden rounded-brand border-hairline border-rule-hairline bg-surface-alt select-none"
          style={ratio === 1 ? { width: viewport, height: viewportHeight } : { width: '100%', maxWidth: WIDE_MAX, aspectRatio: ratio }}
        >
          {image ? (
            <img
              src={image.src}
              alt=""
              draggable={false}
              // The offsets as data, for tests: jsdom's style serializer
              // rewrites calc(), so the rendered numbers travel here.
              data-offset-x={offset.x}
              data-offset-y={offset.y}
              className="pointer-events-none absolute max-w-none"
              style={{
                width: layout?.drawWidth,
                height: layout?.drawHeight,
                left: `calc(50% + ${offset.x}px - ${layout ? layout.drawWidth / 2 : 0}px)`,
                top: `calc(50% + ${offset.y}px - ${layout ? layout.drawHeight / 2 : 0}px)`,
              }}
            />
          ) : null}
        </div>
        <p id={`crop-instructions-${file.name.length}`} className="text-body text-text-secondary">
          {text(
            'Drag the picture, or use the arrow keys, to move it. Hold Shift to move faster. The slider zooms. The frame shows what is saved.',
            'Arrastra la imagen, o usa las teclas de flecha, para moverla. Mantén presionada la tecla Mayús para moverla más rápido. El control deslizante acerca la imagen. El marco muestra lo que se guarda.',
          )}
        </p>
      </div>

      <div>
        <label htmlFor="crop-zoom" className="block font-data text-caption font-semibold text-text-primary">
          Zoom
        </label>
        <input
          id="crop-zoom"
          type="range"
          min={ZOOM_MIN}
          max={ZOOM_MAX}
          step={ZOOM_STEP}
          value={zoom}
          onChange={(event) => setZoom(Number(event.target.value))}
          className="mt-3xs w-64 max-w-full"
        />
      </div>

      <div className="flex flex-wrap gap-xs">
        <button type="button" className={primaryClass} onClick={apply} disabled={!image}>
          {text('Use this crop', 'Usar este recorte')}
        </button>
        <button type="button" className={quietClass} onClick={onCancel}>
          {text('Cancel', 'Cancelar')}
        </button>
      </div>
    </div>
  );
}
