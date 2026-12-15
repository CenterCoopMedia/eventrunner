
// The hero's scroll cue (#2055): a plain link to what follows the hero. It
// scrolls only when the reader follows it, and the browser does the
// scrolling.
export default function ScrollCue({ target, label = 'Read on' }) {
  if (!target) return null;
  return (
    <a href={`#${target}`} className="scroll-cue no-print mt-lg inline-flex items-center gap-2xs text-caption text-text-secondary">
      <span>{label}</span>
      <span className="scroll-cue__mark inline-block" aria-hidden="true">↓</span>
    </a>
  );
}
