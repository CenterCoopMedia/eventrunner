import { useEffect, useId, useRef, useState } from 'react';
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import { Link, useLocation } from 'react-router';
import { heldBlockTypes, sectionBlockTypes, sectionHasRoom } from 'shared/pageEditing';
import { useAdminApi } from '../adminApi.js';
import { BLOCK_TYPE_IDS } from 'shared/blockTypes';
import { fragmentId } from '../../components/ScrollReset.jsx';
import { pageSectionPath, unplacedBlockAnchor } from '../../lib/adminPaths.js';
import { contentBlockTitle } from '../contentDoc.js';
import { RECORD_STATE_WORDS } from '../recordState.js';
import { useAdminContent } from '../useAdminContent.js';
import { recordSeen } from '../recordSeen.js';
import { RecordState, StatusBadge } from './adminChrome.jsx';
import { DestructiveConfirm, Notice, Panel, SelectField, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';

const recoveryCopy = {
  en: {
    heading: 'Not on any page', hidden: 'Hidden', draft: RECORD_STATE_WORDS.draft,
    loadError: 'The blocks not on any page did not load. Trying again…',
    behind: 'The blocks not on any page have not caught up with your change yet. Trying again…',
    open: 'Move to section…', destination: 'Destination section', choose: 'Choose a section',
    hint: 'Only sections with room for this block are listed.',
    noRoom: 'Add a section with room for this block type.',
    draftOnly: 'You can move this block here as a draft.',
    savedEdits: 'Publishing now moves the published version. Its saved changes stay in a draft.',
    publishesDraft: 'Publishing now uses the saved draft.',
    moving: 'Moving the block…', moveDraft: 'Move as draft', movePublish: 'Move and publish',
    movedDraft: (title) => <>Moved “{title}” as a draft.</>,
    movedPublish: (title) => <>Moved “{title}” and published the block.</>,
    publishPage: 'Publish the page to show this section.',
    openSection: 'Open',
    untitledPage: 'Untitled page', untitledSection: 'Untitled section',
    remove: 'Delete this block…', removeConfirm: 'Delete this block', keep: 'Keep it', removing: 'Deleting the block…',
    removeTitle: (title) => <>Delete “{title}”</>,
    removeWhat: 'The block and its saved changes are deleted. Visitors see no change, because it is on no page.',
    removeLive: 'Its published version can come back from Version history only after its section is on a page again.',
    removeDraft: 'If it was never published, it cannot come back.',
    removed: (title) => <>Deleted “{title}”.</>,
  },
  es: {
    heading: 'Sin página asignada', hidden: 'Oculto', draft: 'Borrador',
    loadError: 'No se cargaron los bloques sin página asignada. Lo intentamos de nuevo…',
    behind: 'Los bloques sin página asignada todavía no muestran tu cambio. Lo intentamos de nuevo…',
    open: 'Mover a una sección…', destination: 'Sección de destino', choose: 'Elige una sección',
    hint: 'Solo se muestran las secciones con espacio para este bloque.',
    noRoom: 'Añade una sección con espacio para este tipo de bloque.',
    draftOnly: 'Puedes mover este bloque aquí como borrador.',
    savedEdits: 'Si publicas ahora, se mueve la versión publicada. Los cambios guardados quedan en un borrador.',
    publishesDraft: 'Si publicas ahora, se usa el borrador guardado.',
    moving: 'Moviendo el bloque…', moveDraft: 'Mover como borrador', movePublish: 'Mover y publicar',
    movedDraft: (title) => <>Se movió «{title}» como borrador.</>,
    movedPublish: (title) => <>Se movió y publicó el bloque «{title}».</>,
    publishPage: 'Publica la página para mostrar esta sección.',
    openSection: 'Abrir',
    untitledPage: 'Página sin título', untitledSection: 'Sección sin título',
    remove: 'Eliminar este bloque…', removeConfirm: 'Eliminar este bloque', keep: 'Conservarlo', removing: 'Eliminando el bloque…',
    removeTitle: (title) => <>Eliminar «{title}»</>,
    removeWhat: 'Se eliminan el bloque y sus cambios guardados. Los visitantes no ven ningún cambio, porque no está en ninguna página.',
    removeLive: 'Su versión publicada solo puede volver desde el historial de versiones cuando su sección esté de nuevo en una página.',
    removeDraft: 'Si nunca se publicó, no puede volver.',
    removed: (title) => <>Se eliminó «{title}».</>,
  },
};

function sectionsOf(page) {
  return Array.isArray(page?.sections) ? page.sections : [];
}

function contentToMove(row, asDraft) {
  return asDraft && row.draft?.status === 'dirty' ? row.draft : row.live ?? row.current;
}

function canMoveTo(row, { pageId, sectionId, allowed, hasRoom, occupied }, asDraft) {
  const source = contentToMove(row, asDraft);
  const blockTypes = !asDraft && row.live && row.draft?.status === 'dirty'
    ? [source.blockType, row.draft.blockType] : [source.blockType];
  if (!blockTypes.every((type) => hasRoom(type) && allowed.includes(type))) return false;
  if (sectionId === 'hero') {
    const textTaken = blockTypes.includes('text') && (!['title', 'subtitle'].includes(source.field) ||
      occupied.some((block) => block.field === source.field || block.id === `hero__${source.field}`));
    return pageId === 'home' && !textTaken &&
      !(blockTypes.includes('image') && occupied.some((block) => block.blockType === 'image'));
  }
  return !(pageId === 'home' && sectionId === 'sponsors' && occupied.some((block) => block.blockType === 'text'));
}

function RecoveryRow({ row, destinations, copy, onDone }) {
  const call = useAdminApi();
  const anchor = unplacedBlockAnchor(row.id);
  // A link that names this row (the setup step, the publish queue) opens its move form.
  const { hash } = useLocation();
  const [open, setOpen] = useState(() => fragmentId(hash) === anchor);
  const [destination, setDestination] = useState('');
  const [busyAction, setBusyAction] = useState(null);
  const [error, setError] = useState('');
  const requestPending = useRef(false);
  const formId = useId();
  const title = contentBlockTitle(row.live ?? row.current);
  const pendingDraft = row.draft?.status === 'dirty';
  const busy = busyAction !== null;
  const target = destinations.find((option) => option.value === destination);

  async function move(event) {
    event.preventDefault();
    const asDraft = event.nativeEvent.submitter?.value !== 'publish';
    if (requestPending.current || !(asDraft ? target?.canDraft : target?.canPublish)) return;
    requestPending.current = true;
    setBusyAction(asDraft ? 'draft' : 'publish');
    setError('');
    try {
      await call(asDraft ? 'cmsMoveContentAsDraft' : 'cmsMoveContent', {
        docId: row.id, pageId: target.pageId, section: target.sectionId, expected: recordSeen(row),
      });
      onDone({ title: contentBlockTitle(contentToMove(row, asDraft)), target, asDraft });
      // The authoritative content listener removes this row once it sees the move.
    } catch (err) {
      setError(err.message);
      requestPending.current = false;
      setBusyAction(null);
    }
  }

  const { section, field } = row.current;
  async function remove(expected) {
    if (requestPending.current) return;
    requestPending.current = true;
    setBusyAction('delete');
    setError('');
    try {
      await call('cmsDeleteContent', { section, field, expected, unplaced: true });
      onDone({ title, deleted: true });
      // The content listener removes this row once it sees the delete.
    } catch (err) {
      setError(err.message);
      requestPending.current = false;
      setBusyAction(null);
    }
  }

  return (
    <li id={anchor} tabIndex={-1} className="flex scroll-mt-3xl flex-col gap-xs">
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <div className="min-w-0">
          <p className="break-words font-semibold" lang="">{title}</p>
          {row.live ? <StatusBadge tone="neutral">{copy.hidden}</StatusBadge>
            : <RecordState state={{ ...row.state, label: copy.draft }} />}
        </div>
        <div className="flex flex-wrap items-start gap-xs">
          <button type="button" className={secondaryButtonClass} aria-expanded={open} aria-controls={formId}
            disabled={busy} onClick={() => setOpen(!open)}>
            {copy.open}
          </button>
          {row.id === `${section}__${field}` ? (
            <DestructiveConfirm trigger={copy.remove} title={copy.removeTitle(<span lang="">{title}</span>)}
              consequence={copy.removeWhat} permanence={row.live ? copy.removeLive : copy.removeDraft}
              confirmLabel={busyAction === 'delete' ? copy.removing : copy.removeConfirm} keepLabel={copy.keep}
              busy={busyAction === 'delete'} disabled={busy} seen={recordSeen(row)} onConfirm={remove} />
          ) : null}
        </div>
      </div>
      {error ? <Notice tone="error" message={<span lang="en">{error}</span>} /> : null}
      <div id={formId} hidden={!open}>
        {open && (destinations.length ? (
          <form onSubmit={move} className="flex flex-col items-start gap-xs">
            <SelectField label={copy.destination} hint={copy.hint}
              value={destination} onChange={setDestination} disabled={busy}
              options={[{ value: '', label: copy.choose }, ...destinations]} />
            {target && !target.canPublish ? (
              <p className="text-admin-sm text-admin-ink-secondary">{copy.draftOnly}</p>
            ) : pendingDraft ? (
              <p className="text-admin-sm text-admin-ink-secondary">
                {row.live ? copy.savedEdits : copy.publishesDraft}
              </p>
            ) : null}
            {/* BusyLabel's late words are English; this section is bilingual, so it keeps its own named pending words. */}
            <div className="flex flex-wrap gap-xs">
              <button type="submit" value="draft" className={secondaryButtonClass} disabled={busy || !target?.canDraft}>
                {busyAction === 'draft' ? copy.moving : copy.moveDraft}
              </button>
              <button type="submit" value="publish" className={primaryButtonClass} disabled={busy || !target?.canPublish}>
                {busyAction === 'publish' ? copy.moving : copy.movePublish}
              </button>
            </div>
          </form>
        ) : (
          <p className="text-admin-sm text-admin-ink-secondary">{copy.noRoom}</p>
        ))}
      </div>
    </li>
  );
}

export default function OrphanedContent({ pages, pagesReady }) {
  const { rows, ready, error, lastServerRead, stale } = useAdminContent();
  // A failed refresh with the rows on screen blocks nothing, so it is only
  // reported; a failed first load leaves staff unable to tell whether any
  // block needs recovering, so it is shown.
  const loadFailed = useListenerFailureReport('orphaned-content-listener', { error, hasRows: ready, lastServerRead, stale });
  const [result, setResult] = useState(null);
  const resultRef = useRef(null);
  const headingId = useId();
  const language = /^es(?:-|$)/i.test(globalThis.navigator?.language ?? '') ? 'es' : 'en';
  const copy = recoveryCopy[language];
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);

  // Home reads hero blocks even when its page document has no hero section.
  const ownedSections = new Set(['hero', ...pages.flatMap(({ live, draft }) =>
    [...sectionsOf(live), ...sectionsOf(draft)].map((section) => section?.id))]);
  const orphans = ready && pagesReady
    ? rows.filter(({ live, draft }) => ![live, draft].some((block) => block?.section && ownedSections.has(block.section)))
    : [];
  const destinations = orphans.length ? pages.flatMap((page) =>
    sectionsOf(page.current).filter((section) => section?.id).map((section) => {
      const sectionRows = rows.filter(({ live, draft }) => live?.section === section.id || draft?.section === section.id);
      return {
        value: pageSectionPath(page.id, section.id),
        pageId: page.id,
        sectionId: section.id,
        label: `${page.current.label || copy.untitledPage} · ${section.label || copy.untitledSection}`,
        lang: page.current.label || section.label ? '' : language,
        pageNeedsPublish: !sectionsOf(page.live).some((published) => published?.id === section.id),
        allowed: sectionBlockTypes({ ...page.current, id: page.id }, section, BLOCK_TYPE_IDS),
        hasRoom: (type) => Number.isInteger(section.maxBlocks)
          && sectionHasRoom({ ...page.current, id: page.id }, section, heldBlockTypes(sectionRows, { ...page.current, id: page.id }, section), type),
        occupied: sectionRows.flatMap(({ live, draft }) => [live, draft]).filter((block) => block?.section === section.id),
      };
    })) : [];

  const movedTitle = result && <span lang="">{result.title}</span>;
  return (
    <>
      {loadFailed ? <div lang={language}><Notice tone="caution" message={loadFailed === 'behind' ? copy.behind : copy.loadError} /></div> : null}
      {result ? (
        <div ref={resultRef} tabIndex={-1} lang={language}>
          <Notice tone="ok" message={result.deleted ? copy.removed(movedTitle) : <>
            {result.asDraft ? copy.movedDraft(movedTitle) : copy.movedPublish(movedTitle)}{' '}
            {!result.asDraft && result.target.pageNeedsPublish ? `${copy.publishPage} ` : ''}
            <Link to={result.target.value} className="underline">
              {copy.openSection} <span lang={result.target.lang}>{result.target.label}</span>
            </Link>
          </>} />
        </div>
      ) : null}
      {orphans.length ? (
        <section aria-labelledby={headingId} lang={language}>
          <Panel className="flex flex-col gap-sm">
            <h2 id={headingId} className="font-admin-ui">{copy.heading}</h2>
            <ul className="flex flex-col gap-sm" role="list">
              {orphans.map((row) => (
                <RecoveryRow key={row.id} row={row} copy={copy} onDone={setResult}
                  destinations={destinations.map((option) => ({
                    ...option, canDraft: canMoveTo(row, option, true), canPublish: canMoveTo(row, option, false),
                  })).filter(({ canDraft, canPublish }) => canDraft || canPublish)} />
              ))}
            </ul>
          </Panel>
        </section>
      ) : null}
    </>
  );
}
