import { createContent } from '../contentCreate.js';
import { withFieldNames } from '../contentError.js';
import AdminPendingSave, { useAdminSaveState } from './AdminPendingSave.jsx';
import { useEffect, useRef, useState } from 'react';
import { isDrawable } from '../../contexts/ContentContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { DELETE_FIELD_SENTINEL, toEditableContent, validateRequiredContent } from '../contentDoc.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { uniqueEditorialId } from '../editorialId.js';
import { byStoredOrder, nextStoredOrder } from '../reorder.js';
import { summarizePublish } from '../publishResult.js';
import { EditorActionFeedback } from './ActionFeedback.jsx';
import { Notice, Panel, ServerErrorSummary, TextField, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';
import ImagePicker from './media/ImagePicker.jsx';
import { ImagePlacementFields, ImagePlacementPreview } from './media/ImagePlacementEditor.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditHold } from '../editHold.jsx';
import { useEditHoldCanSave } from '../editHoldContext.js';
import { MAX_CREDIT_LENGTH } from 'shared/imageCaption';
import { REPLACED_IMAGE_NOTE, dropsDarkImage, replacedImageText, replacedImageTranslations, replacesStoredImage } from '../imageReplacement.js';
import { savedStamp } from '../publishStamps.js';
import DroppedDarkImageNote from './DroppedDarkImageNote.jsx';

// Both entry points edit cmsContent/hero__<field>. Theme configuration never
// holds a second copy. Read merged live/draft rows, as the content editor does.
const FIELD_NAMES = { blockType: 'Hero image', url: 'Hero image', darkUrl: 'Image for dark mode', alt: 'Alt text', caption: 'Caption', credit: 'Credit' };
const EDITED_FIELDS = ['url', 'darkUrl', 'alt', 'caption', 'credit', 'captionMode', 'captionAlign'];

export default function HomeHeroImageEditor({ page, rows, ready, disabled = false, branding = false, onEditStateChange }) {
  const call = useAdminApi();
  const { eventConfig } = useEventConfig();
  const section = page?.current?.sections?.find((item) => item.id === 'hero');
  const blocks = byStoredOrder(rows.filter((row) => row.current?.section === 'hero'));
  // The hero has one picture place, and a hidden picture still holds it, so
  // the editor edits that picture (and shows it again) instead of adding one.
  const image = blocks.find((row) => row.current?.blockType === 'image' && isDrawable(row.current))
    ?? blocks.find((row) => row.current?.blockType === 'image');
  const imageId = image?.id ?? null;
  const [edit, setEdit] = useState(null);
  const [baseline, setBaseline] = useState(null);
  const [savedField, setSavedField] = useState(null);
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline } = useAdminSaveState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('');
  const observedImage = useRef(null);
  const editConflict = useEditConflict();
  const { adopt } = editConflict;
  const lastPublish = useRef(false);
  const errorRef = useRef(null);
  const fieldsRef = useRef(null);
  const values = edit ?? toEditableContent(image?.current, 'image').values;
  const dirty = edit !== null && EDITED_FIELDS.some((field) => edit[field] !== baseline?.[field]);
  const unavailable = !ready || !section || (!image && !section.allowedBlocks?.includes('image'));
  const fieldErrors = new Map((error?.fieldErrors ?? []).map((item) => [item.field, item.message]));
  // A new picture takes the old one's picture for dark mode with it (imageReplacement.js).
  const droppedDark = dropsDarkImage(image?.current, values);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    onEditStateChange({ dirty, busy });
  }, [dirty, busy, onEditStateChange]);

  useEffect(() => () => onEditStateChange({ dirty: false, busy: false }), [onEditStateChange]);

  useEffect(() => {
    if (!ready || busy) return;
    if (observedImage.current && !imageId) {
      setSavedField(null);
      if (!dirty) {
        setEdit(null);
        setBaseline(null);
      }
      setError(null);
      setStatus('');
    }
    observedImage.current = imageId;
  }, [ready, busy, imageId, dirty]);

  function change(name, value) {
    if (edit === null) {
      setBaseline(values);
      adopt(image?.current);
    }
    setEdit((current) => ({ ...(current ?? values), [name]: value }));
    setStatus('');
  }

  async function save(publish) {
    if (busy || unavailable || disabled) return;
    setError(null);
    setStatus('');
    const cleanValues = { ...values, url: values.url.trim(), alt: values.alt.trim() };
    const fields = { url: cleanValues.url, alt: cleanValues.alt };
    // The picture for dark mode (#2055) is sent only when edited here, so
    // a save never clears one set from the content editor.
    const darkUrl = typeof values.darkUrl === 'string' ? values.darkUrl.trim() : '';
    if (edit !== null && (editConflict.unsure('darkUrl') || darkUrl !== String(baseline?.darkUrl ?? '').trim())) fields.darkUrl = darkUrl || DELETE_FIELD_SENTINEL;
    cleanValues.darkUrl = darkUrl;
    for (const key of ['captionMode', 'captionAlign']) {
      if (values[key]) fields[key] = values[key];
      else if (baseline?.[key] || image?.current?.[key] || editConflict.unsure(key)) fields[key] = DELETE_FIELD_SENTINEL;
    }
    // Caption and credit are sent when edited here, so a save never
    // overwrites a newer caption or credit saved from the content editor.
    // A save that replaces the saved picture follows imageReplacement.js,
    // read against the latest saved block.
    const replaced = replacedImageText(image?.current, cleanValues, { darkKey: 'darkUrl', reset: DELETE_FIELD_SENTINEL });
    if (replaced) {
      Object.assign(fields, replaced);
      // The form and its baseline show what the save leaves.
      for (const [key, value] of Object.entries(replaced)) cleanValues[key] = value === DELETE_FIELD_SENTINEL ? '' : value;
      // This editor does not edit translations, so every stored translated
      // description belongs to the old picture.
      const translations = replacedImageTranslations(image?.current, image?.current, { image: cleanValues.url });
      if (translations) fields.translations = Object.keys(translations).length ? translations : DELETE_FIELD_SENTINEL;
    } else {
      for (const key of ['caption', 'credit']) {
        const value = typeof values[key] === 'string' ? values[key].trim() : '';
        if (edit === null || (!editConflict.unsure(key) && value === String(baseline?.[key] ?? '').trim())) continue;
        fields[key] = value || DELETE_FIELD_SENTINEL;
      }
    }
    const fieldErrors = validateRequiredContent({ blockType: 'image', values: fields });
    if (fieldErrors.length) {
      setError({ message: 'Choose a picture and describe it first.', fieldErrors, clientValidation: true });
      return;
    }
    if (!beginSave(true)) return;
    lastPublish.current = publish;
    // A save with no edit sends the values on screen, which are the latest.
    if (edit === null) adopt(image?.current);
    const existingField = image?.current?.field ?? savedField;
    const field = existingField ?? uniqueEditorialId('image', blocks.map((row) => row.current.field));
    const body = {
      section: 'hero',
      field,
      // A partial update preserves the crop and order. A picture saved here
      // is meant to show, so a hidden one is shown again.
      fields: existingField ? fields : { blockType: 'image', ...fields, order: nextStoredOrder(blocks) },
      ...(!existingField ? { pageId: page.id, visible: true } : image?.current?.visible === false ? { visible: true } : {}),
    };
    const expected = editConflict.expected(Object.keys(body.fields), body.fields, image?.current);
    let draftSaved = false;
    try {
      const response = existingField
        ? await call('cmsUpdateContent', { ...body, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' })
        : await createContent(call, body, expected);
      editConflict.merge(fields);
      editConflict.clear();
      setSavedField(field);
      setBaseline(cleanValues);
      setEdit((current) => current === values ? cleanValues : current);
      draftSaved = true;
      if (!publish) {
        setStatus('Draft saved. Publish to show it on your site.');
        return;
      }
      const docId = response.docId ?? `hero__${field}`;
      const result = await call('cmsPublish', { collection: 'cmsContent', docIds: [docId], reviewedAt: savedStamp('cmsContent', docId, response) }, { alreadyDone: 'unconfirmed' });
      const verdict = summarizePublish(result, 'cmsContent', [docId]);
      if (!verdict.ok) throw new Error(verdict.message);
      setStatus(verdict.message);
    } catch (err) {
      editConflict.noteLost(err, body.fields);
      if (captureUnconfirmed(err)) return;
      if (editConflict.capture(err)) return;
      const shown = withFieldNames(err, FIELD_NAMES);
      setError(draftSaved ? { ...shown, message: `The image draft is saved, but it was not published. ${err.message}` } : shown);
    } finally {
      setBusy(false);
    }
  }

  // Branding and the home page editor both edit these hero records, so the
  // hero has its own hold, taken only by someone who holds the surface it is in.
  const heroHold = useEditHoldCanSave() ? 'cmsContent/hero' : null;
  return (
    <EditHold holdKey={heroHold} label="the home page image">
    <Panel title={branding ? 'Homepage hero image' : 'Hero image'}>
      <fieldset
        ref={fieldsRef}
        disabled={busy || disabled || unavailable}
        className="flex min-w-0 flex-col gap-sm"
        onKeyDown={(event) => {
          // These content inputs sit inside Branding's theme form. Enter
          // must not submit the theme while someone edits the picture.
          if (event.key === 'Enter' && event.target.tagName === 'INPUT') event.preventDefault();
        }}
      >
        <ImagePicker
          label={branding ? 'Homepage hero image' : 'Hero image'}
          folder="cms-images"
          value={values.url}
          onChange={(value) => change('url', value)}
          onSelectionChange={(value, libraryAlt) => {
            change('url', value);
            change('alt', libraryAlt);
          }}
          hint={branding ? 'The picture at the top of your home page.' : null}
          error={fieldErrors.get('url')}
        />
        <TextField hint="Describe the picture for people who can’t see it."
          label="Alt text"
          value={values.alt}
          onChange={(value) => change('alt', value)}
          aria-required="true"
          
          error={fieldErrors.get('alt')}
        />
        {replacesStoredImage(image?.current?.url, values.url) ? <p className="text-admin-sm">{REPLACED_IMAGE_NOTE}</p> : null}
        {values.url ? (
          <ImagePicker hint="Shown in place of the image when the site is dark, under the same alt text. Leave it empty to use the image in both modes."
            label="Image for dark mode (optional)"
            folder="cms-images"
            value={droppedDark ? '' : values.darkUrl ?? ''}
            onChange={(value) => change('darkUrl', value)}
            onSelectionChange={(value) => change('darkUrl', value)}
            error={fieldErrors.get('darkUrl')}
          />
        ) : null}
        {droppedDark ? (
          <DroppedDarkImageNote onRestore={() => {
            change('url', image.current.url);
            change('alt', image.current.alt ?? '');
          }} />
        ) : null}
        {values.url ? (
          <div className="grid gap-sm sm:grid-cols-2">
            <TextField hint="Leave this blank to use the caption from the media library."
              label="Caption (optional)"
              value={values.caption ?? ''}
              onChange={(value) => change('caption', value)}
              error={fieldErrors.get('caption')}
            />
            <TextField hint="Leave this blank to use the credit from the media library."
              label="Credit (optional)"
              value={values.credit ?? ''}
              maxLength={MAX_CREDIT_LENGTH}
              onChange={(value) => change('credit', value)}
              error={fieldErrors.get('credit')}
            />
          </div>
        ) : null}
        {values.url ? (
          <div className="grid gap-sm sm:grid-cols-2">
            <ImagePlacementFields values={values} onChange={change} errorFor={(field) => fieldErrors.get(field)} />
          </div>
        ) : null}
        <ImagePlacementPreview image={{ ...values, ...(droppedDark ? { darkUrl: '' } : {}), descriptionOverride: image?.current?.descriptionOverride }} hero="home" eventName={eventConfig.name} />
        <div className="flex flex-wrap gap-xs">
          <button type="button" className={secondaryButtonClass} onClick={() => save(false)}>
            <BusyLabel busy={busy} pending="Saving the draft…">Save draft</BusyLabel>
          </button>
          <button type="button" className={primaryButtonClass} onClick={() => save(true)}>
            Publish
          </button>
        </div>
      </fieldset>
      {unavailable ? <Notice tone="caution" message={!ready
        ? 'Loading the home page…'
        : 'This home page has no place for a picture at the top.'} /> : null}
      <AdminPendingSave busy={busy} unconfirmed={unconfirmed} offline={offline} />
      <EditConflictNotice
        conflict={editConflict.conflict}
        latest={image?.current}
        labels={{ url: branding ? 'Homepage hero image' : 'Hero image', darkUrl: 'Image for dark mode', alt: 'Alt text', caption: 'Caption (optional)', credit: 'Credit (optional)' }}
        timeZone={eventConfig?.timezone}
        busy={busy}
        onSaveMine={() => {
          editConflict.overrule(image?.current);
          save(lastPublish.current);
        }}
        onDiscardMine={() => {
          setEdit(null);
          setBaseline(null);
          adopt(image?.current);
        }}
      />
      <ServerErrorSummary error={error} errorRef={errorRef} refusedTitle="The image was not saved or published" formRef={fieldsRef} />
      <EditorActionFeedback status={status} error={error} />
    </Panel>
    </EditHold>
  );
}
