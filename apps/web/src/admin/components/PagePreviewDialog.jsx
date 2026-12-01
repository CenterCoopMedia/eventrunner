// Preview a page before it is saved or published (#1451).
//
// The frame draws the real public routes at the page's address, in the
// site's theme, from a content value that swaps in the editor's unsaved page
// (admin/pagePreviewContent.js). It is a picture of the page: the frame is
// inert, so its links cannot navigate and nothing inside it takes focus. The
// region around it scrolls, by pointer or by keyboard.
import { useMemo, useState } from 'react';
import { contentLanguages } from 'shared/contentLanguages';
import ContentContext from '../../contexts/ContentContext.jsx';
import EventConfigContext, { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import { projectContent } from '../../contexts/PublicLanguageRuntime.jsx';
import { languageLabels } from '../../components/LanguageChoice.jsx';
import ModalShell from './media/ModalShell.jsx';
import { ControlGroup, PreviewFrame } from './ThemeProof.jsx';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import './pagePreview.css';

// The preview opens in the site's first language, as its visitors first see
// it, and a bilingual site's preview draws the language selector and the
// Spanish fallback notice (#1465). The public language runtime is not
// mounted here: it writes the document language and the visitor's saved
// choice, and both belong to the admin. Its pure projection and the Spanish
// interface words are enough; the dialog's own Language control switches the
// preview, because the frame itself is inert.
const spanishText = (_en, es) => es;

const VIEWPORTS = {
  desktop: { name: 'desktop', width: 1280, height: 800, scale: 0.8 },
  phone: { name: 'phone', width: 390, height: 844, scale: 1 },
};

/**
 * @param {{ content: object, path: string, label: string, onClose: () => void,
 *   featureGate?: string|null, notes?: string[],
 *   returnFocusRef?: { current: HTMLElement|null } }} props
 *   `featureGate` is the feature a built-in page's route needs. The frame
 *   draws with it on, so a page whose feature is off can still be checked;
 *   `notes` says so, and anything else the preview cannot show.
 */
export default function PagePreviewDialog({ content, path, label, onClose, featureGate = null, notes = [], returnFocusRef }) {
  const config = useEventConfig();
  const { available, default: firstLanguage } = contentLanguages(config.eventConfig);
  const [language, setLanguage] = useState(firstLanguage);
  const languageValue = useMemo(() => ({
    ...englishLanguage,
    language,
    available,
    text: language === 'es' ? spanishText : englishLanguage.text,
    select: (next) => { if (available.includes(next)) setLanguage(next); },
  }), [language, available]);
  const shown = useMemo(
    () => (language === 'es' ? projectContent(content, config.eventConfig) : content),
    [language, content, config.eventConfig],
  );
  const frameConfig = useMemo(
    () => (featureGate ? { ...config, features: { ...config.features, [featureGate]: true } } : config),
    [config, featureGate],
  );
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
      {notes.map((note) => (
        <p key={note} className="mb-xs text-admin-sm text-admin-ink-secondary">{note}</p>
      ))}
      <ControlGroup
        label="Screen width"
        options={[{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }]}
        value={width}
        onChange={setWidth}
      />
      {available.length > 1 ? (
        <div className="mt-xs">
          <ControlGroup
            label="Language"
            options={available.map((option) => ({ value: option, label: languageLabels[option] }))}
            value={language}
            onChange={setLanguage}
          />
        </div>
      ) : null}
      <div
        role="region"
        aria-label={`${name} page preview`}
        tabIndex={0}
        className="mt-sm max-h-[70dvh] overflow-auto"
      >
        <EventConfigContext.Provider value={frameConfig}>
          <LanguageContext.Provider value={languageValue}>
            <ContentContext.Provider value={shown}>
              {/* The frame is centered in the area, so a phone-width page does
                  not leave the area's right side empty (#1472). */}
              <div className="mx-auto w-fit">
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
              </div>
            </ContentContext.Provider>
          </LanguageContext.Provider>
        </EventConfigContext.Provider>
      </div>
    </ModalShell>
  );
}
