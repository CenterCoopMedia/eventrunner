// Preview a page before it is saved or published (#1451).
//
// The frame draws the real public routes at the page's address, in the
// site's theme, from a content value that swaps in the editor's unsaved page
// (admin/pagePreviewContent.js). It is a picture of the page: the frame is
// inert, so its links cannot navigate and nothing inside it takes focus. The
// region around it scrolls, by pointer or by keyboard.
import { useState } from 'react';
import ContentContext from '../../contexts/ContentContext.jsx';
import ModalShell from './media/ModalShell.jsx';
import { ControlGroup, PreviewFrame } from './ThemeProof.jsx';
import { usePublicThemeScope } from '../usePublicThemeScope.js';

const VIEWPORTS = {
  desktop: { name: 'desktop', width: 1280, height: 800, scale: 0.8 },
  phone: { name: 'phone', width: 390, height: 844, scale: 1 },
};

/**
 * @param {{ content: object, path: string, label: string, onClose: () => void,
 *   returnFocusRef?: { current: HTMLElement|null } }} props
 */
export default function PagePreviewDialog({ content, path, label, onClose, returnFocusRef }) {
  const [width, setWidth] = useState('desktop');
  const [root, setRoot] = useState(null);
  usePublicThemeScope(root, 'admin-page-preview');
  const viewport = VIEWPORTS[width];
  const name = label?.trim() || 'Untitled';
  return (
    <ModalShell
      wide
      title={`Preview: ${name}`}
      description="The page as visitors would see it, with your unsaved changes and each block's newest saved draft. Nothing is saved or published."
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      <ControlGroup
        label="Screen width"
        options={[{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }]}
        value={width}
        onChange={setWidth}
      />
      <div
        role="region"
        aria-label={`${name} page preview`}
        tabIndex={0}
        className="mt-sm max-h-[70dvh] overflow-auto"
      >
        <ContentContext.Provider value={content}>
          <PreviewFrame
            key={width}
            path={path}
            scopeId="admin-page-preview"
            onReady={setRoot}
            width={viewport.width}
            height={viewport.height}
            scale={viewport.scale}
            fitHeight
            identification={`${name} page at ${viewport.name} width`}
            title={`${name} page preview`}
          />
        </ContentContext.Provider>
      </div>
    </ModalShell>
  );
}
