import { Link } from 'react-router';
import useMenu from '../useMenu.js';
import { setupPath } from './steps.js';

/** The step's place, which opens the list on phones. A move to another step mounts a closed one. */
function StepFold({ label, children }) {
  const { open, toggle, triggerRef, onKeyDown } = useMenu();
  return (
    <div onKeyDown={onKeyDown}>
      <button type="button" className="button menu-toggle" ref={triggerRef} aria-expanded={open} onClick={toggle}>{label}</button>
      {open ? children : null}
    </div>
  );
}

/** One navigation list: beside the step on wide screens, folded above it on phones. */
export default function StepList({ wide, steps, chosen, step, progress, open, ownersNeeded, reason, orgId, appId, onGo, disabled }) {
  const isDone = (id) => id === 'team' ? ownersNeeded === 0 : progress[id];
  const done = steps.filter((s) => isDone(s.id)).length;
  const list = (
    <>
      <p className="muted" id="step-progress">{chosen ? `${done} of ${steps.length} steps done` : 'Your answer sets the steps.'}</p>
      <ol className="steps" aria-describedby="step-progress">
        {steps.map((s, i) => {
          const current = s.id === step.id;
          const available = open.includes(s.id);
          const body = (
            <>
              <span className="step-number" aria-hidden="true">{available && isDone(s.id) ? '✓' : i + 1}</span>
              <span className="step-text">
                <span>{s.title}</span>
                <span className="step-state">{!available ? 'Not started' : isDone(s.id) ? 'Done' : 'To do'}</span>
                {!available && reason ? <span className="step-reason">{reason}</span> : null}
              </span>
            </>
          );
          if (!available) {
            return (
              <li key={s.id}>
                <span className="step-locked">
                  {body}
                </span>
              </li>
            );
          }
          return (
            <li key={s.id} className={current ? 'current' : undefined}>
              <Link
                to={setupPath(orgId, appId, s)}
                aria-current={current ? 'step' : undefined}
                aria-disabled={disabled || undefined}
                onClick={(e) => onGo(e, s)}
              >
                {body}
              </Link>
            </li>
          );
        })}
      </ol>
    </>
  );
  return (
    <nav aria-label="Setup steps" className="step-nav">
      {wide ? list : (
        <StepFold key={step.id} label={`Step ${steps.indexOf(step) + 1}${chosen ? ` of ${steps.length}: Show all steps` : ': Show the first steps'}`}>
          {list}
        </StepFold>
      )}
    </nav>
  );
}
