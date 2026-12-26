// Content editor, step 4 (issue #61): create or edit one cmsContent block's
// VALUE. Maps onto the same two-revision contract AdminPageEditor uses
// (ADR 0001, decision 4; functions/src/cms/content.cjs):
//   • Save draft      → cmsCreateContent (new field) or cmsUpdateContent
//                       (existing field). Never writes the live doc.
//   • Save & publish   → the same call, then cmsPublish
//                       { collection: 'cmsContent', docIds: [docId] }.
//   • Delete          → cmsDeleteContent, removing live + draft together.
//
// The value fields rendered are whatever the chosen block type's registry
// entry (shared/blockTypes) declares — switching block types swaps the field set
// and resets their values, since a stat's `label` and a cta's `label` are
// not the same content. allowedBlocks/maxBlocks are the section's own
// guardrails (set in Pages): the type picker offers only what the section
// allows (widening to show a mismatched existing type, same pattern
// AdminPageEditor's block-type picker uses), and a section already at its
// cap has no "Add block" link pointing here in the first place.
import { heldBlockTypes, sectionBlockTypes, sectionHasRoom } from 'shared/pageEditing';
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useHref, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { isStarterContent } from 'shared/seed';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { secondaryButtonText } from 'shared/theme';
import { secondaryColorReason, secondaryFallbackWarning } from '../secondaryButtonColor.js';
import MapBlock from '../../components/blocks/MapBlock.jsx';
import CtaBlock from '../../components/blocks/CtaBlock.jsx';
import { BUTTON_TEXT_COLORS_FOR, resolveButtonStyle } from 'shared/buttonStyle';
import { usePublicThemeScope } from '../usePublicThemeScope.js';
import { BLOCK_LINKS, leadsToNoPublicPage, switchedOffSectionFor } from '../../lib/linkTargets.js';
import { featureLabel } from '../featureChoices.js';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useDeletedRecord } from '../deletionUndo.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import ContentTranslations from '../components/ContentTranslations.jsx';
import RichTextField from '../components/RichTextField.jsx';
import { createContent } from '../contentCreate.js';
import { contentError, isFieldRefusal } from '../contentError.js';
import { useAdminPages } from '../useAdminPages.js';
import { useAdminContent } from '../useAdminContent.js';
import {
  BLOCK_TYPE_IDS,
  blockTypeFor,
} from 'shared/blockTypes';
import { contentFieldHint, destinationNote } from '../contentFieldHints.js';
import { mapEmbedInput } from '../mapEmbedInput.js';
import {
  blankContent,
  contentBlockTitle,
  contentIdSource,
  editorialFieldLabel,
  previewContentDoc,
  staleFieldDeletions,
  toContentFields,
  toEditableContent,
  validateRequiredContent,
  valueFieldsOf,
} from '../contentDoc.js';
import { REPLACED_IMAGE_NOTE, blockWithReplacedImage, dropsDarkImage, replacesStoredImage } from '../imageReplacement.js';
import DroppedDarkImageNote from '../components/DroppedDarkImageNote.jsx';
import { uniqueEditorialId } from '../editorialId.js';
import { nextStoredOrder } from '../reorder.js';
import { contentEditIsDirty, contentEditSnapshot, createFormBaseline } from '../contentEditState.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import { summarizePublish } from '../publishResult.js';
import ImagePicker from '../components/media/ImagePicker.jsx';
import GalleryFields from '../components/GalleryFields.jsx';
import BlockTypePicker from '../components/BlockTypePicker.jsx';
import { ImagePlacementFields, ImagePlacementPreview } from '../components/media/ImagePlacementEditor.jsx';
import {
  CheckboxField,
  DestructiveConfirm,
  Notice,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextField,
  TextAreaField,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminIconControl from '../components/AdminIconControl.jsx';
import { EditorActionFeedback } from '../components/ActionFeedback.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { blockEditorPath, pageSectionPath } from '../../lib/adminPaths.js';
import { useEditHoldCanSave, useShownWhenHeld } from '../editHoldContext.js';
import { EditHold } from '../editHold.jsx';
import { savedStamp } from '../publishStamps.js';
import { useOpenedVersion } from '../openedVersion.js';

const BUTTON_COLOR_NAMES = {
  accent: 'Brand color',
  'accent-strong': 'Strong brand color',
  ink: 'Text color',
  'ink-muted': 'Muted text color',
  surface: 'Background color',
  'surface-alt': 'Tinted background color',
  'accent-secondary': 'Secondary color',
};

/** A banner's fields that only the picture background uses. */
const BANNER_PICTURE_FIELDS = Object.freeze(['image', 'alt', 'gradient', 'imageSize', 'imageSide']);

/** The required fields a save would refuse, in the editor's words. */
function requiredContentErrors(content) {
  return validateRequiredContent(content).map((item) => ({
    ...item,
    message: item.field === 'blockType' ? 'Choose a content type.'
      : item.field === 'limit' ? 'Enter a whole number of 1 or more, or clear the field.'
        : item.message,
  }));
}

/** What each choice is called in the editor, by block type and field. */
const CHOICE_LABELS = {
  image: {
    size: { full: 'Full width', small: 'Small (320 px)', medium: 'Medium (640 px)', large: 'Large (1280 px)' },
    alignment: { left: 'Left', center: 'Center', right: 'Right' },
  },
  banner: {
    background: { picture: 'Picture beside the text', brand: 'Brand color', gradient: 'Brand gradient', band: 'Band' },
    imageSize: { theme: 'Site default', small: 'Small', medium: 'Medium', large: 'Large' },
    imageSide: { end: 'Right', start: 'Left' },
  },
  cta: {
    size: { standard: 'Standard', small: 'Small', large: 'Large' },
    corners: { theme: 'Site default', square: 'Square', rounded: 'Rounded' },
    color: BUTTON_COLOR_NAMES,
    textColor: BUTTON_COLOR_NAMES,
  },
};

/**
 * A Button block's choices for one field. Text color offers only the colors
 * that stay readable on the chosen button color (shared/buttonStyle), and
 * none on the secondary color, whose text the theme measures.
 */
function choicesFor(blockTypeId, field, values) {
  if (blockTypeId === 'cta' && field.id === 'textColor') {
    return BUTTON_TEXT_COLORS_FOR[resolveButtonStyle(values).color];
  }
  return field.choices;
}

/**
 * The secondary color stays in the Button color list, disabled with the
 * reason, when this theme has no readable text for it (issue #1668).
 */
function choiceOption(blockTypeId, fieldId, choice, secondary) {
  const label = CHOICE_LABELS[blockTypeId]?.[fieldId]?.[choice] ?? choice;
  const reason = blockTypeId === 'cta' && fieldId === 'color' && choice === 'accent-secondary'
    ? secondaryColorReason(secondary) : '';
  return reason ? { value: choice, label: `${label} (${reason})`, disabled: true } : { value: choice, label };
}

/**
 * The Button block as the site draws it, in the site's theme. The example is
 * a picture only: inert, so its link cannot take focus or navigate.
 */
function ButtonPreview({ values }) {
  const [frame, setFrame] = useState(null);
  usePublicThemeScope(frame, 'admin-button-preview');
  const label = typeof values.label === 'string' && values.label.trim() ? values.label : 'Button text';
  return (
    <div className="grid gap-2xs sm:col-span-2">
      <p className="text-admin-sm text-admin-ink-secondary">How the button looks on the site</p>
      <div ref={setFrame} className="bg-surface p-md" inert="" aria-hidden="true">
        <CtaBlock block={{ ...values, label, url: '/', external: false }} />
      </div>
    </div>
  );
}

/**
 * What the public site does with a link that leads nowhere a reader can
 * use: it does not draw it (lib/linkTargets.js). The launch rehearsal saved
 * "Explore the program → /schedule" with the schedule off and the editor
 * said nothing. A link to a hidden page (a fresh site seeds Recap,
 * Guidelines and City guide hidden), or to an address no page has, opens
 * the 404 page, so it is the same case. The save still goes through: the
 * operator may be about to switch the section on or show the page, and the
 * link then appears with no further edit.
 *
 * Returns undefined for a field that is never a link a reader follows, and
 * a string, empty when there is nothing to say, for one that is: the field
 * then keeps its live region (formControls.jsx TextField).
 *
 * @param {string} blockTypeId
 * @param {string} fieldId
 * @param {unknown} value
 * @param {Record<string, boolean>|null|undefined} features
 * @param {Array<object>|null} pageRows useAdminPages rows, null while loading
 * @returns {string|undefined}
 */
function linkTargetWarning(blockTypeId, fieldId, value, features, pageRows) {
  if (fieldId !== BLOCK_LINKS[blockTypeId]?.field) return undefined;
  // A banner keeps its words and loses only its button (lib/linkTargets.js).
  const thing = blockTypeId === 'banner' ? 'button' : 'link';
  const url = typeof value === 'string' ? value.trim() : value;
  const gate = switchedOffSectionFor(url, features);
  if (gate) {
    return `${featureLabel(gate)} is off. This ${thing} is hidden until it is turned on.`;
  }
  // The public site reads the published pages, so this does too.
  const published = pageRows ? pageRows.map((row) => row.live).filter(Boolean) : null;
  if (!leadsToNoPublicPage(url, published, features)) return '';
  const path = url.split(/[?#]/, 1)[0].replace(/\/+$/, '');
  const row = pageRows.find((entry) => (entry.live ?? entry.current)?.path === path);
  const label = (row?.live ?? row?.current)?.label;
  if (row && typeof label === 'string' && label.trim()) {
    return row.live
      ? `The ${label.trim()} page is hidden. The public site does not show this ${thing} until you make the page visible in Pages.`
      : `The ${label.trim()} page is not published. The public site does not show this ${thing} until you publish the page.`;
  }
  return `No page has this address. The public site does not show this ${thing} until a visible page does.`;
}

/** One control per registry field, chosen by the field's declared type. */
function BlockValueFields({ blockTypeId, values, onChange, onNormalize, errorFor, features, pageRows, fixedHero, newMapBlockHref, storedImage = null }) {
  const storedImageUrl = storedImage?.url ?? '';
  // A new picture takes the old one's picture for dark mode with it (imageReplacement.js).
  const droppedDark = blockTypeId === 'image' && dropsDarkImage(storedImage, values);
  const { publicTheme, theme } = useEventConfig();
  const secondaryTheme = publicTheme ?? theme;
  const secondary = useMemo(() => secondaryButtonText(secondaryTheme), [secondaryTheme]);
  const fields = valueFieldsOf(blockTypeId);
  if (!blockTypeFor(blockTypeId)) {
    return (
      <p className="text-admin-sm text-admin-ink-secondary">
        Choose a content type to start writing.
      </p>
    );
  }
  // A gallery's pictures are a list, not one value per field.
  if (blockTypeId === 'gallery') {
    return (
      <div className="admin-content-fields grid gap-sm">
        <GalleryFields values={values} onChange={onChange} errorFor={errorFor} />
      </div>
    );
  }
  return (
    <div className="admin-content-fields grid items-end gap-sm sm:grid-cols-2">
      {fields.filter((field) => field.id !== 'captionMode' && field.id !== 'captionAlign')
        // A banner's picture settings belong only to the picture background.
        .filter((field) => blockTypeId !== 'banner' || !BANNER_PICTURE_FIELDS.includes(field.id)
          || (values.background || 'picture') === 'picture')
        // A site that runs only small events has no venue to use. A block that
        // already uses one keeps the choice, so it can be turned off.
        .filter((field) => field.id !== 'useEventVenue' || features?.events !== true || values.useEventVenue)
        .map((field) => {
        const name = editorialFieldLabel(blockTypeId, field.id);
        // A banner shown only with a picture background needs both picture fields.
        const shownRequired = field.required || field.id === 'useEventVenue'
          || (blockTypeId === 'banner' && ['image', 'alt'].includes(field.id));
        const label = shownRequired ? name : `${name} (optional)`;
        const value = values[field.id];
        const error = errorFor(field.id);
        const hint = blockTypeId === 'map' && field.id === 'address' && features?.events === true
          ? 'Shown below the map.' : contentFieldHint(blockTypeId, field.id);
        if (field.choices) {
          // The home hero sizes its own picture.
          if (fixedHero && blockTypeId === 'image') return null;
          const choices = choicesFor(blockTypeId, field, values);
          if (choices.length === 0) return null;
          return (
            <SelectField key={field.id} label={name} hint={hint} error={error}
              value={choices.includes(value) ? value : choices[0]}
              options={choices.map((choice) => choiceOption(blockTypeId, field.id, choice, secondary))}
              warning={blockTypeId === 'cta' && field.id === 'color'
                ? secondaryFallbackWarning(secondary, value === 'accent-secondary') : undefined}
              onChange={(next) => onChange(field.id, next)} />
          );
        }
        if (field.type === 'boolean') {
          return (
            <div key={field.id} className="flex items-center">
              <CheckboxField hint={hint}
                label={label}
                checked={Boolean(value)}
                onChange={(checked) => onChange(field.id, checked)}
              />
            </div>
          );
        }
        if (field.type === 'richtext') {
          return (
            <div key={field.id} className="sm:col-span-2">
              <RichTextField
                label={label}
                value={value}
                onChange={(next) => onChange(field.id, next)}
                onNormalize={(stored, normalized) => onNormalize(field.id, stored, normalized)}
                error={error}
                required={field.required}
                newMapBlockHref={newMapBlockHref}
              />
            </div>
          );
        }
        if (field.type === 'number') {
          return (
            <TextField hint={hint}
              key={field.id}
              label={label}
              type="number"
              value={value}
              onChange={(next) => onChange(field.id, next)}
              error={error}
            />
          );
        }
        if (field.type === 'url') {
          if (blockTypeId === 'map') {
            if (values.useEventVenue) return null;
            return (
              <div key={field.id} className="sm:col-span-2">
                <TextAreaField
                  label={label}
                  hint={hint}
                  value={value}
                  required
                  onChange={(next) => onChange(field.id, mapEmbedInput(next) || next)}
                  error={error}
                  rows={2}
                />
              </div>
            );
          }
          // Only the home hero draws a picture for dark mode (#2055). It
          // shares the day picture's description, so a pick leaves alt.
          if (blockTypeId === 'image' && field.id === 'darkUrl') {
            if (!fixedHero) return null;
            return (
              <div key={field.id} className="sm:col-span-2">
                <ImagePicker hint={hint} label={label} folder="cms-images" value={droppedDark ? '' : value}
                  onChange={(next) => onChange(field.id, next)}
                  onSelectionChange={(next) => onChange(field.id, next)}
                  error={error} />
                {droppedDark ? (
                  <DroppedDarkImageNote onRestore={() => {
                    onChange('url', storedImage.url);
                    onChange('alt', storedImage.alt ?? '');
                  }} />
                ) : null}
              </div>
            );
          }
          // Only the image block's `url` and a banner's `image` name a
          // Storage object path — route them through the media
          // library picker, exactly as AdminBranding's logo slots do. cta and
          // link_group's `url` are real external links and stay plain text
          // inputs.
          if ((blockTypeId === 'image' && field.id === 'url') || (blockTypeId === 'banner' && field.id === 'image')) {
            return (
              <div key={field.id} className="sm:col-span-2">
                <ImagePicker hint={hint}
                  label={label}
                  folder="cms-images"
                  value={value}
                  onChange={(next) => onChange(field.id, next)}
                  onSelectionChange={(next, libraryAlt) => {
                    onChange(field.id, next);
                    onChange('alt', libraryAlt);
                  }}
                  error={error}
                />
                {replacesStoredImage(storedImageUrl, value) ? <p className="mt-2xs text-admin-sm">{REPLACED_IMAGE_NOTE}</p> : null}
              </div>
            );
          }
          return (
            <TextField hint={hint}
              key={field.id}
              label={label}
              type="url"
              value={value}
              onChange={(next) => onChange(field.id, next)}
              error={error}
              warning={linkTargetWarning(blockTypeId, field.id, value, features, pageRows) || destinationNote(value)}
            />
          );
        }
        return (
          <TextField hint={hint}
            key={field.id}
            label={label}
            value={value}
            required={blockTypeId === 'map' && field.required}
            onChange={(next) => onChange(field.id, next)}
            error={error}
          />
        );
      })}
      {blockTypeId === 'image' ? <ImagePlacementFields values={values} onChange={onChange} errorFor={errorFor} /> : null}
    </div>
  );
}

/** Plain text as one escaped paragraph of rich text. */
function plainTextAsParagraph(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<p>${escaped}</p>`;
}

function shortTextAsRichText(shortText) {
  const spanish = shortText.translations?.es?.value;
  return {
    ...shortText,
    blockType: 'richtext',
    values: { ...shortText.values, value: plainTextAsParagraph(shortText.values?.value) },
    ...(typeof spanish === 'string' && spanish
      ? { translations: { ...shortText.translations, es: { ...shortText.translations.es, value: plainTextAsParagraph(spanish) } } }
      : {}),
  };
}

function textDraftKey(form) {
  if (!form) return null;
  const { values, translations } = contentEditSnapshot('', form);
  return JSON.stringify({ values, translations });
}

/**
 * @param {{ mode: 'create'|'edit', workspace?: { paneSwitch: import('react').ReactNode,
 *   preview: import('react').ReactNode, pane: 'edit'|'preview',
 *   onDraftChange?: (doc: object|null) => void, onShowEdit?: () => void } | null }} props
 *   `workspace` comes from the page editor (redesign slice A2): the block's
 *   panels then sit in the outline pane beside the page preview.
 */
/** How contentError names this block's fields. */
const errorWords = (blockType) => ({
  labels: Object.fromEntries(valueFieldsOf(blockType).map((field) => [field.id, editorialFieldLabel(blockType, field.id)])),
  named: { blockType: 'Content type', images: 'Picture' },
});

export default function AdminContentBlockEditor({ mode, workspace = null }) {
  const { pageId, sectionId, field: fieldParam } = useParams();
  const { key, search } = useLocation();
  const navigate = useNavigate();
  const newBlockHref = useHref('../_new', { relative: 'path' });
  const canSavePage = useEditHoldCanSave();
  const [searchParams] = useSearchParams();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { eventConfig, features } = useEventConfig();
  const { rows: pageRows, findRow: findPage, loading: pagesLoading } = useAdminPages();
  const {
    rows: contentRows,
    ready: contentReady,
    error: contentListenerError,
  } = useAdminContent();

  const page = findPage(pageId);
  const section = (page?.current?.sections ?? []).find((candidate) => candidate.id === sectionId);
  // Stable reference across renders (unless the section's own list changes)
  // so the create-defaults effect below does not re-run every render.
  const allowed = useMemo(() => sectionBlockTypes(page?.current, section, BLOCK_TYPE_IDS), [page, section]);
  const canAddMap = section && allowed.includes('map') && contentReady && (
    sectionHasRoom(page?.current, section, heldBlockTypes(contentRows.filter((row) => row.current?.section === sectionId), page?.current, section), 'map')
  );
  const existingRow =
    mode === 'edit'
      ? contentRows.find(
          (row) => row.current?.section === sectionId && row.current?.field === fieldParam,
        )
      : null;

  const version = useOpenedVersion(existingRow);
  const { open: openVersion } = version;

  const [fieldId, setFieldId] = useState(mode === 'edit' ? fieldParam ?? '' : '');
  const [content, setContent] = useState(() => blankContent());
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(null);
  const [status, setStatus] = useState('');
  const [savedDocId, setSavedDocId] = useState(null);
  const [resumeQueueId, setResumeQueueId] = useState(null);
  const [settingsChosen, setSettingsOpen] = useState(mode !== 'edit');
  const settingsOpen = useShownWhenHeld(settingsChosen);
  const [savedEdit, setSavedEdit] = useState(null);
  const errorRef = useRef(null);
  const unsaved = contentEditIsDirty(savedEdit, fieldId, content);
  const localDraft = useEditorDraftRecovery({
    docPath: 'cmsContent/' + (existingRow?.id ?? savedDocId ?? `${sectionId}:new`), revision: existingRow?.current?.updatedAt,
    value: contentEditSnapshot(fieldId, content), baseline: savedEdit, dirty: unsaved, enabled: true,
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: busy !== null, onDiscard: localDraft.discard,
  });
  const formRef = useRef(null);
  const mountedRef = useRef(true);
  // Load the stored revision (or pick a default block type for a fresh
  // create form) once; later listener updates must not clobber an
  // in-progress edit.
  const loadedKeyRef = useRef(null);
  // The block type actually persisted server-side (from the loaded doc, or
  // the last successful save) — the reference point for clearing a PRIOR
  // type's stale fields when the operator switches types and saves again.
  const savedBlockTypeRef = useRef(null);
  // Keep the words and translations from each text type while trying another type.
  const textDraftsRef = useRef({ text: null, richtext: null });
  // The type the editor adopted or last saved, for the picker: a live
  // update from another session does not move it (issue #1184).
  const [baseType, setBaseType] = useState(null);
  const editConflict = useEditConflict();
  const { adopt } = editConflict;
  const lastPublishRef = useRef(false);

  const fillFrom = useCallback((doc) => {
    const nextField = doc?.field ?? fieldParam ?? '';
    const editable = toEditableContent(doc, doc?.blockType);
    setFieldId(nextField);
    setContent(editable);
    setSavedEdit(contentEditSnapshot(nextField, editable));
    savedBlockTypeRef.current = doc?.blockType ?? null;
    setBaseType(doc?.blockType ?? null);
    textDraftsRef.current = { text: null, richtext: null };
    adopt(doc);
  }, [fieldParam, adopt]);

  useEffect(() => {
    if (mode !== 'edit') return;
    // Wait for BOTH cmsContent revision listeners, not just whichever
    // arrives first: if the live listener reports before the drafts one,
    // existingRow is already truthy (live-only) while the actual dirty
    // draft is still in flight. Adopting from the live doc here would then
    // never be revisited once the draft lands (the key guard below is a
    // one-shot), so a later "Save draft" would overwrite the operator's
    // real unpublished changes with the stale published content.
    if (!contentReady) return;
    const key = `${sectionId}__${fieldParam}`;
    if (loadedKeyRef.current === key) return;
    if (!existingRow) return;
    loadedKeyRef.current = key;
    fillFrom(existingRow.draft ?? existingRow.live);
    openVersion(existingRow);
  }, [mode, sectionId, fieldParam, existingRow, contentReady, fillFrom, openVersion]);

  useEffect(() => {
    if (existingRow && existingRow.id === savedDocId) setSavedDocId(null);
  }, [existingRow, savedDocId]);

  useEffect(() => {
    // A brand-new block starts with no type chosen; once the section's
    // allowed list is actually known (waiting out pagesLoading — otherwise
    // this would lock in the bare registry fallback before the section's
    // own allowedBlocks has ever arrived), default to its first allowed
    // type, or the whole registry for a custom section. Only once,
    // and only if the operator has not already picked one.
    if (mode !== 'create') return;
    if (loadedKeyRef.current === 'create-defaults') return;
    if (pagesLoading || !contentReady) return;
    // A section's own type (an FAQ item in the FAQ list) still leads: its
    // listed types on older sites, else the type of its starter block.
    const own = [...(section?.allowedBlocks ?? []), ...(section?.defaultBlocks ?? []).map((entry) => entry.blockType)];
    const mapUrl = canAddMap ? mapEmbedInput(searchParams.get('mapEmbed') ?? '') : '';
    const first = own.find((type) => allowed.includes(type)) ?? allowed[0] ?? BLOCK_TYPE_IDS[0];
    // New blocks are Text where the section takes it (issue #1184).
    const fallback = mapUrl
      ? 'map'
      : (first === 'text' && (allowed.length === 0 || allowed.includes('richtext')) ? 'richtext' : first);
    const baseline = createFormBaseline({ fieldId, content, fallbackType: fallback });
    loadedKeyRef.current = 'create-defaults';
    setSavedEdit(baseline.snapshot);
    if (baseline.nextContent) {
      const next = baseline.nextContent;
      setContent(mapUrl ? { ...next, values: { ...next.values, embedUrl: mapUrl } } : next);
    }
  }, [mode, allowed, section, pagesLoading, contentReady, canAddMap, searchParams, content, fieldId]);

  useEffect(() => {
    // Strict mode runs this cleanup once during development, then the setup
    // again. The flag has to come back, or a later save skips its result.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const form = formRef.current;
    if (!form) return undefined;
    if (leaveGuard.pending) form.setAttribute('inert', '');
    else form.removeAttribute('inert');
    return () => form.removeAttribute('inert');
  }, [leaveGuard.pending]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // Refused saves since the last one sent. The required fields are checked
  // as they change until then.
  const [attempt, setAttempt] = useState(0);
  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of [...(attempt > 0 ? requiredContentErrors(content) : []), ...(error?.fieldErrors ?? [])]) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [attempt, content, error]);
  const errorFor = (name) => fieldErrors.get(name);

  useEffect(() => {
    if (['field', 'blockType', 'order', 'visible', 'section'].some((field) => fieldErrors.has(field))) {
      setSettingsOpen(true);
    }
  }, [fieldErrors]);

  // In the page editor, the preview beside this block draws the form as it
  // stands, before any save (redesign slice A2).
  const previewFieldId = (mode === 'edit' || savedDocId !== null) ? fieldParam ?? fieldId : fieldId;
  const previewDoc = workspace && content.blockType
    ? previewContentDoc(content, { section: sectionId, field: previewFieldId || '_new', stored: existingRow?.current, unchanged: !unsaved })
    : null;
  const previewKey = previewDoc ? JSON.stringify(previewDoc) : null;
  const reportPreview = workspace?.onDraftChange;
  const reportPreviewRef = useRef(reportPreview);
  reportPreviewRef.current = reportPreview;
  useEffect(() => {
    reportPreviewRef.current?.(previewKey ? JSON.parse(previewKey) : null);
  }, [previewKey]);
  useEffect(() => () => reportPreviewRef.current?.(null), []);

  // Show the loading state until BOTH revisions have reported AND this
  // doc's adoption effect has actually run — not just until `existingRow`
  // is truthy, which the live listener alone can satisfy while the dirty
  // draft is still in flight (see the adoption effect above).
  const adopted = loadedKeyRef.current === `${sectionId}__${fieldParam}`;
  if (mode === 'edit' && !adopted) {
    if (!contentReady && contentListenerError) {
      return (
        <Notice
          tone="caution"
          message="This block could not load. Check your connection and try again."
        />
      );
    }
    if (pagesLoading || !contentReady || existingRow) {
      return <AdminLoadingState recover label="Loading block…" />;
    }
  }
  if (mode === 'create' && !contentReady) {
    if (contentListenerError) {
      return (
        <Notice
          tone="caution"
          message="Content could not load. Check your connection and try again."
        />
      );
    }
    return <AdminLoadingState recover label="Loading block…" />;
  }
  if (!pagesLoading && (!page || !section)) {
    return (
      <AdminEmptyState
        title="No such section"
        description="This section is no longer available. Choose another section."
        action={
          <Link to={pageId ? `/admin/pages/${encodeURIComponent(pageId)}` : '/admin/pages'} className={primaryButtonClass}>
            Back to the page
          </Link>
        }
      />
    );
  }
  if (mode === 'edit' && !pagesLoading && contentReady && !existingRow && savedDocId === null) {
    return (
      <AdminEmptyState
        title="No such block"
        description="This block is no longer available. Choose another block."
        action={
          <Link to={pageSectionPath(pageId, sectionId)} className={primaryButtonClass}>
            Back to the page
          </Link>
        }
      />
    );
  }

  const isExisting = mode === 'edit' || savedDocId !== null;
  const currentRow = existingRow ?? contentRows.find((row) => row.id === savedDocId) ?? null;
  const currentFieldId = isExisting ? fieldParam ?? fieldId : fieldId;

  function changeBlockType(nextType) {
    if (content.blockType === nextType) return;
    const drafts = textDraftsRef.current;
    if (content.blockType === 'text') {
      const richText = drafts.richtext;
      if (richText) {
        // A save can clear the Short text snapshot while a newer Text draft survives.
        const previousShort = drafts.text ?? (savedEdit?.blockType === 'text' ? savedEdit : null);
        // Only the language edited in Short text supersedes its Text draft.
        const englishChanged = content.values.value !== (previousShort?.values.value ?? '');
        const spanishChanged = content.translations?.es?.value !== previousShort?.translations?.es?.value;
        const converted = shortTextAsRichText(content);
        drafts.richtext = {
          ...richText,
          values: englishChanged ? converted.values : richText.values,
          ...(spanishChanged ? { translations: converted.translations } : {}),
        };
      }
      drafts.text = content;
    } else if (content.blockType === 'richtext') {
      drafts.richtext = content;
    }
    const restored = nextType === 'richtext' ? drafts.richtext ?? (drafts.text && shortTextAsRichText(drafts.text))
      : nextType === 'text' ? drafts.text : null;
    setContent((current) => {
      const placement = { order: current.order, visible: current.visible };
      if (restored) return { ...restored, ...placement };
      return {
        ...blankContent(nextType),
        ...placement,
        ...(Object.hasOwn(current, 'translations') ? { translations: {} } : {}),
      };
    });
  }

  function changeValue(name, value) {
    setContent((current) => {
      const values = { ...current.values, [name]: value };
      // A text color the new button color cannot carry goes back to that
      // color's default, so the editor never holds a pair the server refuses.
      if (current.blockType === 'cta' && name === 'color'
        && values.textColor
        && !(BUTTON_TEXT_COLORS_FOR[values.color] ?? BUTTON_TEXT_COLORS_FOR[resolveButtonStyle(values).color]).includes(values.textColor)) {
        values.textColor = '';
      }
      if (name === 'useEventVenue' && value && !values.label.trim()) {
        const venueName = eventConfig?.venue?.name;
        if (typeof venueName === 'string' && venueName.trim()) values.label = `Map of ${venueName.trim()}`;
      }
      return { ...current, values };
    });
  }

  function normalizeRichText(name, stored, normalized, language) {
    const normalize = (form) => {
      if (!form || form.blockType !== content.blockType) return form;
      const values = language ? form.translations?.[language] : form.values;
      if (values?.[name] !== stored) return form;
      const updated = { ...values, [name]: normalized };
      return language
        ? { ...form, translations: { ...form.translations, [language]: updated } }
        : { ...form, values: updated };
    };
    // Use the editor's normalized value on both sides of the dirty check.
    // The raw-value check preserves a saved baseline when an edited value
    // is loaded again, for example after switching between block types.
    setSavedEdit(normalize);
    setContent(normalize);
  }

  async function save({ publish }) {
    if (busy !== null) return;
    const textDraftsAtSave = { ...textDraftsRef.current };
    setStatus('');
    // Give immediate field feedback before the server repeats the same
    // required-field contract at the write boundary. The page's own list
    // replaces the server's list of fields; a notice of what was stored stays.
    if (requiredContentErrors(content).length > 0) {
      if (isFieldRefusal(error) && !errorTitle) setError(null);
      setAttempt((count) => count + 1);
      // A phone may be showing the preview: the refused fields are in the edit pane.
      workspace?.onShowEdit?.();
      return;
    }
    setAttempt(0);
    setError(null);
    setErrorTitle(undefined);
    setResumeQueueId(null);
    let nextFieldId = String(fieldId ?? '').trim();
    if (!isExisting && !nextFieldId) {
      const taken = new Set();
      for (const row of contentRows) {
        if (row.current?.section === sectionId && row.current?.field) taken.add(row.current.field);
      }
      nextFieldId = uniqueEditorialId(contentIdSource(content), taken, content.blockType || 'block');
      setFieldId(nextFieldId);
    }
    if (!isExisting && !contentReady) {
      setError({ message: 'Wait until content has loaded before saving a new block.' });
      return;
    }
    let savedContent = content;
    if (!isExisting && savedContent.order === '') {
      const siblings = contentRows.filter((row) => row.current?.section === sectionId);
      savedContent = { ...savedContent, order: nextStoredOrder(siblings) };
      setContent(savedContent);
    }
    // A different picture drops the old one's untouched caption, credit and
    // translated descriptions, read against the latest saved block
    // (imageReplacement.js). The form and its saved baseline take the same
    // values, so a later save cannot send the old text again.
    const replaced = blockWithReplacedImage(savedContent, existingRow?.current);
    if (replaced !== savedContent) {
      savedContent = replaced;
      setContent(savedContent);
    }
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    // cmsUpdateContent merges submitted fields onto the prior draft/live
    // doc's fields (functions/src/cms/content.cjs), so switching block
    // types here would otherwise leave the OLD type's now-stale fields
    // (an faq_item's `answer`, a cta's `url`, …) stranded on the doc
    // forever — explicitly mark them for deletion instead.
    const fields = {
      ...toContentFields(savedContent),
      ...staleFieldDeletions(savedBlockTypeRef.current, savedContent.blockType),
    };
    const nextEdit = contentEditSnapshot(nextFieldId, savedContent);
    // Leave unchanged translations to the server's merge with the latest draft.
    if (isExisting && !editConflict.unsure('translations') && nextEdit.blockType === savedEdit?.blockType
      && JSON.stringify(nextEdit.translations) === JSON.stringify(savedEdit.translations)) {
      delete fields.translations;
    }
    const request = {
      section: sectionId,
      fields,
      field: nextFieldId,
      visible: savedContent.visible,
    };
    const expected = editConflict.expected(Object.keys(fields), fields, currentRow?.current);
    if (!isExisting) request.pageId = pageId;
    else if (expected) request.expected = expected;
    lastPublishRef.current = publish;
    let stage = 'save';
    try {
      // An already-ran save is reported, so the form stays (#1790).
      const response = isExisting
        ? await call('cmsUpdateContent', request, { alreadyDone: 'report' })
        : await createContent(call, request, expected);
      if (!mountedRef.current) return;
      const docId = response.docId ?? `${sectionId}__${nextFieldId}`;
      if (!isExisting) setSavedDocId(docId);
      loadedKeyRef.current = `${sectionId}__${nextFieldId}`;
      savedBlockTypeRef.current = savedContent.blockType;
      setBaseType(savedContent.blockType);
      // A successful save clears cached drafts, preserving words entered while it ran.
      const drafts = textDraftsRef.current;
      for (const [type, draftAtSave] of Object.entries(textDraftsAtSave)) {
        if (textDraftKey(drafts[type]) === textDraftKey(draftAtSave)) drafts[type] = null;
      }
      setSavedEdit(nextEdit);
      localDraft.saved(nextEdit, contentEditSnapshot(fieldId, content));
      version.saved(response.savedAt);
      editConflict.merge(fields);
      editConflict.clear();
      if (mode === 'create') {
        navigate(`${blockEditorPath(pageId, sectionId, nextFieldId)}${search}`, {
          replace: true, state: { keepScroll: true, createdBlockKey: key },
        });
      }
      if (!publish) {
        setStatus('Draft saved. It is not public until you publish.');
        return;
      }
      stage = 'publish';
      const publishResponse = await call('cmsPublish', {
        collection: 'cmsContent',
        docIds: [docId],
        reviewedAt: savedStamp('cmsContent', docId, response),
      }, { alreadyDone: 'unconfirmed' });
      if (!mountedRef.current) return;
      reportPublish(publishResponse, [docId]);
    } catch (err) {
      if (!mountedRef.current) return;
      editConflict.noteLost(err, fields);
      if (captureUnconfirmed(err)) {
        // The first create that may be stored decides which fields a change of type removes.
        if (!isExisting && !expected) savedBlockTypeRef.current = savedContent.blockType;
        return;
      }
      if (editConflict.capture(err)) {
        // The block is there, so this form updates it from now on.
        if (!isExisting) setSavedDocId(`${sectionId}__${nextFieldId}`);
        return;
      }
      if (stage === 'publish') setErrorTitle('The draft is saved, and it is not published');
      setError(contentError(err, { fallback: stage === 'publish' ? 'Publishing did not finish. Your draft is saved. Try again.' : undefined, ...errorWords(content.blockType) }));
      if (err?.queueId) setResumeQueueId(err.queueId);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }

  /** cmsPublish answers 200 even when it skipped what you asked for. */
  function reportPublish(response, requestedIds) {
    const verdict = summarizePublish(response, 'cmsContent', requestedIds, 'content blocks');
    if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
    version.published();
    setStatus('Published.');
  }

  async function resumePublish() {
    setBusy('publish');
    setError(null);
    setErrorTitle('The draft is saved, and it is not published');
    setStatus('');
    try {
      const response = await call('cmsPublish', { queueId: resumeQueueId }, { alreadyDone: 'unconfirmed' });
      setResumeQueueId(null);
      reportPublish(response, [existingRow?.id ?? savedDocId ?? `${sectionId}__${currentFieldId}`]);
    } catch (err) {
      setError(contentError(err, { ...errorWords(content.blockType) }));
      if (err?.queueId) setResumeQueueId(err.queueId);
    } finally {
      setBusy(null);
    }
  }

  async function remove(expected) {
    setBusy('delete');
    setError(null);
    setErrorTitle(undefined);
    try {
      const deleted = await call('cmsDeleteContent', { section: sectionId, field: currentFieldId, expected });
      reportDeleted({ ...deleted, collection: 'cmsContent', docId: `${sectionId}__${currentFieldId}`, pageId, editorPath: blockEditorPath(pageId, sectionId, currentFieldId) }, pageSectionPath(pageId, sectionId));
    } catch (err) {
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('Could not delete. Try again.');
      setError(contentError(err, { fallback: 'This item could not be deleted. Try again.', ...errorWords(content.blockType) }));
      setBusy(null);
    }
  }

  const settingsPanel = (
    <Panel
      key="settings"
      title={isExisting ? 'Block settings' : 'Content type'}
      className="admin-content-settings"
    >
      {isExisting ? (
        <div className="admin-content-settings-summary">
          <p className="text-admin-sm text-admin-ink-secondary">
            {blockTypeFor(content.blockType)?.label ?? 'Content block'} · {content.visible ? 'Visible' : 'Hidden'}
          </p>
          <AdminIconControl
            label={settingsOpen ? 'Hide block settings' : 'Edit block settings'}
            icon={settingsOpen ? 'close' : 'edit'}
            aria-expanded={settingsOpen}
            aria-controls="admin-content-block-settings"
            onClick={() => setSettingsOpen((open) => !open)}
          />
        </div>
      ) : null}
      <div id="admin-content-block-settings" hidden={isExisting && !settingsOpen}>
        <div className="mt-sm grid gap-sm">
          {/* Mounted only when shown: its examples draw eleven public blocks. */}
          {!isExisting || settingsOpen ? (
            <BlockTypePicker
              value={content.blockType}
              allowed={allowed}
              // Unsaved short text kept for a switch back keeps the option
              // too, even after a save of another type lands.
              savedType={textDraftsRef.current.text ? 'text' : baseType ?? undefined}
              sectionName={section?.label}
              onChange={changeBlockType}
              error={errorFor('blockType')}
            />
          ) : null}
          <div className="flex items-center">
            <CheckboxField
              label="Visible"
              checked={content.visible}
              onChange={(checked) => setContent((current) => ({ ...current, visible: checked }))}
            />
          </div>
        </div>
      </div>
    </Panel>
  );
  const valuePanel = (
    <Panel key="value" title="Content" className="admin-content-value">
      {content.blockType === 'timeline' ? (
        <p className="text-admin-sm text-admin-ink-secondary">
          This block shows published entries from <Link to="/admin/timeline" className="underline">Timeline</Link>.{' '}
          <Link to="/admin/timeline/new/entry" className="underline">Add a timeline entry</Link>
        </p>
      ) : null}
      <BlockValueFields
        blockTypeId={content.blockType}
        values={content.values}
        onChange={changeValue}
        onNormalize={normalizeRichText}
        errorFor={errorFor}
        features={features}
        pageRows={pagesLoading ? null : pageRows}
        fixedHero={sectionId === 'hero' && page?.current?.path === '/'}
        newMapBlockHref={canAddMap ? newBlockHref : undefined}
        storedImage={existingRow?.current?.blockType === 'image' ? existingRow.current : null}
      />
      {content.blockType === 'map' ? (
        <MapBlock block={content.values} preview />
      ) : null}
      {content.blockType === 'cta' ? <ButtonPreview values={content.values} /> : null}
      {content.blockType === 'image' ? (
        <ImagePlacementPreview
          image={{ ...toContentFields(blockWithReplacedImage(content, existingRow?.current)), descriptionOverride: existingRow?.current?.descriptionOverride }}
          hero={sectionId === 'hero' && ['home', 'schedule'].includes(pageId) ? pageId : undefined}
          eventName={eventConfig.name}
        />
      ) : null}
      <ContentTranslations kind="block" record={{ ...content.values, blockType: content.blockType, translations: content.translations }}
        onChange={(translations) => setContent((current) => ({ ...current, translations }))}
        onNormalize={normalizeRichText}
        labels={Object.fromEntries(valueFieldsOf(content.blockType).map((field) => [field.id, editorialFieldLabel(content.blockType, field.id)]))}
        errorFor={errorFor} />
    </Panel>
  );

  const heroImageHold = canSavePage && sectionId === 'hero' && page?.current?.path === '/' && content.blockType === 'image'
    ? 'cmsContent/hero' : null;

  const blockBody = (
    <>
      {isExisting && isStarterContent({ ...content.values, blockType: content.blockType, seeded: existingRow?.current?.seeded }) ? (
        <Notice
          tone="caution"
          message="Replace the starter text, then publish to show this block on the site."
        />
      ) : null}
      <div className="admin-content-editor-layout" data-creating={!isExisting}>
        {isExisting ? <>{valuePanel}{settingsPanel}</> : <>{settingsPanel}{valuePanel}</>}
      </div>

      <div className="flex flex-wrap items-center gap-xs">
        {resumeQueueId ? (
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy !== null}
            onClick={resumePublish}
          >
            <BusyLabel busy={busy === 'publish'} pending="Resuming the publish…">Resume publish</BusyLabel>
          </button>
        ) : null}
        {isExisting ? (
          <DestructiveConfirm
            trigger="Delete this block"
            triggerIcon="delete"
            title={`Delete ${contentBlockTitle({ ...content.values, blockType: content.blockType })}`}
            confirmLabel="Delete this block"
            busyLabel="Deleting the block…"
            busy={busy === 'delete'}
            disabled={busy !== null}
            consequence="This block and its saved draft will be deleted."
            permanence={<RecordRecovery collection="cmsContent" docId={`${sectionId}__${currentFieldId}`} />}
            seen={version.seen}
            onConfirm={remove}
          />
        ) : null}
      </div>
    </>
  );

  // Branding edits the home hero's picture too, so its image block holds
  // the hero as well, taken only by someone who holds the page.
  return (
    <EditHold holdKey={heroImageHold}>
    <form
      ref={formRef}
      noValidate
      className="flex flex-col gap-md"
      onSubmit={(event) => {
        event.preventDefault();
        save({ publish: false });
      }}
    >
      <AdminPageHeader description="Save a draft to keep working or publish to update the site."
        title={mode === 'create'
          ? 'New content block'
          : contentBlockTitle({ ...content.values, blockType: content.blockType })}
        recentTitle={existingRow ? contentBlockTitle(existingRow.current) : null}
        state={(
          <>
            {existingRow ? <RecordState state={existingRow.state} /> : null}
            {unsaved ? <UnsavedEditBadge /> : null}
          </>
        )}
        identifiers={`${page?.current?.label || 'Untitled page'} · ${section?.label || 'Untitled section'}`}
        feedback={status || error ? <EditorActionFeedback unsaved={unsaved} status={status} error={error} errorTitle={errorTitle} /> : null}
        actions={
          <>
            <Link to={pageSectionPath(pageId, sectionId)} className={linkButtonClass}>
              Back to the page
            </Link>
            <button type="submit" className={secondaryButtonClass} disabled={busy !== null} aria-busy={busy === 'draft' || undefined}>
              <BusyLabel busy={busy === 'draft'} pending="Saving the draft…">Save draft</BusyLabel>
            </button>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy !== null}
              aria-busy={busy === 'publish' || undefined}
              onClick={() => save({ publish: true })}
            >
              <BusyLabel busy={busy === 'publish'} pending="Publishing the block…">Save and publish</BusyLabel>
            </button>
          </>
        }
      />

      <AdminPendingSave busy={busy === 'draft' || busy === 'publish'} to={mode === 'create' ? pageSectionPath(pageId, sectionId) : '.'} unconfirmed={unconfirmedSave} offline={offline} />
      <EditorDraftRecovery draft={localDraft} onRestore={({ fieldId: restoredId, ...restored }) => { setFieldId(restoredId); setContent(restored); }} />
      <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} onReveal={workspace?.onShowEdit} />
      <FormErrorSummary formRef={formRef} attempt={attempt} active={attempt > 0} onReveal={workspace?.onShowEdit} />
      <EditConflictNotice
        conflict={editConflict.conflict}
        // A block created here reaches the listener after its save. Until its
        // row arrives, both choices wait and the draft stays as typed.
        latest={currentRow?.current}
        labels={Object.fromEntries(valueFieldsOf(content.blockType).map((field) => [field.id, editorialFieldLabel(content.blockType, field.id)]))}
        timeZone={eventConfig?.timezone}
        busy={busy !== null}
        onSaveMine={() => {
          if (!currentRow) return;
          editConflict.overrule(currentRow.current);
          save({ publish: lastPublishRef.current });
        }}
        onDiscardMine={() => {
          if (!currentRow) return;
          fillFrom(currentRow.current);
          openVersion(currentRow);
        }}
      />
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog
          onStay={leaveGuard.stay}
          onDiscard={leaveGuard.discard}
          canDiscard={leaveGuard.canDiscard}
        />,
        document.body,
      ) : null}

      {workspace ? (
        <>
          {workspace.paneSwitch}
          <div className="admin-page-workspace" data-preview="" data-pane={workspace.pane}>
            <div className="admin-page-workspace__edit admin-block-pane">
              {blockBody}
            </div>
            {workspace.preview}
          </div>
        </>
      ) : blockBody}
    </form>
    </EditHold>
  );
}
