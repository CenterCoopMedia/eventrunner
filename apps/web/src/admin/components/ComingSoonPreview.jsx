// The coming-soon editor's preview: the public ComingSoon component, drawn
// with the editor's unsaved values in the same inert frame the page editor
// uses (ThemeProof PreviewFrame).
//
// Fit draws the frame at the column's width, which leaves a 1280px desktop
// page too small to proofread in a narrow workspace. Actual size draws it at
// its true width and the region scrolls, by touch, wheel or keyboard (the
// region takes focus), as the theme preview does (#2003). Nothing leaves
// the editor, so the unsaved values and the focus stay where they are.
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import AuthContext from '../../contexts/AuthContext.jsx';
import EventConfigContext, { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { observeSize } from '../../lib/observeSize.js';
import ComingSoon from '../../components/ComingSoon.jsx';
import { ControlGroup, PreviewFrame } from './ThemeProof.jsx';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import './pagePreview.css';
import './pageLivePreview.css';

const VIEWPORTS = {
  desktop: { name: 'desktop', width: 1280, height: 800 },
  phone: { name: 'phone', width: 390, height: 844 },
};
const FALLBACK_SCALE = { desktop: 0.6, phone: 1 };
// The frame's own hairline rule, one pixel each side.
const FRAME_RULE = 2;
const SCOPE_ID = 'admin-coming-soon-preview';

/**
 * @param {{ page: object, children?: import('react').ReactNode }} props the
 *   unsaved comingSoonPage value, and the controls drawn under the preview
 */
export default function ComingSoonPreview({ page, children }) {
  const config = useEventConfig();
  const frameConfig = useMemo(
    () => ({ ...config, eventConfig: { ...config.eventConfig, comingSoonPage: page } }),
    [config, page],
  );
  // Visitors see the page without the admin's note and links.
  const auth = useContext(AuthContext);
  const frameAuth = useMemo(() => (auth ? { ...auth, isAdmin: false, adminStatus: 'unknown' } : auth), [auth]);
  const [width, setWidth] = useState(() => (
    globalThis.matchMedia?.('(max-width: 1279px)').matches ? 'phone' : 'desktop'
  ));
  const [root, setRoot] = useState(null);
  usePublicThemeScope(root, SCOPE_ID);
  const viewport = VIEWPORTS[width];
  const [fit, setFit] = useState(true);

  const regionRef = useRef(null);
  const [columnWidth, setColumnWidth] = useState(0);
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return undefined;
    const measure = () => setColumnWidth(region.clientWidth);
    measure();
    const observer = observeSize(region, measure);
    return () => observer.disconnect();
  }, []);
  const fitScale = columnWidth > 0
    ? Math.min(1, Math.max(0.1, (columnWidth - FRAME_RULE) / viewport.width))
    : FALLBACK_SCALE[width];
  const scale = fit ? fitScale : 1;

  return (
    <section className="admin-page-preview min-w-0" aria-labelledby="admin-coming-soon-preview-title">
      <div className="admin-page-preview__bar">
        <h2 id="admin-coming-soon-preview-title" className="admin-page-preview__title">Preview</h2>
        <ControlGroup
          label="Screen width"
          options={[{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }]}
          value={width}
          onChange={setWidth}
        />
        <ControlGroup
          label="Scale"
          options={[{ value: true, label: 'Fit' }, { value: false, label: 'Actual size' }]}
          value={fit}
          onChange={setFit}
        />
      </div>
      <p className="admin-page-preview__note">
        Your unsaved changes show here as you type.{config.features?.events === true ? '' : ' Buttons show only when registration has a link or the pitch call is open.'}
      </p>
      <div ref={regionRef} role="region" aria-label="Coming-soon page preview" tabIndex={0} className="admin-page-preview__region">
        <AuthContext.Provider value={frameAuth}>
          <EventConfigContext.Provider value={frameConfig}>
            <PreviewFrame
              key={width}
              path="/"
              scopeId={SCOPE_ID}
              onReady={setRoot}
              width={viewport.width}
              height={viewport.height}
              scale={scale}
              fitHeight
              identification={`coming-soon page at ${viewport.name} width`}
              title="Coming-soon page preview"
            >
              <ComingSoon />
            </PreviewFrame>
          </EventConfigContext.Provider>
        </AuthContext.Provider>
      </div>
      {children}
    </section>
  );
}
