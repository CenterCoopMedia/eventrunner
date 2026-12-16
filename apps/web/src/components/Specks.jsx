// Drifting specks behind the hero (#2055), drawn only for a lively site.
// Their places are fixed numbers, so every render and the server agree.
// siteStyle.css drifts them inside the motion preference and pauses them
// when the layer is off screen (siteMotion marks it) or the tab is hidden.
const SPECKS = Array.from({ length: 18 }, (_, i) => ({
  x: (i * 37) % 100,
  y: (i * 61 + 13) % 100,
  size: 2 + ((i * 7) % 4),
  opacity: 0.15 + ((i * 11) % 4) * 0.08,
  dx: ((i % 5) - 2) * 8,
  dy: -12 - ((i * 3) % 4) * 6,
}));

export default function Specks() {
  return (
    <div className="site-specks" data-specks="" aria-hidden="true">
      {SPECKS.map((speck, i) => (
        <span
          key={i}
          className="site-specks__speck"
          style={{
            '--speck-x': `${speck.x}%`,
            '--speck-y': `${speck.y}%`,
            '--speck-size': `${speck.size}px`,
            '--speck-opacity': speck.opacity,
            '--speck-dx': `${speck.dx}px`,
            '--speck-dy': `${speck.dy}px`,
            '--speck-index': i,
          }}
        />
      ))}
    </div>
  );
}
