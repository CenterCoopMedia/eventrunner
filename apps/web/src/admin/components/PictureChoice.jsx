// A fixed set of choices, each a radio drawn as a wireframe picture with a
// short name and a one-line summary: a section's layout (SectionLayoutChoice)
// and the home hero's layout (Branding).
import { useId } from 'react';
import './pictureChoice.css';

/**
 * A wireframe on a 64 by 40 page. Each shape is [x, y, width, height]:
 * bars 3 high are text, taller boxes are pictures. A fifth entry draws the
 * shape another way: 'outline' (a ruled box), 'round' (a rounded ruled
 * box), 'faint' (a light fill) or 'dot' (a circle at x, y of radius width).
 */
export function ChoicePicture({ shapes }) {
  return (
    <svg viewBox="0 0 64 40" className="admin-picture-choice__picture" aria-hidden="true" focusable="false">
      <rect x="0.5" y="0.5" width="63" height="39" rx="2" className="admin-picture-choice__sheet" />
      <g className="admin-picture-choice__ink">
        {shapes.map(([x, y, w, h = 3, kind]) => (kind === 'dot'
          ? <circle key={`${x}-${y}-${w}`} cx={x} cy={y} r={w} />
          : <rect key={`${x}-${y}-${w}`} x={x} y={y} width={w} height={h} rx={kind === 'round' ? 3 : h > 3 ? 1 : 1.5} className={kind === 'outline' || kind === 'round' ? 'admin-picture-choice__outline' : kind === 'faint' ? 'admin-picture-choice__faint' : undefined} />))}
      </g>
    </svg>
  );
}

/**
 * @param {{ legend: string, value: string, onChange: (value: string) => void,
 *   choices: { value: string, name: string, summary: string, shapes?: number[][], picture?: React.ReactNode }[],
 *   columns?: number, disabled?: boolean }} props `picture` is drawn larger, in place of `shapes`
 */
export default function PictureChoice({ legend, value, onChange, choices, columns = 3, disabled = false }) {
  const name = useId();
  return (
    <div className="admin-picture-choice" style={{ '--picture-choice-columns': columns }}>
      <fieldset className="admin-picture-choice__choices" disabled={disabled}>
        <legend className="admin-picture-choice__legend">{legend}</legend>
        {choices.map((choice) => {
          const inputId = `${name}-${choice.value}`;
          return (
            <label key={choice.value} htmlFor={inputId} className="admin-picture-choice__option" data-large={choice.picture ? true : undefined} data-selected={choice.value === value || undefined}>
              {choice.picture ?? <ChoicePicture shapes={choice.shapes} />}
              <span className="admin-picture-choice__head">
                <input
                  data-help-skip="Each option shows a picture of the layout and a one-line description."
                  id={inputId}
                  type="radio"
                  name={name}
                  value={choice.value}
                  checked={choice.value === value}
                  aria-labelledby={`${inputId}-name`}
                  aria-describedby={`${inputId}-summary`}
                  onChange={() => onChange(choice.value)}
                />
                <span id={`${inputId}-name`} className="admin-picture-choice__name">{choice.name}</span>
              </span>
              <span id={`${inputId}-summary`} className="admin-picture-choice__summary">{choice.summary}</span>
            </label>
          );
        })}
      </fieldset>
    </div>
  );
}
