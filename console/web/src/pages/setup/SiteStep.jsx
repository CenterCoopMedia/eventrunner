import { SITE_CHOICES } from '../../setup/steps.js';

/** The first question: what the client will run decides the steps that follow (ADR 0012). */
export default function SiteStep({ value, errors, onChange }) {
  const helpEmail = import.meta.env.VITE_CONSOLE_HELP_EMAIL;
  const error = errors['site.kind'];
  return (
    <div className="stack">
      <p className="lead">Your choice sets the questions that follow. You can change it until you accept the agreement.</p>
      <fieldset
        className="choices"
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? 'f-site-kind-error' : undefined}
      >
        <legend>This site is for</legend>
        {SITE_CHOICES.map((choice, index) => (
          <label key={choice.value} className="choice">
            <input
              type="radio"
              name="site-kind"
              id={index === 0 ? 'f-site-kind' : undefined}
              value={choice.value}
              checked={value.kind === choice.value}
              onChange={() => onChange({ kind: choice.value })}
            />
            <span><strong>{choice.label}</strong>: {choice.help}</span>
          </label>
        ))}
      </fieldset>
      {error ? <p id="f-site-kind-error" className="field-error">{error}</p> : null}
      <p className="muted">A conference always has its own site. If you run both, choose one now and {helpEmail ? <>email <a href={`mailto:${helpEmail}`}>{helpEmail}</a></> : 'ask us'} for another signup link for the other.</p>
    </div>
  );
}
