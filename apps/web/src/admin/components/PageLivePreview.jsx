// The page editor's live preview (redesign slice A1): the page as visitors
// would see it, beside the section outline, with the editor's unsaved form
// and each block's newest saved draft (admin/pagePreviewContent.js).
//
// The frame is inert, as every preview frame is (ThemeProof PreviewFrame), so
// a click cannot reach the page inside it. A layer drawn over the frame holds
// one box per section the page draws, measured from the frame's document:
// a click on a box selects that section in the outline. The layer is for the
// pointer only. The outline is the same choice for the keyboard and for
// assistive technology, so the layer is hidden from both.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import AuthContext from '../../contexts/AuthContext.jsx';
import ContentContext from '../../contexts/ContentContext.jsx';
import EventConfigContext, { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { observeSize } from '../../lib/observeSize.js';
import { ControlGroup, PreviewFrame, PreviewLanguageControl, usePreviewLanguage } from './ThemeProof.jsx';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import './pagePreview.css';
import './pageLivePreview.css';

const VIEWPORTS = {
  desktop: { name: 'desktop', width: 1280, height: 800 },
  phone: { name: 'phone', width: 390, height: 844 },
};
// The scale a frame takes before its column has been measured (and in a
// test document, which lays nothing out).
const FALLBACK_SCALE = { desktop: 0.6, phone: 1 };
// The frame's own hairline rule, one pixel each side.
const FRAME_RULE = 2;

/**
 * The element that holds one section on the public page. Every public
 * renderer gives the section's heading the id `section-<id>` and labels the
 * section element by it (ContentPage, SystemPage, Home); a heading with no
 * labelled section stands for its nearest section element, or itself.
 */
// The home page draws two of its built-in sections in its own landmarks
// rather than under a section heading: the hero (Home.jsx; "Introduction"
// when it has no title) and the footer, which the layout draws on every page.
const HOME_LANDMARKS = {
  hero: (doc) => doc.getElementById('hero-title')?.closest('section')
    ?? doc.querySelector('section[aria-label="Introduction"]'),
  footer: (doc) => doc.getElementById('site-footer'),
};

export function sectionNode(doc, id, { builtIn = false } = {}) {
  if (builtIn && Object.hasOwn(HOME_LANDMARKS, id)) return HOME_LANDMARKS[id](doc) ?? null;
  const headingId = `section-${id}`;
  const labelled = [...doc.querySelectorAll('[aria-labelledby]')]
    .find((node) => node.getAttribute('aria-labelledby') === headingId);
  if (labelled) return labelled;
  const heading = doc.getElementById(headingId);
  return heading?.closest('section') ?? heading ?? null;
}

function prefersReducedMotion() {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
}

/**
 * @param {{ content: object, path: string, label: string,
 *   featureGate?: string|null, notes?: string[],
 *   sections: Array<{ id: string, label: string, builtIn?: boolean }>,
 *   selectedId?: string|null, revealRequest?: number,
 *   onSelect: (id: string) => void,
 *   hrefFor?: (id: string) => string|null }} props
 *   `sections` are the page's sections in the preview's ids
 *   (pagePreviewContent); `builtIn` marks a home section the home page
 *   draws itself. `revealRequest` changes when the outline selects a
 *   section, and the preview then scrolls to it; a click in the preview does
 *   not move the preview. With `hrefFor`, a section box is a link to that
 *   address instead, so a leave guard on the page sees the click.
 */
export default function PageLivePreview({
  content,
  path,
  label,
  featureGate = null,
  notes = [],
  sections,
  selectedId = null,
  revealRequest = 0,
  onSelect,
  hrefFor,
}) {
  const config = useEventConfig();
  const [language, setLanguage] = usePreviewLanguage();
  const frameConfig = useMemo(
    () => (featureGate ? { ...config, features: { ...config.features, [featureGate]: true } } : config),
    [config, featureGate],
  );
  // A phone opens on the phone width: a desktop page scaled to a phone
  // column is too small to read.
  // The page draws as a visitor sees it, without its "Edit section" links:
  // a click on a section here already opens it in the outline.
  const auth = useContext(AuthContext);
  const frameAuth = useMemo(() => (auth ? { ...auth, adminStatus: 'unknown' } : auth), [auth]);
  const [width, setWidth] = useState(() => (
    globalThis.matchMedia?.('(max-width: 1279px)').matches ? 'phone' : 'desktop'
  ));
  const [root, setRoot] = useState(null);
  usePublicThemeScope(root, 'admin-page-preview');
  const viewport = VIEWPORTS[width];
  const name = label?.trim() || 'Untitled';

  // The desktop page is drawn at its true width and scaled to the column,
  // so the whole page shows without sideways scrolling.
  const regionRef = useRef(null);
  const layerHostRef = useRef(null);
  const [columnWidth, setColumnWidth] = useState(0);
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return undefined;
    const measure = () => setColumnWidth(region.clientWidth);
    measure();
    const observer = observeSize(region, measure);
    return () => observer.disconnect();
  }, []);
  const scale = columnWidth > 0
    ? Math.min(1, Math.max(0.1, (columnWidth - FRAME_RULE) / viewport.width))
    : FALLBACK_SCALE[width];

  // One box per drawn section, in the layer host's coordinates.
  const [boxes, setBoxes] = useState([]);
  const sectionsKey = JSON.stringify(sections.map(({ id, label: sectionLabel, builtIn = false }) => [id, sectionLabel, builtIn]));
  const measureBoxes = useCallback(() => {
    const host = layerHostRef.current;
    const frame = root?.ownerDocument?.defaultView?.frameElement;
    if (!host || !frame) {
      setBoxes((current) => (current.length === 0 ? current : []));
      return;
    }
    const origin = host.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    const ratio = frame.offsetWidth > 0 ? frameRect.width / frame.offsetWidth : scale;
    const next = [];
    for (const section of JSON.parse(sectionsKey)) {
      const [id, sectionLabel, builtIn] = section;
      const node = sectionNode(root.ownerDocument, id, { builtIn });
      const rect = node?.getBoundingClientRect();
      if (!rect || rect.height <= 0 || rect.width <= 0) continue;
      next.push({
        id,
        label: sectionLabel,
        top: Math.round(frameRect.top - origin.top + rect.top * ratio),
        left: Math.round(frameRect.left - origin.left + rect.left * ratio),
        width: Math.round(rect.width * ratio),
        height: Math.round(rect.height * ratio),
      });
    }
    setBoxes((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [root, sectionsKey, scale]);

  useLayoutEffect(() => {
    measureBoxes();
    const body = root?.ownerDocument?.body;
    if (!body) return undefined;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureBoxes();
      });
    };
    const size = observeSize([body, regionRef.current].filter(Boolean), schedule);
    const changes = new MutationObserver(schedule);
    changes.observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
    globalThis.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      size.disconnect();
      changes.disconnect();
      globalThis.removeEventListener('resize', schedule);
    };
  }, [root, measureBoxes]);

  // The outline asked for a section: bring its box into view once it exists.
  const revealedRef = useRef(revealRequest);
  const boxRefs = useRef(new Map());
  useEffect(() => {
    if (revealedRef.current === revealRequest || !selectedId) return;
    const box = boxRefs.current.get(selectedId);
    if (!box) return;
    revealedRef.current = revealRequest;
    box.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [revealRequest, selectedId, boxes]);

  return (
    <section className="admin-page-preview" aria-labelledby="admin-page-preview-title">
      <div className="admin-page-preview__bar">
        <h2 id="admin-page-preview-title" className="admin-page-preview__title">Preview</h2>
        <ControlGroup
          label="Screen width"
          options={[{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }]}
          value={width}
          onChange={setWidth}
        />
        <PreviewLanguageControl value={language} onChange={setLanguage} />
      </div>
      <p className="admin-page-preview__note">
        Your unsaved changes show here as you type. Nothing is saved or published.
      </p>
      {notes.map((note) => (
        <p key={note} className="admin-page-preview__note">{note}</p>
      ))}
      <div
        ref={regionRef}
        role="region"
        aria-label={`${name} page preview`}
        tabIndex={0}
        className="admin-page-preview__region"
      >
        <div ref={layerHostRef} className="admin-page-preview__stage">
          <AuthContext.Provider value={frameAuth}>
          <EventConfigContext.Provider value={frameConfig}>
            <ContentContext.Provider value={content}>
              <PreviewFrame
                key={width}
                path={path}
                scopeId="admin-page-preview"
                onReady={setRoot}
                width={viewport.width}
                height={viewport.height}
                scale={scale}
                fitHeight
                identification={`${name} page at ${viewport.name} width`}
                title={`${name} page preview`}
                language={language}
                onLanguageChange={setLanguage}
              />
            </ContentContext.Provider>
          </EventConfigContext.Provider>
          </AuthContext.Provider>
          <div className="admin-page-preview__layer" aria-hidden="true">
            {boxes.map((box) => {
              const href = hrefFor?.(box.id) ?? null;
              const props = {
                ref: (node) => {
                  if (node) boxRefs.current.set(box.id, node);
                  else boxRefs.current.delete(box.id);
                },
                className: 'admin-page-preview__box',
                'data-section-box': box.id,
                'data-selected': box.id === selectedId || undefined,
                style: { top: box.top, left: box.left, width: box.width, height: box.height },
                title: `Edit ${box.label || 'this section'}`,
              };
              const tag = <span className="admin-page-preview__tag">{box.label || 'Section'}</span>;
              return href
                ? <Link key={box.id} {...props} to={href} tabIndex={-1}>{tag}</Link>
                : <div key={box.id} {...props} onClick={() => onSelect(box.id)}>{tag}</div>;
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
