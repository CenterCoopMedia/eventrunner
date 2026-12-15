
// The hero's scroll cue (#2055): a plain link to what follows the hero. It
// scrolls only when the reader follows it, and the browser does the
// scrolling.
export default function ScrollCue({ target, label = 'Continue to the page' }) {
  if (!target) return null;
  return (
    <a href={`#${target}`} className="scroll-cue no-print mt-lg text-caption text-text-secondary">
      <span>{label}</span>
      <span className="scroll-cue__mark" aria-hidden="true">↓</span>
    </a>
  );
}
