import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import ActionMenu from './ActionMenu.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import HelpTooltip from './HelpTooltip.jsx';
import { BELOW } from './useControlTooltip.js';
import { useEditHoldLocked } from '../editHoldContext.js';
import Quill, { Delta } from 'quill/core.js';
import { BlockEmbed } from 'quill/blots/block.js';
import Bold from 'quill/formats/bold.js';
import Italic from 'quill/formats/italic.js';
import Underline from 'quill/formats/underline.js';
import Strike from 'quill/formats/strike.js';
import Link from 'quill/formats/link.js';
import Header from 'quill/formats/header.js';
import List from 'quill/formats/list.js';
import Blockquote from 'quill/formats/blockquote.js';
import CodeBlock, { Code } from 'quill/formats/code.js';
import { isSafeRichTextHref } from 'shared/richText';
import { hasRichTextContent } from 'shared/richTextContent';
import { sanitizeHtml } from '../../lib/sanitizeHtml.js';
import { mapEmbedInput } from '../mapEmbedInput.js';
import { richTextCleanupNotice } from './richTextCleanupNotice.js';
import { observeSize } from '../../lib/observeSize.js';
import './RichTextEditor.css';
import {
  FieldError,
  fieldHintClass,
  fieldLabelClass,
  inputClass,
  linkButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';

// Quill 2.0.3's HTML exporter has a published advisory involving its
// formula and video blots. This editor never imports or registers those
// blots (or images), limits the runtime to the shared allowlist below, and
// still sanitizes every paste, load, and export. The Functions write seam
// repeats that sanitizer authoritatively before storage.
class SafeLink extends Link {
  static sanitize(value) {
    return isSafeRichTextHref(value) ? value.trim() : '';
  }

  static create(value) {
    const node = super.create(value);
    node.removeAttribute('target');
    if (!isSafeRichTextHref(value)) node.removeAttribute('href');
    return node;
  }
}

class Divider extends BlockEmbed {
  static blotName = 'divider';
  static tagName = 'HR';
}

Quill.register(
  {
    'formats/bold': Bold,
    'formats/italic': Italic,
    'formats/underline': Underline,
    'formats/strike': Strike,
    'formats/link': SafeLink,
    'formats/header': Header,
    'formats/list': List,
    'formats/blockquote': Blockquote,
    'formats/code': Code,
    'formats/code-block': CodeBlock,
    'formats/divider': Divider,
  },
  true,
);

const FORMATS = Object.freeze([
  'bold',
  'italic',
  'underline',
  'strike',
  'link',
  'header',
  'list',
  'blockquote',
  'code',
  'code-block',
  'divider',
]);

// Quill binds its shortcuts to Command on Apple devices and Control elsewhere.
const APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const SHORT_KEY = APPLE ? 'Meta' : 'Control';

function shortcutText(keys) {
  return keys.replace('Control', 'Ctrl').replace('Meta', '⌘');
}

// The bar follows Google Docs: undo and redo, the text style menu, bold,
// italic and underline, link, the two lists, and the rest in a More menu.
const BAR_MARKS = Object.freeze([
  { label: 'Bold', format: 'bold', icon: 'bold', shortcut: `${SHORT_KEY}+B` },
  { label: 'Italic', format: 'italic', icon: 'italic', shortcut: `${SHORT_KEY}+I` },
  { label: 'Underline', format: 'underline', icon: 'underline', shortcut: `${SHORT_KEY}+U` },
]);

const LISTS = Object.freeze([
  { label: 'Bulleted list', format: 'list', value: 'bullet', icon: 'bulletList' },
  { label: 'Numbered list', format: 'list', value: 'ordered', icon: 'numberedList' },
]);

const MORE_MARKS = Object.freeze([
  { label: 'Strike', format: 'strike', icon: 'strike' },
  { label: 'Inline code', format: 'code', icon: 'code' },
]);

const MORE_BLOCKS = Object.freeze([
  { label: 'Quote', format: 'blockquote', value: true, icon: 'quote' },
  { label: 'Code block', format: 'code-block', value: true, icon: 'codeBlock' },
]);

const TEXT_STYLES = Object.freeze([
  { label: 'Paragraph', value: '' },
  { label: 'Heading 2', value: '2' },
  { label: 'Heading 3', value: '3' },
  { label: 'Heading 4', value: '4' },
]);

// Shown, never offered: the menu names a line that its buttons styled, or a
// selection of several styles, so choosing Paragraph is always a change.
const SHOWN_STYLES = Object.freeze([
  { label: 'List', value: 'list' },
  { label: 'Quote', value: 'blockquote' },
  { label: 'Code block', value: 'code-block' },
  { label: 'Mixed', value: 'mixed' },
]);

function lineStyle(formats) {
  if (formats.header) return String(formats.header);
  return ['list', 'blockquote', 'code-block'].find((name) => formats[name]) ?? '';
}

// Quill's combined format drops a style that only some lines carry, so read
// each selected line. A divider is a line with no formats at all.
function textStyle(quill, range) {
  const lines = range.length ? quill.getLines(range.index, range.length) : [quill.getLine(range.index)[0]];
  const styles = new Set(lines.filter(Boolean).map((line) => lineStyle(line.formats() ?? {})));
  return styles.size > 1 ? 'mixed' : [...styles][0] ?? '';
}

const toolbarButtonClass =
  'rounded-admin border-admin-hairline border-transparent text-admin-ink ' +
  'hover:border-admin-action-soft-hover hover:bg-admin-action-soft hover:text-admin-ink-link ' +
  'aria-pressed:border-admin-action aria-pressed:bg-admin-action-soft aria-pressed:text-admin-ink-link ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

const textStyleClass =
  'min-h-admin-control rounded-admin border-admin-hairline border-admin-rule-control bg-admin-ground-input ' +
  'px-2xs font-admin-ui text-admin-sm text-admin-ink hover:border-admin-action disabled:cursor-not-allowed disabled:opacity-60';

// Each group draws a rule at its end; the last group in a row hides it.
function markRowEnds(container) {
  const groups = [...container.children];
  groups.forEach((group, index) => {
    const next = groups[index + 1];
    group.toggleAttribute('data-row-end', !next || next.offsetTop > group.offsetTop + group.offsetHeight / 2);
  });
}

function ToolbarGroup({ children }) {
  return <div className="admin-format-toolbar__group flex items-center gap-3xs">{children}</div>;
}

const ToolbarButton = forwardRef(function ToolbarButton({ item, ...props }, ref) {
  return (
    <AdminIconControl
      ref={ref}
      label={item.label}
      icon={item.icon}
      shortcut={item.shortcut ? shortcutText(item.shortcut) : undefined}
      aria-keyshortcuts={item.shortcut}
      placement={BELOW}
      className={`admin-format-button ${toolbarButtonClass}`}
      {...props}
    />
  );
});

const HTML_SOURCE = /^\s*<(?:!--|!doctype\b|\/?[a-z][\w:-]*(?=[\s>]|\/>))/i;
const EMBED_TAG = /<\/?(?:iframe|script|embed|object)(?=[\s/>])/i;

function looksLikeHtmlSource(text) {
  return HTML_SOURCE.test(text) || EMBED_TAG.test(text);
}

function outputHtml(quill) {
  // Quill encodes ordinary spaces next to inline formats as non-breaking
  // spaces. Store regular spaces so opening an unchanged record does not
  // create a whitespace-only draft revision.
  const clean = sanitizeHtml(quill.getSemanticHTML()).replace(/(?:&nbsp;|\u00a0)/g, ' ');
  return hasRichTextContent(clean) ? clean : '';
}

function characterCount(quill) {
  // Quill always ends its document with one structural newline.
  return Array.from(quill.getText().replace(/\n$/, '')).length;
}

function active(format, value, formats) {
  if (value === undefined || value === true) return Boolean(formats[format]);
  return formats[format] === value;
}

/**
 * A controlled editor for the registry's richtext fields. The parent still
 * owns the draft value and the ordinary content-block save flow.
 */
export default function RichTextEditor({ label, value, onChange, onNormalize, error, help, required = false, newMapBlockHref }) {
  const generatedId = useId();
  const editorId = `richtext-${generatedId}`;
  const labelId = `${editorId}-label`;
  const hintId = `${editorId}-hint`;
  const countId = `${editorId}-count`;
  const errorId = `${editorId}-error`;
  const noticeId = `${editorId}-notice`;
  const mountRef = useRef(null);
  const quillRef = useRef(null);
  // A fieldset cannot disable Quill's editing area; a reader's form reads the hold.
  const locked = useEditHoldLocked();
  const callbacksRef = useRef({ onChange, onNormalize });
  const lastValueRef = useRef(null);
  const lastSelectionRef = useRef({ index: 0, length: 0 });
  const linkButtonRef = useRef(null);
  const linkInputRef = useRef(null);
  const mapLinkRef = useRef(null);
  const groupsRef = useRef(null);
  const [formats, setFormats] = useState({});
  const [style, setStyle] = useState('');
  const [count, setCount] = useState(0);
  const [history, setHistory] = useState({ undo: false, redo: false });
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const [linkError, setLinkError] = useState('');
  const [notice, setNotice] = useState('');
  const [storedNotice, setStoredNotice] = useState('');
  const [pastedMapUrl, setPastedMapUrl] = useState('');
  const message = notice || storedNotice;

  callbacksRef.current = { onChange, onNormalize };

  useLayoutEffect(() => {
    const mount = mountRef.current;
    const quill = new Quill(mount, {
      formats: FORMATS,
      modules: { history: { delay: 600, maxStack: 100, userOnly: true } },
      placeholder: 'Write formatted text',
    });
    quillRef.current = quill;
    quill.root.id = editorId;
    quill.root.classList.add('admin-rich-text');
    quill.root.setAttribute('role', 'textbox');
    quill.root.setAttribute('aria-multiline', 'true');
    quill.root.setAttribute('aria-labelledby', labelId);
    if (required) quill.root.setAttribute('aria-required', 'true');

    function updateToolbar(range = quill.getSelection()) {
      const selected = range ?? lastSelectionRef.current;
      setFormats(quill.getFormat(selected));
      setStyle(textStyle(quill, selected));
      setCount(characterCount(quill));
      setHistory({
        undo: quill.history.stack.undo.length > 0,
        redo: quill.history.stack.redo.length > 0,
      });
    }

    const rememberSelection = (range) => {
      if (range) lastSelectionRef.current = range;
      updateToolbar(range);
    };
    const emitValue = (_delta, _old, source) => {
      updateToolbar();
      if (source !== 'user') return;
      const next = outputHtml(quill);
      if (next === lastValueRef.current) return;
      lastValueRef.current = next;
      callbacksRef.current.onChange(next);
    };
    const rejectHtmlPaste = (source) => {
      setNotice('Pasted HTML won’t appear on the page.');
      setPastedMapUrl(mapEmbedInput(source));
    };
    const sanitizePaste = (event) => {
      const pastedText = event.clipboardData?.getData('text/plain') ?? '';
      const pastedHtml = event.clipboardData?.getData('text/html') ?? '';
      const isSource = looksLikeHtmlSource(pastedText);
      setPastedMapUrl('');
      setNotice('');
      if (!pastedHtml && !isSource) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Never let Quill fall back to inserting source markup as plain text,
      // and leave the current selection intact when the paste is rejected.
      if (isSource) {
        rejectHtmlPaste(pastedText);
        return;
      }
      const safeHtml = sanitizeHtml(pastedHtml);
      if (safeHtml !== pastedHtml && !hasRichTextContent(safeHtml)) {
        rejectHtmlPaste(pastedHtml);
        return;
      }
      const pasted = quill.clipboard.convert({ html: safeHtml, text: pastedText });
      // Some clipboards carry escaped source in a formatted HTML fragment.
      const convertedText = pasted.ops.map(({ insert }) => typeof insert === 'string' ? insert : '').join('');
      if (looksLikeHtmlSource(convertedText)) {
        rejectHtmlPaste(convertedText);
        return;
      }
      if (safeHtml !== pastedHtml) setNotice('Unsupported formatting was removed from the pasted text.');
      const range = quill.getSelection() ?? lastSelectionRef.current;
      quill.updateContents(
        new Delta().retain(range.index).delete(range.length).concat(pasted),
        'user',
      );
      quill.setSelection(range.index + pasted.length(), 0, 'silent');
    };
    const tabToMapLink = (event) => {
      if (event.key !== 'Tab' || event.shiftKey || !mapLinkRef.current) return;
      // Quill inserts a literal tab by default, so it would trap focus here.
      event.preventDefault();
      event.stopImmediatePropagation();
      mapLinkRef.current.focus();
    };

    quill.on('selection-change', rememberSelection);
    quill.on('text-change', emitValue);
    quill.root.addEventListener('paste', sanitizePaste, true);
    quill.root.addEventListener('keydown', tabToMapLink, true);
    return () => {
      quill.off('selection-change', rememberSelection);
      quill.off('text-change', emitValue);
      quill.root.removeEventListener('paste', sanitizePaste, true);
      quill.root.removeEventListener('keydown', tabToMapLink, true);
      quillRef.current = null;
      lastValueRef.current = null;
      mount.replaceChildren();
    };
  }, [editorId, labelId, required]);

  useEffect(() => {
    quillRef.current?.enable(!locked);
  }, [locked, editorId, labelId, required]);

  // Adopt the value and its form baseline before the editor can receive input.
  useLayoutEffect(() => {
    const quill = quillRef.current;
    const supplied = value ?? '';
    if (!quill || supplied === lastValueRef.current) return;
    // Not dangerouslyPasteHTML: it moves the focus here, and this editor loads
    // while a person can already be typing in another field.
    quill.setContents(quill.clipboard.convert({ html: sanitizeHtml(supplied), text: '' }), 'silent');
    quill.history.clear();
    const normalized = outputHtml(quill);
    lastValueRef.current = normalized;
    setCount(characterCount(quill));
    setFormats(quill.getFormat(lastSelectionRef.current));
    setStyle(textStyle(quill, lastSelectionRef.current));
    setHistory({ undo: false, redo: false });
    setNotice('');
    setPastedMapUrl('');
    setStoredNotice(normalized === supplied ? '' : richTextCleanupNotice(supplied, normalized));
    if (normalized !== supplied) callbacksRef.current.onNormalize?.(supplied, normalized);
  }, [editorId, labelId, required, value]);

  useLayoutEffect(() => {
    const quill = quillRef.current;
    if (!quill) return;
    const describedBy = [help ? `${editorId}-help` : null, hintId, countId, message ? noticeId : null, error ? errorId : null]
      .filter(Boolean)
      .join(' ');
    quill.root.setAttribute('aria-describedby', describedBy);
    if (error) quill.root.setAttribute('aria-invalid', 'true');
    else quill.root.removeAttribute('aria-invalid');
  }, [countId, editorId, error, errorId, help, hintId, message, noticeId, required]);

  useEffect(() => {
    if (linkOpen) linkInputRef.current?.focus();
  }, [linkOpen]);

  useLayoutEffect(() => {
    const groups = groupsRef.current;
    markRowEnds(groups);
    const observer = observeSize(groups, () => markRowEnds(groups));
    return () => observer.disconnect();
  }, []);

  function restoreSelection() {
    const quill = quillRef.current;
    if (!quill) return null;
    quill.setSelection(lastSelectionRef.current, 'silent');
    quill.focus();
    return quill;
  }

  function toggleInline(format) {
    const quill = restoreSelection();
    if (!quill) return;
    const next = !quill.getFormat(lastSelectionRef.current)[format];
    quill.format(format, next, 'user');
  }

  function setBlock(format, value) {
    const quill = restoreSelection();
    if (!quill) return;
    const current = quill.getFormat(lastSelectionRef.current)[format];
    quill.formatLine(
      lastSelectionRef.current.index,
      Math.max(lastSelectionRef.current.length, 1),
      format,
      current === value ? false : value,
      'user',
    );
  }

  // Focus stays in the menu: on some platforms each arrow key in a closed
  // select is a change, so the next arrow must still reach the menu. Quill
  // focuses itself while it formats, because the page selection is still
  // in the editor, so the menu takes the focus back.
  function setTextStyle(level, menu) {
    const quill = quillRef.current;
    if (!quill) return;
    quill.formatLine(
      lastSelectionRef.current.index,
      Math.max(lastSelectionRef.current.length, 1),
      { header: level ? Number(level) : false, list: false, blockquote: false, 'code-block': false },
      'user',
    );
    menu.focus({ preventScroll: true });
  }

  function insertDivider() {
    const quill = restoreSelection();
    if (!quill) return;
    const index = lastSelectionRef.current.index;
    quill.insertEmbed(index, 'divider', true, 'user');
    quill.setSelection(index + 1, 0, 'silent');
  }

  function openLink() {
    const quill = quillRef.current;
    const current = quill?.getFormat(lastSelectionRef.current)?.link;
    setLinkValue(typeof current === 'string' ? current : '');
    setLinkError('');
    setLinkOpen(true);
  }

  function closeLink() {
    setLinkOpen(false);
    setLinkError('');
    linkButtonRef.current?.focus();
  }

  function applyLink() {
    if (!isSafeRichTextHref(linkValue)) {
      setLinkError('Enter a relative link or an address that starts with http, https, mailto, or tel.');
      return;
    }
    restoreSelection()?.format('link', linkValue.trim(), 'user');
    closeLink();
  }

  function removeLink() {
    restoreSelection()?.format('link', false, 'user');
    closeLink();
  }

  function changeHistory(direction) {
    const quill = quillRef.current;
    if (!quill) return;
    quill.focus();
    quill.history[direction]();
  }

  return (
    <div className="flex flex-col gap-3xs">
      <div className="flex items-center gap-2xs"><label id={labelId} htmlFor={editorId} className={fieldLabelClass}>
        {label}
      </label><HelpTooltip label={label} id={`${editorId}-help`}>{help}</HelpTooltip></div>
      <p id={hintId} className={fieldHintClass}>
        Format selected text with the toolbar. Standard undo, redo, and text-formatting shortcuts also work.
      </p>
      <div
        className={`rounded-admin border-admin-hairline bg-admin-ground-input ${
          error ? 'border-admin-rule-alarm' : 'border-admin-rule-control'
        }`}
      >
        <div
          className="admin-format-toolbar border-b-admin-hairline border-admin-rule-control bg-admin-ground-soft p-2xs"
          role="toolbar"
          aria-label={`${label} formatting`}
          aria-controls={editorId}
        >
          <div ref={groupsRef} className="admin-format-toolbar__groups">
            <ToolbarGroup>
              <ToolbarButton
                item={{ label: 'Undo', icon: 'undo', shortcut: `${SHORT_KEY}+Z` }}
                disabled={!history.undo}
                onClick={() => changeHistory('undo')}
              />
              <ToolbarButton
                item={{ label: 'Redo', icon: 'redo', shortcut: `${SHORT_KEY}+Shift+Z` }}
                disabled={!history.redo}
                onClick={() => changeHistory('redo')}
              />
            </ToolbarGroup>
            <ToolbarGroup>
              <select
                className={textStyleClass}
                aria-label="Text style"
                value={style}
                onChange={(event) => setTextStyle(event.target.value, event.target)}
              >
                {TEXT_STYLES.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
                {SHOWN_STYLES.map((option) => (
                  <option key={option.value} value={option.value} disabled hidden>{option.label}</option>
                ))}
              </select>
            </ToolbarGroup>
            <ToolbarGroup>
              {BAR_MARKS.map((item) => (
                <ToolbarButton
                  key={item.format}
                  item={item}
                  aria-pressed={active(item.format, true, formats)}
                  onClick={() => toggleInline(item.format)}
                />
              ))}
            </ToolbarGroup>
            <ToolbarGroup>
              <ToolbarButton
                ref={linkButtonRef}
                item={{ label: 'Link', icon: 'link' }}
                aria-pressed={active('link', true, formats)}
                aria-expanded={linkOpen}
                onClick={openLink}
              />
            </ToolbarGroup>
            <ToolbarGroup>
              {LISTS.map((item) => (
                <ToolbarButton
                  key={item.value}
                  item={item}
                  aria-pressed={active(item.format, item.value, formats)}
                  onClick={() => setBlock(item.format, item.value)}
                />
              ))}
            </ToolbarGroup>
            <ToolbarGroup>
              <ActionMenu
                label="More formatting"
                buttonClassName={toolbarButtonClass}
                items={[
                  ...MORE_MARKS.map((item) => ({
                    label: item.label, icon: item.icon, checked: active(item.format, true, formats),
                    onSelect: () => toggleInline(item.format),
                  })),
                  ...MORE_BLOCKS.map((item) => ({
                    label: item.label, icon: item.icon, checked: active(item.format, item.value, formats),
                    onSelect: () => setBlock(item.format, item.value),
                  })),
                  { label: 'Divider', icon: 'divider', onSelect: insertDivider },
                ]}
              />
            </ToolbarGroup>
          </div>
        </div>
        {linkOpen ? (
          <div className="flex flex-wrap items-end gap-xs border-b-admin-hairline border-admin-rule-control bg-admin-ground-raised p-xs">
            <div className="min-w-64 flex-1">
              <div className="flex items-center gap-2xs"><label htmlFor={`${editorId}-link`} className={fieldLabelClass}>Link address</label><HelpTooltip label="Link address" id={`${editorId}-link-help`}>Enter the full web address or a page address such as /travel.</HelpTooltip></div>
              <input
                ref={linkInputRef}
                id={`${editorId}-link`}
                type="url"
                className={inputClass}
                value={linkValue}
                aria-invalid={linkError ? 'true' : undefined}
                aria-describedby={[`${editorId}-link-help`, linkError ? `${editorId}-link-error` : null].filter(Boolean).join(' ')}
                onChange={(event) => {
                  setLinkValue(event.target.value);
                  setLinkError('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    applyLink();
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    closeLink();
                  }
                }}
              />
              <FieldError id={`${editorId}-link-error`} message={linkError} />
            </div>
            <button type="button" className={secondaryButtonClass} onClick={applyLink}>
              Apply link
            </button>
            <button type="button" className={secondaryButtonClass} onClick={removeLink}>
              Remove link
            </button>
            <button type="button" className={secondaryButtonClass} onClick={closeLink}>
              Cancel
            </button>
          </div>
        ) : null}
        <div ref={mountRef} />
      </div>
      <p id={countId} className={fieldHintClass}>
        {count.toLocaleString()} {count === 1 ? 'character' : 'characters'}
      </p>
      <p id={noticeId} role="status" className="text-admin-sm text-admin-state-caution">
        {message}
      </p>
      {newMapBlockHref && pastedMapUrl ? (
        <a
          ref={mapLinkRef}
          className={linkButtonClass}
          href={`${newMapBlockHref}?${new URLSearchParams({ mapEmbed: pastedMapUrl })}`}
          target="_blank"
          rel="noopener"
        >
          Add a Map block with this map<span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
      <FieldError id={errorId} message={error} />
    </div>
  );
}
