// The approved-materials list on a session's detail page (issue #23, spec
// §4.4). Feature-gated by config/features.sessionMaterials, same as
// session/MaterialsLink.jsx, which links here by the section id below.
// Rows come from the anonymously-readable
// `session_materials_public` projection — filename and type only, never a
// URL. Clicking a row resolves the real target via getSessionMaterialUrl,
// which applies the embargo gate server-side; a pre-embargo click (a
// signed-out visitor, or a signed-in attendee who is neither the session's
// speaker nor an admin) surfaces the server's refusal as inline text rather
// than a broken link.
//
// A **link** material is opened directly; a **file** material has no `url`
// at all (functions/src/materials/access.cjs never mints one — see its
// module doc) and instead goes through downloadSessionMaterialFile, which
// fetches the bytes through the embargo-gated downloadSessionMaterial
// endpoint and triggers the browser's save/open behavior locally.
//
// Presentation reads the tier 2 role names, the named type scale, and the
// named spacing steps (design brief §3.1, §3.7): a hairline rule bounds each
// row, the filename is the prose-link treatment .rich-text sets, and the
// type sits beside it in the data face — metadata, never furniture above a
// heading (§2.4).
import { useCallback, useLayoutEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext.jsx';
import { downloadSessionMaterialFile, fetchSessionMaterialUrl } from '../lib/materialsSource.js';
import { useSessionMaterials } from '../hooks/useSessionMaterials.js';
import { isSafeUrl } from 'shared/urlSafety';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { materialRefusalWords } from '../lib/materialsSpanish.js';
import { NewTabNote } from './ExternalLink.jsx';

const TYPE_LABEL = { link: ['Link', 'Enlace'], file: ['File', 'Archivo'] };

/**
 * Open `url` in a new tab after a wait. False when the browser blocks the
 * tab, which Safari can do because the address arrives after the tap. A
 * `noopener` open returns null either way, so the tab opens blank and
 * follows a `noreferrer` link: the target gets no opener and no referrer.
 */
function openNewTab(url) {
  const tab = window.open('', '_blank');
  if (!tab) return false;
  tab.opener = null;
  const link = tab.document.createElement('a');
  link.href = url;
  link.rel = 'noreferrer';
  tab.document.body.append(link);
  link.click();
  return true;
}

function MaterialRow({ material }) {
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const [state, setState] = useState({ status: 'idle' }); // idle | loading | blocked | error
  const blockedUrl = state.status === 'blocked' ? state.url : null;
  const onOpen = useCallback(async () => {
    if (blockedUrl) {
      // This tap already has the address, so the browser allows the tab.
      window.open(blockedUrl, '_blank', 'noopener,noreferrer');
      setState({ status: 'idle' });
      return;
    }
    setState({ status: 'loading' });
    try {
      if (material.type === 'file') {
        await downloadSessionMaterialFile({ user, materialId: material.id, filename: material.filename });
        setState({ status: 'idle' });
        return;
      }
      const { url } = await fetchSessionMaterialUrl({ user, materialId: material.id });
      // Belt-and-braces render-time guard: the server
      // already rejects an unsafe protocol at write time
      // (materials/store.cjs), so this should never fire in practice — but
      // a material written before that check existed, or restored from a
      // backup, must not silently open a javascript:/data:/file: target
      // just because it made it into Firestore.
      if (!isSafeUrl(url)) {
        setState({ status: 'error', words: ['This material has an unsafe link and cannot be opened.', 'Este material tiene un enlace que no es seguro y no se puede abrir.'] });
        return;
      }
      setState(openNewTab(url) ? { status: 'idle' } : { status: 'blocked', url });
    } catch (err) {
      setState({ status: 'error', words: materialRefusalWords(err) });
    }
  }, [user, material.id, material.type, material.filename, blockedUrl]);

  return (
    <li className="flex flex-col gap-2xs rounded-brand border-hairline border-rule-hairline bg-surface-alt p-sm">
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <button
          type="button"
          onClick={onOpen}
          disabled={state.status === 'loading'}
          className="touch-target text-start text-body font-medium text-accent hover:text-accent-strong hover:underline disabled:opacity-60"
        >
          {material.filename}
          {/* A link material opens a tab; the shared hidden sentence says so
              in the control's own name (issue #236, ExternalLink.jsx). A
              file material never opens one — it is handed to the browser's
              save behavior through a throwaway download anchor — so the
              sentence would be a lie there, and ExternalLink.jsx's own rule
              forbids that. */}
          {material.type === 'link' ? <NewTabNote /> : null}
        </button>
        <span className="font-data text-caption text-text-secondary">
          {TYPE_LABEL[material.type] ? text(...TYPE_LABEL[material.type]) : material.type}
        </span>
      </div>
      {state.status === 'error' || blockedUrl ? (
        <p role="status" className="text-caption text-text-secondary">
          {blockedUrl
            ? text('Your browser did not open the link. Select it again to open it.', 'Tu navegador no abrió el enlace. Selecciónalo de nuevo para abrirlo.')
            : text(...state.words)}
        </p>
      ) : null}
    </li>
  );
}

/**
 * `onWaitingChange` says whether the list still waits for its answer.
 *
 * @param {{ session: object, features?: { sessionMaterials?: boolean },
 *   onWaitingChange?: (waiting: boolean) => void }} props
 */
export default function SessionMaterialsList({ session, features = {}, onWaitingChange }) {
  const { text } = usePublicLanguage();
  const { materials, loading } = useSessionMaterials(features.sessionMaterials ? session?.id : undefined);
  useLayoutEffect(() => {
    onWaitingChange?.(loading);
  }, [onWaitingChange, loading]);
  if (!features.sessionMaterials || materials.length === 0) return null;

  return (
    <section id="session-materials" className="mt-xl">
      <h2 className="font-heading text-h3 font-semibold text-text-primary">{text('Materials', 'Materiales')}</h2>
      <ul className="mt-sm flex flex-col gap-xs">
        {materials.map((material) => (
          <MaterialRow key={material.id} material={material} />
        ))}
      </ul>
    </section>
  );
}
