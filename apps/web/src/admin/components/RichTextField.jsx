// The formatted text editor. Quill stays outside the public entry and the forms'
// own chunks: it loads when a form first shows such a field. Until then its
// frame stands there with the stored text, at the editor's own height, so the
// fields under it do not move when it arrives (#2318).
import { Suspense, lazy, useMemo } from 'react';
import HelpTooltip from './HelpTooltip.jsx';
import { fieldHintClass, fieldLabelClass } from './formControls.jsx';
import { sanitizeHtml } from '../../lib/sanitizeHtml.js';
import './adminInteraction.css';
import './RichTextEditor.css';

const RichTextEditor = lazy(() => import('./RichTextEditor.jsx'));

// The toolbar's groups by number of icon buttons; 0 is the text style menu. The
// room wraps as the toolbar does, so keep it equal to the groups in the editor.
const GROUPS = [2, 0, 3, 1, 2, 1];

function EditorRoom({ label, value, help }) {
  const html = useMemo(() => sanitizeHtml(value ?? ''), [value]);
  return (
    <div className="flex flex-col gap-3xs">
      <div className="flex items-center gap-2xs">
        <span className={fieldLabelClass}>{label}</span>
        <span className="invisible contents"><HelpTooltip label={label}>{help}</HelpTooltip></span>
      </div>
      <p className={fieldHintClass}>
        Format selected text with the toolbar. Standard undo, redo, and text-formatting shortcuts also work.
      </p>
      <div className="rounded-admin border-admin-hairline border-admin-rule-control bg-admin-ground-input">
        <div className="admin-format-toolbar border-b-admin-hairline border-admin-rule-control bg-admin-ground-soft p-2xs">
          <div className="admin-format-toolbar__groups invisible">
            {GROUPS.map((buttons, group) => (
              <div key={group} className="admin-format-toolbar__group flex items-center gap-3xs">
                {buttons === 0 ? (
                  <select disabled tabIndex={-1} className="min-h-admin-control rounded-admin border-admin-hairline px-2xs font-admin-ui text-admin-sm">
                    <option>Paragraph</option>
                    <option>Heading 2</option>
                  </select>
                ) : Array.from({ length: buttons }, (_, index) => <span key={index} className="admin-icon-control" />)}
              </div>
            ))}
          </div>
        </div>
        {/* Inert: a link in the text would leave the form. The editor drops the spaces between blocks. */}
        <div inert="" className="admin-rich-text whitespace-normal" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
      <p role="status" className={fieldHintClass}>Loading formatted text editor…</p>
      {/* The editor's empty notice line. */}
      <p />
    </div>
  );
}

/** @param {object} props the props of RichTextEditor */
export default function RichTextField(props) {
  return (
    <Suspense fallback={<EditorRoom {...props} />}>
      <RichTextEditor {...props} />
    </Suspense>
  );
}
