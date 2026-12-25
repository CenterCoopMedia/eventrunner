import { plannerError } from '../plannerErrors.js';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import '../plannerFields.css';
// Organization representatives in the organization editor (issue #334).
//
//   Edit waiting for review  what a representative sent, beside the text
//                            in the draft now. Apply writes it into the
//                            draft (staff then publish as usual); discard
//                            removes it.
//   Representatives          the accounts that may edit this organization's
//                            profile. Add one by its sign-in address, or
//                            remove one. An address that has not signed in
//                            yet waits in the same list (issue #1780), with
//                            a link for staff to send.
//
// Both call the staff-tier organizationRepresentatives endpoint
// (functions/src/cms/organizationRepresentatives.cjs), which writes the
// admin log row. The editor renders this outside its own form, so the
// address field here never submits the organization.
import { useId, useRef, useState } from 'react';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { copyTextToClipboard } from '../../lib/clipboard.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { toMillis } from '../publishRunWords.js';
import {
  DestructiveConfirm,
  Notice,
  Panel,
  TextField,
  primaryButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

const ENDPOINT = 'organizationRepresentatives';

/** The editor's words for the fields a representative may change. */
export const REPRESENTATIVE_FIELD_LABELS = Object.freeze({
  description: 'Description',
  bio: 'About',
  url: 'Website',
});


function dateOf(value) {
  const date = value instanceof Date ? value : typeof value?.toDate === 'function' ? value.toDate() : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : null;
}

function shown(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function FieldText({ value, empty }) {
  const text = shown(value);
  return text
    ? <span className="whitespace-pre-line wrap-anywhere text-admin-ink">{text}</span>
    : <span className="text-admin-ink-secondary">{empty}</span>;
}

function EditReview({ organizationId, request, current, draftSavedAt, isUnsaved, onApplied, onResult }) {
  const call = useAdminApi();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const fields = Object.keys(request.fields ?? {}).filter((field) => field in REPRESENTATIVE_FIELD_LABELS);
  const unsaved = fields.filter((field) => isUnsaved(field)).map((field) => REPRESENTATIVE_FIELD_LABELS[field]);
  const sender = request.submittedByEmail || 'a representative';
  const sentAt = dateOf(request.submittedAt);
  // What this page shows, as stamps (#1790): the server acts only on this
  // edit and this draft, so a newer edit or save is reviewed first.
  const reviewed = { submittedAt: toMillis(request.submittedAt), draftSavedAt: draftSavedAt ?? null };

  async function apply(overwrite = false) {
    if (busy || unsaved.length > 0) return;
    setBusy('apply');
    setError(null);
    try {
      const result = await call(ENDPOINT, { action: 'apply', organizationId, reviewed, ...(overwrite ? { overwrite: true } : {}) }, { alreadyDone: 'unconfirmed' });
      // What the server wrote, not this page's copy of the edit: a retried
      // apply reads the queue again and can write a newer edit.
      const applied = result?.applied && typeof result.applied === 'object' ? result.applied : {};
      onApplied(Object.fromEntries(
        Object.entries(applied).filter(([field]) => field in REPRESENTATIVE_FIELD_LABELS),
      ));
      onResult({ tone: 'ok', message: 'Edit applied to the draft. Publish to show it on the site.' });
    } catch (err) {
      setError(plannerError(err));
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy('discard');
    setError(null);
    try {
      await call(ENDPOINT, { action: 'discard', organizationId, reviewed: { submittedAt: reviewed.submittedAt } }, { alreadyDone: 'unconfirmed' });
      onResult({ tone: 'ok', message: 'Edit discarded. The organization did not change.' });
    } catch (err) {
      setError(plannerError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div role="region" aria-label="Edit waiting for review">
      <Panel
        title="Edit waiting for review"
        description={`From ${sender}${sentAt ? `, ${sentAt}` : ''}. Apply copies it into the draft. It reaches the site when you publish.`}
      >
        <dl className="flex flex-col gap-sm">
          {fields.map((field) => (
            <div key={field} className="planner-fields grid gap-2xs border-b-admin-hairline border-admin-rule-hairline pb-sm last:border-b-0 sm:grid-cols-[8rem_1fr_1fr]">
              <dt className="text-admin-sm font-semibold text-admin-ink">{REPRESENTATIVE_FIELD_LABELS[field]}</dt>
              <dd className="text-admin-sm">
                <span className="block text-admin-xs text-admin-ink-secondary">In the draft now</span>
                <FieldText value={current?.[field]} empty="Empty" />
              </dd>
              <dd className="text-admin-sm">
                <span className="block text-admin-xs text-admin-ink-secondary">Proposed</span>
                <FieldText value={request.fields[field]} empty="Empty. Apply clears the field." />
              </dd>
            </div>
          ))}
        </dl>
        {unsaved.length > 0 ? (
          <p className="mt-sm text-admin-sm text-admin-state-caution">
            Save or undo your changes to {unsaved.join(' and ')} first.
          </p>
        ) : null}
        {error ? (
          <div className="mt-sm">
            <Notice tone="error" message={error.message} />
            {error.code === 'staff-changed' ? (
              <button
                type="button"
                className={`${secondaryButtonClass} mt-xs`}
                onClick={() => apply(true)}
                aria-busy={busy === 'apply' || undefined}
              >
                Apply and replace staff text
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="mt-sm flex flex-wrap items-center gap-xs">
          <button
            type="button"
            className={primaryButtonClass}
            onClick={() => apply(false)}
            disabled={unsaved.length > 0}
            aria-busy={busy === 'apply' || undefined}
          >
            <BusyLabel busy={busy === 'apply'} pending="Applying the edit…">Apply to draft</BusyLabel>
          </button>
          <DestructiveConfirm
            trigger="Discard this edit"
            title={`Discard the edit from ${sender}`}
            confirmLabel="Discard this edit"
            busyLabel="Discarding the edit…"
            busy={busy === 'discard'}
            consequence="The edit is removed and the organization does not change. The representative keeps access and can send a new edit."
            permanence="This cannot be undone."
            onConfirm={discard}
          />
        </div>
      </Panel>
    </div>
  );
}

/** Where a representative signs in; their access starts on this page. */
function signInLink() {
  return new URL(`${import.meta.env.BASE_URL}profile/organization`, window.location.origin).href;
}

function RepresentativeList({ organizationId, grants, request, onResult }) {
  const call = useAdminApi();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(null);
  const [fieldError, setFieldError] = useState(null);
  const [error, setError] = useState(null);
  const formId = useId();
  // Each refused add moves focus to the address field (issue #2020).
  const [refusedAdd, setRefusedAdd] = useState(0);
  const formRef = useRef(null);
  useFocusFirstError(formRef, refusedAdd);
  const refuse = (message) => {
    setFieldError(message);
    setRefusedAdd((count) => count + 1);
  };

  async function add(event) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (!address) {
      refuse('Enter the address the person signs in with.');
      return;
    }
    setBusy('add');
    setFieldError(null);
    setError(null);
    try {
      const result = await call(ENDPOINT, { action: 'grant', organizationId, email: address }, { alreadyDone: 'unconfirmed' });
      setEmail('');
      const words = result?.waiting === true
        ? ['This address already waits for sign-in.', 'Representative added. Their access starts when they sign in with the sign-in link. Copy it from the list and send it to them.']
        : ['This account already represents this organization.', 'Representative added. They can edit this organization from their profile.'];
      onResult({
        tone: 'ok',
        message: words[result?.changed === false ? 0 : 1],
        where: 'representatives',
      });
    } catch (err) {
      const segment = err?.fieldErrors?.find((entry) => entry.field === 'email');
      if (segment) refuse(segment.message);
      else setError(plannerError(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(grant) {
    setBusy(grant.id);
    setError(null);
    try {
      await call(ENDPOINT, { action: 'revoke', uid: grant.uid ?? grant.id }, { alreadyDone: 'unconfirmed' });
      onResult({
        tone: 'ok',
        message: grant.waiting
          ? `${grant.email} no longer waits for access to this organization.`
          : `${grant.email ?? 'The account'} can no longer edit this organization.`,
        where: 'representatives',
      });
    } catch (err) {
      setError(plannerError(err));
    } finally {
      setBusy(null);
    }
  }

  async function copyLink(grant) {
    const link = signInLink();
    const copied = await copyTextToClipboard(link);
    onResult({
      tone: copied ? 'ok' : 'caution',
      message: copied
        ? `Sign-in link copied. Send it to ${grant.email}.`
        : `The link was not copied. Select and copy it here: ${link}`,
      where: 'representatives',
    });
  }

  return (
    <>
      {error ? <Notice tone="error" message={error.message} /> : null}
      {grants.length === 0 ? (
        <p className="text-admin-sm text-admin-ink-secondary">No representatives yet.</p>
      ) : (
        <ul className="flex flex-col">
          {grants.map((grant) => (
            <li key={grant.id} className="flex flex-wrap items-center justify-between gap-xs border-b-admin-hairline border-admin-rule-hairline py-xs last:border-b-0">
              <span className="min-w-0">
                <span className="block wrap-anywhere font-admin-data text-admin-sm text-admin-ink">{grant.email ?? 'Unnamed representative'}</span>
                {grant.waiting ? (
                  <span className="block text-admin-sm text-admin-ink-secondary">
                    Waiting for sign-in{dateOf(grant.grantedAt) ? ` since ${dateOf(grant.grantedAt)}` : ''}
                  </span>
                ) : null}
              </span>
              {grant.waiting ? (
                <button
                  type="button"
                  className={`${secondaryButtonClass} ml-auto`}
                  onClick={() => copyLink(grant)}
                  aria-label={`Copy sign-in link for ${grant.email}`}
                >
                  Copy sign-in link
                </button>
              ) : null}
              <DestructiveConfirm
                trigger={`Remove ${grant.email ?? 'Unnamed representative'}`}
                triggerIcon="remove"
                confirmLabel="Remove access"
                busyLabel="Removing access…"
                busy={busy === grant.id}
                consequence={grant.waiting ? 'This person gets no access when they sign in. The organization’s page does not change.' : `This account can no longer edit this organization.${
                  request?.submittedByUid === (grant.uid ?? grant.id) ? ' Their edit waiting for review is discarded.' : ''
                } The organization's page does not change.`}
                onConfirm={() => remove(grant)}
              />
            </li>
          ))}
        </ul>
      )}
      <form ref={formRef} id={formId} className="mt-sm flex flex-wrap items-end gap-xs" onSubmit={add} noValidate>
        <div className="min-w-[16rem] flex-1">
          <TextField
            label="Account address"
            hint="The address they sign in with. If they have not signed in yet, their access starts when they do."
            type="email"
            autoComplete="off"
            value={email}
            onChange={(value) => { setEmail(value); setFieldError(null); }}
            error={fieldError}
          />
        </div>
        <button type="submit" className={secondaryButtonClass} aria-busy={busy === 'add' || undefined}>
          <BusyLabel busy={busy === 'add'} pending="Adding the representative…">Add representative</BusyLabel>
        </button>
      </form>
    </>
  );
}

/**
 * @param {{ organizationId: string, current: object|null, grants: object[], request: object|null,
 *           listenerError: unknown, listenerReady?: boolean, listenerServerRead?: number, listenerStale?: boolean, isUnsaved: (field: string) => boolean,
 *           onApplied: (fields: object) => void }} props
 */
export default function OrganizationRepresentatives({
  organizationId, current, draftSavedAt = null, grants, request, listenerError, listenerReady = false, listenerServerRead, listenerStale, isUnsaved, onApplied,
}) {
  // A failed refresh with the list on screen is reported, not shown, unless
  // it may miss the organizer's own change.
  const listenerFailed = useListenerFailureReport('representatives-listener', { error: listenerError, hasRows: listenerReady, lastServerRead: listenerServerRead, stale: listenerStale });
  const { showToast } = useToast();
  const [result, setResult] = useState(null);

  const report = (next) => {
    setResult(next);
    showToast(next.message, { announce: false });
  };

  return (
    <div className="flex flex-col gap-md">
      {listenerFailed ? (
        <Notice
          tone="caution"
          message={listenerFailed === 'behind'
            ? `${CATCH_UP_MESSAGE} Reconnecting to the list…`
            : 'The representative list did not refresh. Reconnecting…'}
        />
      ) : null}
      {result && result.where !== 'representatives' ? <Notice tone={result.tone} message={result.message} /> : null}
      {request ? (
        <EditReview
          organizationId={organizationId}
          request={request}
          current={current}
          draftSavedAt={draftSavedAt}
          isUnsaved={isUnsaved}
          onApplied={onApplied}
          onResult={report}
        />
      ) : null}
      <div role="region" aria-label="Representatives">
        <Panel
          title="Representatives"
          description="Representatives can suggest changes to the organization’s description and website. You review each change before publishing."
        >
          {result && result.where === 'representatives' ? (
            <div className="mb-sm"><Notice tone={result.tone} message={result.message} /></div>
          ) : null}
          <RepresentativeList organizationId={organizationId} grants={grants} request={request} onResult={report} />
        </Panel>
      </div>
    </div>
  );
}
