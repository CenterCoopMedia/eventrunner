// How one section sets its blocks, chosen by picture (issue #1153), with the
// section drawn beside the choice exactly as the public page draws it: the
// public SectionHead and SectionBlocks, the site's theme, the section's own
// current blocks, at a computer width and a phone width.
//
// The choices are fixed (lib/pageLayout.js SECTION_LAYOUTS). "One
// column" is what an absent value means, so a section that never chose keeps
// its look and stores nothing new.
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PullQuoteBudget } from '../../components/blocks/pullQuoteBudget.jsx';
import SectionBlocks from '../../components/blocks/SectionBlocks.jsx';
import SectionHead from '../../components/editorial/SectionHead.jsx';
import LongReadOpening from '../../components/editorial/LongReadOpening.jsx';
import { DEFAULT_SECTION_LAYOUT, SECTION_LAYOUTS } from '../../lib/pageLayout.js';
import { ViewportProvider } from '../../lib/viewport.js';
import { observeSize } from '../../lib/observeSize.js';
import { PREVIEW_DOCUMENT, syncProofStyles } from '../previewDocument.js';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import PictureChoice from './PictureChoice.jsx';
import './sectionLayoutChoice.css';

// Grey bars are text.
const CHOICES = Object.freeze([
  { value: 'reading', name: 'One column', summary: 'One column across the full width of the section.', shapes: [[6, 8, 52], [6, 14, 50], [6, 20, 52], [6, 26, 38]] },
  { value: 'columns', name: 'Two columns', summary: 'First half of the blocks on the left, the rest on the right. One column on phones.', shapes: [[6, 8, 23], [6, 14, 21], [6, 20, 23], [35, 8, 23], [35, 14, 21], [35, 20, 18]] },
]);

/**
 * The section drawn in its own document at a real CSS width, then scaled to
 * fit its column. The page's media queries, viewport units and fluid type
 * read the frame's width, so the phone frame is the phone page (the Branding
 * preview, ThemeProof, draws whole pages the same way).
 */
function PreviewFrame({ width, label, scopeId, sideNav, children }) {
  const outerRef = useRef(null);
  const iframeRef = useRef(null);
  const [host, setHost] = useState(null);
  const [content, setContent] = useState(null);
  const [box, setBox] = useState({ scale: 1, height: 0 });
  usePublicThemeScope(host?.root ?? null, scopeId);

  const prepare = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!doc?.head || !doc.body || !iframe.contentWindow) return;
    doc.body.className = 'theme-preview-document';
    doc.body.style.margin = '0';
    setHost((previous) => (previous?.root === doc.documentElement
      ? previous
      : { root: doc.documentElement, body: doc.body, view: iframe.contentWindow }));
  }, []);
  useLayoutEffect(() => { prepare(); }, [prepare]);
  const frameHead = host?.body.ownerDocument.head;
  useLayoutEffect(() => {
    if (frameHead) return syncProofStyles(document.head, frameHead);
  }, [frameHead]);

  // The page's height is read again whenever the window or the preview page
  // changes size (lib/observeSize.js) and whenever the preview page changes.
  useLayoutEffect(() => {
    const outer = outerRef.current;
    if (!outer || !content) return undefined;
    const measure = () => {
      const next = { scale: Math.min(1, outer.clientWidth / width), height: content.offsetHeight };
      setBox((previous) => (previous.scale === next.scale && previous.height === next.height ? previous : next));
    };
    const resize = observeSize([outer, content], measure);
    const changes = new MutationObserver(measure);
    changes.observe(content, { subtree: true, childList: true, characterData: true, attributes: true });
    measure();
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, [width, content]);

  return (
    <figure className="admin-section-layout__frame">
      <div
        ref={outerRef}
        className="admin-section-layout__window"
        style={{ height: box.height ? box.height * box.scale : undefined }}
        aria-hidden="true"
      >
        <iframe
          ref={iframeRef}
          srcDoc={PREVIEW_DOCUMENT}
          title={label}
          tabIndex={-1}
          inert=""
          sandbox="allow-same-origin"
          onLoad={prepare}
          className="admin-section-layout__stage"
          style={{ width: `${width}px`, height: `${box.height}px`, transform: `scale(${box.scale})` }}
        />
      </div>
      {host ? createPortal(
        <ViewportProvider view={host.view}>
          <div ref={setContent} className="admin-section-layout__page">
            {/* The page's own stage, and the side navigation's rail beside
                it when the page has one (Layout.jsx), so blocks get the
                width they get on the site. */}
            <div className={sideNav ? 'stage flex flex-col lg:flex-row lg:gap-xl' : 'stage'}>
              {sideNav ? <div aria-hidden="true" className="lg:w-48 lg:shrink-0" /> : null}
              <div className="min-w-0 flex-1">{children}</div>
            </div>
          </div>
        </ViewportProvider>,
        host.body,
      ) : null}
      <figcaption className="admin-section-layout__caption">{label}</figcaption>
    </figure>
  );
}

/**
 * @param {{
 *   value: string|null,
 *   onChange: (layout: string|null) => void,
 *   label: string,
 *   blocks: object[],
 *   blocksReady: boolean,
 *   previewId: string,
 *   budget?: { sections: object[], getSectionBlocks: (id: string) => object[] },
 *   longReadOpening?: boolean,
 *   sideNav?: boolean,
 *   map?: boolean,
 *   previewLabel?: string,
 *   hideHeading?: boolean,
 *   firstOnPage?: boolean,
 *   blocksError?: boolean,
 * }} props
 *   `firstOnPage` marks a custom page's first drawn section, which ContentPage
 *   draws with no gap above its blocks.
 *   `budget` is the page's sections in reading order and their blocks, so
 *   a quote is drawn as the page's one pull quote only where the page draws
 *   it so.
 *   `longReadOpening` is true for the section that opens a Long read page,
 *   so the preview draws the style's drop cap or standfirst there too.
 */
export default function SectionLayoutChoice({ value, onChange, label, blocks, blocksReady, previewId, budget = null, longReadOpening = false, sideNav = false, blocksError = false, map = false, previewLabel, hideHeading = false, firstOnPage = false }) {
  // A closed section keeps its fields mounted; its preview documents are
  // made only once the preview is first shown.
  const previewRef = useRef(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const element = previewRef.current;
    if (shown || !element) return undefined;
    if (typeof ResizeObserver === 'undefined') {
      setShown(true);
      return undefined;
    }
    const observer = observeSize(element, () => {
      if (element.clientWidth > 0) setShown(true);
    });
    return () => observer.disconnect();
  }, [shown]);
  const current = SECTION_LAYOUTS.includes(value) ? value : DEFAULT_SECTION_LAYOUT;
  const section = (frame) => {
    const drawn = (
      <>
        {/* An introduction or a heading that repeats the page title is
            visually hidden on the page (ContentPage), so it is not drawn. */}
        {hideHeading ? null : (
          <SectionHead level={2} id={`${previewId}-${frame}-head`} title={previewLabel || label || 'Untitled section'} />
        )}
        <div className={firstOnPage ? undefined : 'mt-md'}>
          <LongReadOpening active={longReadOpening}>
            <SectionBlocks blocks={blocks} layout={current} />
          </LongReadOpening>
          {/* The venue or area map the page draws after the blocks; its
              own page cannot run in the preview's sandbox. */}
          {map ? <div className="admin-section-layout__map">Map: shows on the published page</div> : null}
        </div>
      </>
    );
    return budget ? <PullQuoteBudget {...budget}>{drawn}</PullQuoteBudget> : drawn;
  };
  return (
    <div className="admin-section-layout">
      {/* One column is stored as no value, which is what it has always meant. */}
      <PictureChoice
        legend="Layout"
        choices={CHOICES}
        value={current}
        onChange={(layout) => onChange(layout === DEFAULT_SECTION_LAYOUT ? null : layout)}
      />
      <div ref={previewRef} className="admin-section-layout__preview" aria-label={`Preview of ${label || 'this section'}`} role="group">
        {blocksError ? (
          <p className="admin-section-layout__empty" role="alert">The preview could not load this section’s content. Reload the page to try again.</p>
        ) : !blocksReady ? (
          <p className="admin-section-layout__empty">Loading this section’s content…</p>
        ) : blocks.length === 0 && !map ? (
          <p className="admin-section-layout__empty">No block in this section can be drawn here yet. The preview draws published, visible blocks, without starter text or links to pages that are off.</p>
        ) : !shown ? null : (
          <div className="admin-section-layout__frames">
            <PreviewFrame width={1152} label="On a computer" scopeId={`${previewId}-computer`} sideNav={sideNav}>{section('computer')}</PreviewFrame>
            <PreviewFrame width={390} label="On a phone" scopeId={`${previewId}-phone`} sideNav={sideNav}>{section('phone')}</PreviewFrame>
          </div>
        )}
      </div>
    </div>
  );
}
