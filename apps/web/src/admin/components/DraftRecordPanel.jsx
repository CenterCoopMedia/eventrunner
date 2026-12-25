// The side panel of a record that saves to a private draft and then
// publishes (organizations, updates, timeline entries): the state and the
// unsaved mark in the head, Save and Publish in the footer with the result
// beside them, and the question before unsaved edits are left behind.
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import BusyLabel from '../../components/BusyLabel.jsx';
import { NewTabNote } from '../../components/ExternalLink.jsx';
import { EditorActionFeedback } from './ActionFeedback.jsx';
import SidePanel from './SidePanel.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from './UnsavedChanges.jsx';
import { RecordState } from './adminChrome.jsx';
import { linkButtonClass, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';

/** The heading of a part of the panel under the fields. */
export const panelSectionTitleClass = 'font-admin-ui text-admin-lg font-bold text-admin-ink';

/**
 * @param {{
 *   title: string,
 *   state: { id: string, label: string }|null,
 *   viewTo?: string|null,
 *   previewTo?: string|null,
 *   formId: string,
 *   unsaved: boolean,
 *   action: 'draft'|'publish'|'delete'|null,
 *   saving: boolean,
 *   status: string,
 *   error: object|null,
 *   errorTitle?: string,
 *   leaveGuard: ReturnType<typeof import('../useUnsavedNavigation.js').useUnsavedNavigation>,
 *   onPublish: () => void,
 *   onClose: () => void,
 *   holdKey?: string|null,
 *   children: import('react').ReactNode,
 * }} props
 */
export default function DraftRecordPanel({
  title, state, viewTo = null, previewTo = null, formId, unsaved, action, saving, status, error, errorTitle,
  leaveGuard, onPublish, onClose, holdKey = null, children,
}) {
  return (
    <SidePanel
      title={title}
      busy={action !== null}
      onClose={onClose}
      holdKey={holdKey}
      status={(
        <span className="flex flex-wrap items-center gap-xs">
          <RecordState state={state} />
          {unsaved ? <UnsavedEditBadge /> : null}
          {viewTo ? (
            <Link to={viewTo} target="_blank" rel="noreferrer" className={linkButtonClass}>
              View page
              <NewTabNote />
            </Link>
          ) : null}
          {previewTo ? (
            <Link to={previewTo} target="_blank" rel="noreferrer" className={linkButtonClass}>
              Preview draft
              <NewTabNote />
            </Link>
          ) : null}
        </span>
      )}
      footer={(
        <>
          {status || error
            ? <EditorActionFeedback unsaved={unsaved} status={status} error={error} errorTitle={errorTitle} />
            : <span className="text-admin-sm text-admin-ink-secondary">Save keeps a private draft. Publish makes it the live version.</span>}
          <span className="ms-auto flex gap-xs self-end">
            <button type="submit" form={formId} className={secondaryButtonClass} disabled={saving} aria-busy={action === 'draft' || undefined}>
              <BusyLabel busy={action === 'draft'} pending="Saving draft…">Save</BusyLabel>
            </button>
            <button type="button" className={primaryButtonClass} disabled={saving} aria-busy={action === 'publish' || undefined} onClick={onPublish}>
              <BusyLabel busy={action === 'publish'} pending="Publishing draft…">Publish</BusyLabel>
            </button>
          </span>
        </>
      )}
    >
      {children}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </SidePanel>
  );
}
