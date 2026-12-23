// The room's shared chrome: the title band, the state vocabulary, and the
// two stated states (docs/plans/2026-08-27-admin-identity-story.md, moments
// 1 and 2, as amended by docs/plans/2026-09-10-admin-editorial-desk.md).
//
// THE PAGE HEADER (docs/interface-guidelines.md, The admin surface). The
// breadcrumb, then the title with the page's actions at the end of its row,
// then one status line: the state badge, a count or record fact, and the
// page's sentence. It sits on the canvas, ruled below, and holds the top of
// the viewport when it leaves at least half the viewport for work. Nothing
// stacks over the title but the breadcrumb, which names where the page is,
// not what it is. Editor feedback has its own full-width row, outside the
// controls, so its text never sets the toolbar width.
//
// THE STATE VOCABULARY. Every record in the admin is one of exactly three
// things, said in exactly these words wherever a state renders: `Draft`,
// `Live`, and `Live with unpublished changes`. One term per flow (§8.5). The
// state is always a word — set in a badge whose tinted ground and ink agree
// with the word, and never colour alone (§8.1).
import { Children, Fragment, createContext, isValidElement, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { HIDDEN_WORD, RECORD_STATE_IDS, RECORD_STATE_WORDS } from '../recordState.js';
import LoadingStatus from '../../components/LoadingStatus.jsx';
import ActionMenu from './ActionMenu.jsx';
import useLoadingStage from '../../lib/useLoadingStage.js';
import { observeSize } from '../../lib/observeSize.js';
import { focusAsDestination } from '../../lib/scrollToTop.js';
import useAdminHeaderPadding from './useAdminHeaderPadding.js';
import { useCommandRecent } from '../commandMenuRecents.js';
import { Notice, linkButtonClass, secondaryButtonClass } from './formControls.jsx';
import './adminLoading.css';
import './actionFeedback.css';

export { RECORD_STATE_IDS, RECORD_STATE_WORDS };

/**
 * A badge's ink and ground per tone. Each tone always carries its own
 * words: a badge with no word is a dot, and dots are banned.
 */
export const BADGE_TONES = Object.freeze({
  ok: 'bg-admin-ground-ok text-admin-state-ok',
  draft: 'bg-admin-ground-proof text-admin-state-draft',
  caution: 'bg-admin-ground-proof text-admin-state-caution',
  error: 'bg-admin-ground-alarm text-admin-state-error',
  info: 'bg-admin-ground-info text-admin-state-info',
  neutral: 'bg-admin-ground-soft text-admin-ink-secondary',
  dead: 'bg-admin-ground-soft text-admin-ink-disabled',
});

/** State id → the tone that carries it. The word is always present too. */
const STATE_TONE = Object.freeze({
  live: 'ok',
  dirty: 'draft',
  draft: 'draft',
  dead: 'dead',
  unknown: 'neutral',
});

/**
 * A word on a tinted ground: a state, a verdict, a standing fact. The
 * smallest radius in the room and never a pill.
 *
 * @param {{ tone?: keyof typeof BADGE_TONES, children: React.ReactNode }} props
 */
export function StatusBadge({ tone = 'neutral', className = '', children, ...rest }) {
  return (
    <span
      className={`admin-status-badge inline-flex items-center rounded-admin-small px-xs py-3xs text-admin-xs ${tone === 'ok' && rest['data-record-state'] === 'live' ? 'font-normal' : 'font-semibold'} leading-tight ${
        BADGE_TONES[tone] ?? BADGE_TONES.neutral
      } ${className}`}
      {...rest}
    >
      {children}
    </span>
  );
}

/**
 * One record's state, as a word in a badge.
 *
 * @param {{ state: { id: string, label: string } }} props
 */
export function RecordState({ state }) {
  if (!state) return null;
  return (
    <StatusBadge tone={state.id === 'live' && state.hidden ? 'neutral' : STATE_TONE[state.id] ?? 'neutral'} data-record-state={state.id}>
      {state.label}
    </StatusBadge>
  );
}

/**
 * A record's state in a list, where a badge marks only the exception. A
 * record that is on the site with nothing waiting shows `live`, by default
 * its word for a screen reader. A hidden draft says so in a second
 * badge.
 *
 * @param {{ state: { id: string, label: string, hidden?: boolean }, live?: React.ReactNode }} props
 */
export function RecordListState({ state, live = <span className="sr-only">{RECORD_STATE_WORDS.live}</span> }) {
  if (state.id === 'live' && !state.hidden) return live;
  return (
    <>
      <RecordState state={state} />
      {state.id === 'draft' && state.hidden ? <StatusBadge>{HIDDEN_WORD}</StatusBadge> : null}
    </>
  );
}

/**
 * The row classes moment 1 asks for: a record with unpublished changes sits
 * on the proof ground, and on a successful publish that tint resolves to the
 * base ground over 160ms on `opacity` alone (instantly under reduced
 * motion, which index.css states rather than shortens).
 *
 * The tint is the SECOND signal. `RecordState`'s word is the first, and it
 * is always rendered.
 *
 * @param {string} stateId
 * @param {boolean} [resolved] true once this row published in this session
 * @returns {string}
 */
export function proofRowClass(stateId, resolved = false) {
  if (stateId !== 'draft' && stateId !== 'dirty') return '';
  return resolved ? 'admin-proof-row admin-proof-row--resolved' : 'admin-proof-row';
}

/**
 * The room's own empty state: a dashed frame on the raised ground, one
 * plain sentence, and exactly one next action — set in admin ink, because a
 * client's preset never reaches this surface.
 *
 * @param {{ title: string, description?: string, action?: React.ReactNode }} props
 */
export function AdminEmptyState({ title, description, action = null }) {
  return (
    <div className="grid place-items-center gap-xs rounded-admin-panel border-admin-hairline border-dashed border-admin-rule-strong bg-admin-ground-raised px-md py-xl text-center">
      <h2 className="font-admin-ui text-admin-lg font-bold text-admin-ink">{title}</h2>
      {description ? (
        <p className="admin-prose w-full text-admin-sm text-admin-ink-secondary">{description}</p>
      ) : null}
      {action ? <div className="mt-2xs">{action}</div> : null}
    </div>
  );
}

/**
 * A failure, stated as one rather than as an empty box: the alarm frame,
 * what went wrong, and a way out. Try again shows where trying again can
 * help; the exit link always leads somewhere that works.
 *
 * @param {{ title: string, description?: string, onRetry?: () => void, retryLabel?: string, exit?: { to: string, label: string } }} props
 */
export function AdminErrorState({ title, description, onRetry, retryLabel = 'Try again', exit = { to: '/admin', label: 'Go to the overview' } }) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-sm gap-y-xs rounded-admin-panel border-admin-alarm border-admin-rule-alarm bg-admin-ground-alarm px-md py-lg">
      <svg aria-hidden="true" focusable="false" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" className="mt-3xs size-5 text-admin-state-error">
        <circle cx="10" cy="10" r="8" />
        <path d="M10 5v6m0 3h.01" />
      </svg>
      <div className="grid gap-xs">
        <h2 className="font-admin-ui text-admin-lg font-bold text-admin-ink">{title}</h2>
        {description ? <p className="text-admin-sm text-admin-ink">{description}</p> : null}
        <div className="mt-2xs flex flex-wrap items-center gap-sm">
          {onRetry ? <button type="button" className={secondaryButtonClass} onClick={onRetry}>{retryLabel}</button> : null}
          {exit ? <Link to={exit.to} className={linkButtonClass}>{exit.label}</Link> : null}
        </div>
      </div>
    </div>
  );
}

function LoadingRecoveryLink() {
  const { pathname, search, hash } = useLocation();
  return (
    <Link to={pathname + search + hash} target="_blank" rel="noopener noreferrer" className={linkButtonClass}>
      Try again in a new tab
    </Link>
  );
}

/**
 * The label states what is loading; the small ring shows that work is
 * pending. It is decorative, static under reduced motion, and unmounts
 * with the loading state (brief §2.2, asynchronous-work amendment).
 *
 * `rows` draws that many still, ruled rows under the label, where a list
 * will land, so the list arrives without moving what is below it.
 *
 * `hold` is what the page shows when the load finds nothing (its empty
 * state). It is laid out unseen under the label, so the loading block is
 * at least that tall and an empty result moves nothing below it.
 *
 * Try again restarts the stage, so its notice and button unmount. A press
 * from the keyboard moves the focus, with its ring, to the loading line that replaces them,
 * kept here rather than in the page's main region so a dialog keeps it. A
 * quiet state then shows that line, so the focus stays visible.
 *
 * @param {{ label: string, routeAttempt?: object, recover?: boolean, onRetry?: () => void, quiet?: boolean, rows?: number, hold?: React.ReactNode }} props
 */
export function AdminLoadingState({ label, routeAttempt, recover = false, onRetry, quiet = false, rows = 0, hold = null }) {
  const { stage, clock, restart } = useLoadingStage({ routeAttempt });
  const line = useRef(null);
  const moveFocus = useRef(false);
  const [retried, setRetried] = useState(false);
  useLayoutEffect(() => {
    if (!moveFocus.current || !line.current) return;
    moveFocus.current = false;
    focusAsDestination(line.current);
  });
  if ((recover || onRetry) && (stage === 'slow' || stage === 'prolonged')) {
    return (
      <Notice tone="caution" message="Loading is taking longer than usual. ">
        {onRetry ? (
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={(event) => {
              moveFocus.current = event.currentTarget.ownerDocument.activeElement === event.currentTarget;
              if (moveFocus.current) setRetried(true);
              restart();
              onRetry();
            }}
          >
            Try again
          </button>
        ) : (
          <LoadingRecoveryLink />
        )}
      </Notice>
    );
  }
  if (quiet && !retried) return null;
  const state = (
    <div ref={line} tabIndex={-1} className="admin-loading-state py-md text-admin-sm text-admin-ink-secondary">
      <LoadingStatus label={label} stage={stage} figure="ring" clock={clock} />
      {rows > 0 && !quiet ? (
        <div aria-hidden="true" className="admin-loading-rows">
          {Array.from({ length: rows }, (_, index) => <span key={index} />)}
        </div>
      ) : null}
    </div>
  );
  if (!hold) return state;
  return (
    <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
      <div aria-hidden="true" className="invisible">{hold}</div>
      {state}
    </div>
  );
}

/**
 * Pass as `identifiers` while the figure it will show is loading. The header
 * keeps the line, so the figure fills it in place instead of arriving as a
 * new line that pushes the page down.
 */
export const IDENTIFIERS_PENDING = '\u00a0';

/**
 * The breadcrumb the shell knows for the current page: the rail group, and
 * the section's list when a record is open (AdminLayout provides it).
 * @type {React.Context<{ label: string, to?: string }[]>}
 */
export const AdminCrumbContext = createContext([]);

/**
 * Keeps the room's bottom free for an editor's fixed phone bar: its measured
 * height goes to --admin-dock-height, which the room reserves on a phone, so
 * a bar that grows (a wrapped label, a status line) never covers the work.
 *
 * @param {boolean} active whether this header has a dock
 */
function useDockReserve(active) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dock = ref.current;
    if (!active || !dock) return undefined;
    const root = dock.ownerDocument.documentElement;
    const write = () => root.style.setProperty('--admin-dock-height', `${dock.offsetHeight}px`);
    write();
    const observer = observeSize(dock, write);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--admin-dock-height');
    };
  }, [active]);
  return ref;
}

/**
 * The page anatomy: breadcrumb, the title with the page's actions at the end
 * of its row, an optional status line, then the work. One filled action per
 * screen; the rest go in `more`, the ⋯ menu. An editor passes `feedback`,
 * and on a phone its actions and that feedback sit together in a bar fixed
 * to the bottom of the screen, so the result of a save shows where it was
 * pressed.
 *
 * @param {object} props
 * @param {string} props.title the section or record name
 * @param {string|null} [props.recentTitle] confirmed record title for Find work
 * @param {React.ReactNode} [props.state] the record's state badge
 * @param {React.ReactNode} [props.identifiers] a count or a record fact, in words
 * @param {React.ReactNode} [props.description] what this page does, one sentence under the header
 * @param {React.ReactNode} [props.help] older pages' help text, shown in the status line after the description
 * @param {React.ReactNode} [props.actions] the page's own controls
 * @param {{ label: string, onSelect?: () => void, to?: string, tone?: 'danger' }[]} [props.more] the ⋯ menu
 * @param {{ label: string, to?: string }[]} [props.breadcrumb] replaces the shell's breadcrumb
 * @param {React.ReactNode|null} [props.feedback] the editor status, outside the action toolbar
 * @param {'h1'|'h2'} [props.as] heading level, so heading order stays true
 */
export default function AdminPageHeader({
  title,
  recentTitle = null,
  state,
  identifiers,
  description,
  actions,
  more = [],
  breadcrumb,
  feedback,
  help,
  as: Heading = 'h1',
}) {
  const headerRef = useAdminHeaderPadding();
  const shellCrumbs = useContext(AdminCrumbContext);
  const crumbs = breadcrumb ?? (Heading === 'h1' ? shellCrumbs : []);
  const editor = feedback !== undefined;
  // The "?" icon is gone; its help text joins the status line so no text is lost.
  const sentences = [description, help !== description ? help : null].filter(Boolean);
  const dockRef = useDockReserve(editor);
  useCommandRecent(Heading === 'h1' ? recentTitle : null);
  const toolbar = actions || more.length > 0 ? (
    <div className="admin-job-line__actions flex items-center gap-xs">
      {actions}
      <ActionMenu label="More actions" items={more} />
    </div>
  ) : null;
  // An editor's last two actions (Save and Publish, the filled one last) go
  // in its phone bar, which then holds one row; any earlier ones and the ⋯
  // menu stay in the title row.
  const items = Children.toArray(isValidElement(actions) && actions.type === Fragment ? actions.props.children : actions);
  const lead = items.slice(0, -2);
  const leadBar = lead.length > 0 || more.length > 0 ? (
    <div className="admin-job-line__actions admin-job-line__lead flex items-center gap-xs">
      {lead}
      <ActionMenu label="More actions" items={more} />
    </div>
  ) : null;
  return (
    <header ref={headerRef} className="admin-job-line flex flex-col gap-2xs border-admin-rule-header border-b-admin-header bg-admin-ground">
      {crumbs.length > 0 ? (
        <nav aria-label="Breadcrumb" className="admin-crumbs text-admin-sm text-admin-ink-secondary">
          <ol className="flex flex-wrap items-center gap-2xs">
            {crumbs.map((crumb, index) => (
              <li key={`${crumb.label}-${index}`} className="flex items-center gap-2xs">
                {index > 0 ? <span aria-hidden="true">/</span> : null}
                {crumb.to ? <Link to={crumb.to} className="text-admin-ink-secondary underline-offset-2 hover:underline">{crumb.label}</Link> : crumb.label}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <div className={`admin-job-line__heading ${editor ? 'admin-job-line__heading--editor' : ''}`}>
        <div className="admin-job-line__title flex min-w-0 flex-col gap-2xs">
          <div className="flex min-w-0 items-center gap-xs">
            <Heading className="min-w-0 break-words font-admin-ui text-admin-title font-bold leading-tight text-admin-ink">
              {title}
            </Heading>
          </div>
        </div>
        {editor ? leadBar : null}
        {editor ? (
          <div ref={dockRef} className="admin-job-line__dock">
            {items.length > 0 ? <div className="admin-job-line__actions flex items-center gap-xs">{items.slice(-2)}</div> : null}
            {feedback ? (
              <div className="admin-job-feedback" role="region" aria-label="Editor action status">
                {feedback}
              </div>
            ) : null}
          </div>
        ) : toolbar}
      </div>
      {/* The status sentence follows the title row and runs the full width;
          a long address or identifier breaks anywhere rather than widen the page.
          Each sentence starts its own line, so the line count does not change
          when a loading identifier gives way to a shorter count. */}
      {state || identifiers || sentences.length > 0 ? (
        <div className="admin-job-line__status flex min-w-0 flex-wrap items-center gap-x-xs gap-y-2xs text-admin-sm text-admin-ink-secondary wrap-anywhere [&>*]:min-w-0">
          {state}
          {identifiers ? <span className="tabular-nums">{identifiers}</span> : null}
          {sentences.map((text, index) => <p key={index} className="m-0 basis-full text-pretty">{text}</p>)}
        </div>
      ) : null}
    </header>
  );
}
