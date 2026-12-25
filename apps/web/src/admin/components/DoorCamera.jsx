// Reads ticket QR codes with the phone's camera (issue #2687). Each frame is
// read on the phone: no picture is kept or sent. The reader is the browser's
// own where it has one; else a small library, loaded when the camera opens.
import { useEffect, useRef, useState } from 'react';
import { secondaryButtonClass } from './formControls.jsx';

const FRAME_MS = 150;
/** A code stays in view after it is read, so it counts again only after this pause. */
const SAME_CODE_MS = 4_000;

async function openReader() {
  const formats = { formats: ['qr_code'] };
  const own = globalThis.BarcodeDetector;
  const library = async () => new (await import('qr/decode.js')).BarcodeDetector(formats);
  let spare = null;
  let broken = false;
  if (!own || !(await own.getSupportedFormats().catch(() => [])).includes('qr_code')) return library();
  const reader = new own(formats);
  // Some phones offer the browser's reader and then fail at each frame.
  return { async detect(video) {
    if (!broken) {
      try { return await reader.detect(video); } catch { broken = true; }
    }
    // Without a network the library does not load, and the camera cannot read anything.
    spare ??= await library().catch((error) => { throw Object.assign(error, { noReader: true }); });
    return spare.detect(video);
  } };
}

/** One plain sentence for a camera that did not open. */
function refusal(error) {
  if (error?.name === 'NotAllowedError') return 'The camera is blocked for this site, so type the ticket code or a name.';
  if (error?.name === 'NotFoundError') return 'This device has no camera, so type the ticket code or a name.';
  return 'The camera did not start, so type the ticket code or a name.';
}

/**
 * @param {{ busy?: boolean, paused: boolean, onCode: (text: string) => void, onClose: () => void,
 *           onRefused: (message: string) => void }} props
 * `paused` keeps the picture and reads nothing, while an answer is on its way.
 */
export default function DoorCamera({ busy = false, paused, onCode, onClose, onRefused }) {
  const videoRef = useRef(null);
  const [ready, setReady] = useState(false);
  const latest = useRef({});
  latest.current = { paused, onCode, onClose, onRefused };

  useEffect(() => {
    let open = true;
    let stream = null;
    let timer = null;
    let lock = null;
    // When each code was last in the picture: two tickets can be in view together.
    const seen = new Map();
    const stop = () => {
      open = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      lock?.release().catch(() => {});
    };
    // A phone in a pocket must not keep its camera on.
    const hidden = () => { if (document.visibilityState === 'hidden') { stop(); latest.current.onClose(); } };

    async function start() {
      try {
        const [camera, reader] = await Promise.all([
          navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } }).then((value) => {
            stream = value;
            // The page can close while the browser still asks for permission.
            if (!open) value.getTracks().forEach((track) => track.stop());
            return value;
          }),
          openReader(),
        ]);
        if (!open) return;
        const video = videoRef.current;
        video.srcObject = camera;
        await video.play();
        if (!open) return;
        setReady(true);
        // A dark screen between two people costs a tap and a wait.
        navigator.wakeLock?.request('screen').then((value) => { lock = value; if (!open) value.release().catch(() => {}); }, () => {});
        const look = async () => {
          let codes = [];
          try { codes = await reader.detect(video); } catch (error) {
            // One frame that cannot be read is normal; no reader at all is not.
            if (error?.noReader && open) { stop(); latest.current.onRefused(refusal(error)); }
          }
          if (!open) return;
          const now = Date.now();
          const texts = codes.map(({ rawValue }) => rawValue.trim()).filter(Boolean);
          const read = (text) => now - seen.get(text) < SAME_CODE_MS;
          // A second new ticket in the picture waits for the next frame.
          const next = texts.find((text) => !read(text));
          texts.filter(read).forEach((text) => seen.set(text, now));
          if (next && !latest.current.paused) {
            seen.set(next, now);
            navigator.vibrate?.(60);
            latest.current.onCode(next);
          }
          timer = setTimeout(look, FRAME_MS);
        };
        look();
      } catch (error) {
        const wasOpen = open;
        stop();
        if (wasOpen) latest.current.onRefused(refusal(error));
      }
    }
    start();
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); stop(); };
  }, []);

  return <div className="space-y-sm">
    <video ref={videoRef} muted playsInline aria-label="Camera picture" className="aspect-video w-full rounded-admin bg-admin-ink object-cover" />
    <p role="status" className="text-admin-sm text-admin-ink-secondary">{busy ? 'Checking the ticket…' : ready ? 'Hold the QR code in front of the camera.' : 'Opening the camera…'}</p>
    <button type="button" className={secondaryButtonClass} onClick={onClose}>Close the camera and type</button>
  </div>;
}
