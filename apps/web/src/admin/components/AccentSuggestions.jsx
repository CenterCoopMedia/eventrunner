// "Suggest accents from the home page image" (#1736): offers colors of the
// saved home page image as the accent. A pick changes only the Branding
// draft, and the first choice puts the old accent back. The draft reaches
// the site only through Branding's own Publish.
import { useRef, useState } from 'react';
import { resolveThemePalettes } from 'shared/theme';
import { isDrawable } from '../../contexts/ContentContext.jsx';
import { bundledDemoAssetUrl } from '../../lib/bundledAssets.js';
import { imageBlockSources } from '../../lib/mediaSource.js';
import { safeImageSrc } from '../../lib/safeImageSrc.js';
import { imageColors, readImagePixels, suggestAccents } from '../accentSuggestions.js';
import { byStoredOrder } from '../reorder.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import PictureChoice from './PictureChoice.jsx';
import { secondaryButtonClass } from './formControls.jsx';

const KEEP = 'keep';

/** The home page image as the page draws it, saved draft first. */
function homeImageSrc(rows) {
  const image = byStoredOrder(rows.filter((row) => row.current?.section === 'hero'))
    .find((row) => row.current.blockType === 'image' && isDrawable(row.current));
  const url = image?.current.url;
  return url ? safeImageSrc(bundledDemoAssetUrl(url) ?? imageBlockSources(url).src) : null;
}

const fill = (rgb) => ({ fill: `rgb(${rgb.join(' ')})` });

/** A small page in each mode: the accent on that mode's page background. */
function AccentPicture({ palettes }) {
  return (
    <svg viewBox="0 0 64 40" className="admin-picture-choice__picture" aria-hidden="true" focusable="false">
      {['light', 'dark'].map((mode, index) => (
        <g key={mode} transform={`translate(${index * 32} 0)`}>
          <rect width="32" height="40" style={fill(palettes[mode].surface)} />
          <rect x="5" y="7" width="22" height="4" rx="1" style={fill(palettes[mode].accent)} />
          <rect x="5" y="15" width="18" height="2" rx="1" style={fill(palettes[mode].ink)} />
          <rect x="5" y="20" width="14" height="2" rx="1" style={fill(palettes[mode].ink)} />
          <rect x="5" y="27" width="13" height="7" rx="1.5" style={fill(palettes[mode].accent)} />
        </g>
      ))}
    </svg>
  );
}

/**
 * @param {{ theme: object, rows: object[], ready: boolean,
 *   accents: { light: string, dark: string },
 *   onPick: (accents: { light: string, dark: string }) => void }} props
 *   theme is the draft, accents are its accent fields as typed (blank: the
 *   style's own)
 */
export default function AccentSuggestions({ theme, rows, ready, accents, onPick }) {
  const [reading, setReading] = useState(false);
  // What the last read found: { src, colors, before }, or { src, failed }.
  const [found, setFound] = useState(null);
  const latest = useRef(0);
  const src = homeImageSrc(rows);
  // A new image makes the old image's colors wrong, so they go away.
  const shown = found?.src === src ? found : null;

  async function suggest() {
    const request = latest.current + 1;
    latest.current = request;
    setReading(true);
    let result;
    try {
      result = { src, colors: imageColors(await readImagePixels(src)), before: accents };
    } catch {
      result = { src, failed: true };
    }
    if (latest.current !== request) return;
    setFound(result);
    setReading(false);
  }

  const palettesWith = (accent) => resolveThemePalettes({
    ...theme,
    tokens: {
      light: { ...theme.tokens?.light, accent: accent.light || undefined },
      dark: { ...theme.tokens?.dark, accent: accent.dark || undefined },
    },
  });
  const same = (a, b) => a.light === b.light && a.dark === b.dark;

  let choices = [];
  if (shown?.colors) {
    choices = suggestAccents(shown.colors, resolveThemePalettes(theme)).map((accent) => ({
      value: accent.name, name: accent.name, accent, summary: `Light mode ${accent.light}, dark mode ${accent.dark}.`,
    }));
  }
  const options = choices.length === 0 ? [] : [
    { value: KEEP, name: 'The accent you had', accent: shown.before, summary: 'Keeps this accent, or puts it back.' },
    ...choices,
  ].map((choice) => ({ ...choice, picture: <AccentPicture palettes={palettesWith(choice.accent)} /> }));

  return (
    <div className="flex flex-col gap-xs">
      <div>
        <button type="button" className={secondaryButtonClass} disabled={!src || reading}
          aria-expanded={shown ? 'true' : 'false'} aria-controls="accent-suggestions"
          onClick={shown ? () => setFound(null) : suggest}>
          <BusyLabel busy={reading} pending="Reading the image…">
            {shown ? 'Hide the suggested accents' : 'Suggest accents from the home page image'}
          </BusyLabel>
        </button>
      </div>
      {ready && !src ? <p className="text-admin-sm">Your home page has no image yet. Add one in Identity to get suggestions.</p> : null}
      <div id="accent-suggestions" className="flex flex-col gap-xs">
        <div aria-live="polite">
          {shown?.failed ? <p className="text-admin-sm">The colors of this image cannot be read. Upload the image to your media library and try again.</p> : null}
          {shown?.colors && choices.length === 0 ? <p className="text-admin-sm">This image has no clear colors to suggest.</p> : null}
          {choices.length > 0 ? (
            <p className="text-admin-sm">
              A color is made darker or lighter where needed, so it passes the contrast check on your page background. Your site changes only when you publish.
            </p>
          ) : null}
        </div>
        {choices.length > 0 ? (
          <PictureChoice legend="Suggested accents" choices={options}
            value={options.find((option) => same(option.accent, accents))?.value ?? ''}
            onChange={(value) => {
              const { light, dark } = options.find((option) => option.value === value).accent;
              onPick({ light, dark });
            }} />
        ) : null}
      </div>
    </div>
  );
}
