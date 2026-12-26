'use strict';

/**
 * `mediaImageSizes` and `mediaImageSizesCleanup` (issue #333): display
 * sizes for uploaded images.
 *
 * A speaker list or a sponsor wall should not make every visitor download
 * every original upload. When an upload lands, this trigger writes a few
 * fixed widths as WebP beside it, with a manifest. The public pages offer
 * them through srcset and keep the original as the src, so the original is
 * also the fallback. The original is never changed or removed here.
 *
 * Which uploads, and where the sizes go, is one shared rule
 * (packages/shared/src/imageSizes.cjs):
 * `{folder}/_sizes/{generation}/{width}.webp` beside an upload in
 * cms-images/, branding/ or speaker-photos/. Only widths narrower than the
 * original are written, so the manifest lists every copy at its real width
 * and the page can state true srcset widths (Codex review on #538).
 *
 * ONE GENERATION PER RUN. An event names one generation of the original.
 * The run reads that generation's bytes, writes into that generation's
 * folder, and checks that the name still holds that generation before it
 * writes copies and again after it writes the manifest. If the original
 * was overwritten meanwhile, the run removes its own folder and its
 * manifest, and the run for the newer generation writes the real ones. A
 * finished run removes the folders of earlier generations.
 *
 * WHAT THIS TRIGGER DOES NOT TRUST:
 *
 *   • The declared content type. The bytes are sniffed, and the decoder's
 *     own reading of the format must agree with the sniff. A file that is
 *     not a PNG, JPEG or WebP gets no sizes.
 *   • The size. The event's byte count is checked before the download,
 *     and the buffer again after it.
 *   • The pixel count. A small file can declare a huge canvas (a
 *     decompression bomb). The header is read first and the image is
 *     refused above MAX_INPUT_PIXELS, and sharp's own limitInputPixels
 *     holds the same bound while it decodes.
 *   • The metadata. Sizes are re-encoded from pixels, turned upright from
 *     the EXIF orientation first, and written with no EXIF, GPS, XMP or
 *     ICC block. The original keeps whatever the uploader sent.
 *
 * NO LOOPS. Every size and the manifest are themselves new objects, so
 * each one fires this trigger again. Those runs stop at the first check:
 * a path with a `_sizes` segment is never a source, and each write also
 * carries an `imageSizeOf` metadata stamp the trigger reads as "mine".
 * They cost one short invocation each and never download anything.
 *
 * LIFECYCLE. Sizes live as long as their original. The cleanup trigger
 * removes the `_sizes/` folder when the original is deleted, whichever
 * handler deleted it (mediaDelete, speakerPhotoDelete, a superseded
 * headshot, a console delete). An overwrite also fires a delete event for
 * the old generation; cleanup then sees the original still there and
 * keeps the folder, and the new generation's run clears the old copies.
 * If the original is deleted while sizes are being written, this trigger
 * checks again at the end and removes what it wrote.
 *
 * FAILURE. A refused or failed image gets a manifest that says why, and no
 * sizes. The page then fails to load the first size, drops the srcset,
 * and shows the original, as it did before this feature. Retries are off:
 * a bad file stays bad, and a retry would only repeat the cost.
 */

const {
  IMAGE_SIZE_WIDTHS,
  IMAGE_SIZE_TYPE,
  imageSizePaths,
  imageSizeCopyPath,
  IMAGE_EMAIL_HEIGHT,
  IMAGE_EMAIL_TYPE,
  imageEmailCopyPath,
  IMAGE_EMAIL_PICTURE_WIDTH,
  IMAGE_EMAIL_PICTURE_TYPE,
  imageEmailPicturePath,
  isImageSizePath,
} = require('shared/imageSizes');
const { relativeLuminance } = require('shared/theme');
const { removeObjects, replaceObject } = require('../core/storage.cjs');
const { queuePhotoIfSpeakerIsGone } = require('../speakers/photoOwnership.cjs');

/** The media library's own upload cap (upload.cjs MAX_UPLOAD_BYTES). */
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;

/**
 * 40 megapixels: an 8000 x 5000 photo. Decoded as RGBA that is 160 MB,
 * which fits the function's memory with room for the encode.
 */
const MAX_INPUT_PIXELS = 40_000_000;

const WEBP_QUALITY = 80;
const JPEG_QUALITY = 80;

/** The same caching the originals get (upload.cjs CACHE_CONTROL). */
const SIZE_CACHE_CONTROL = 'public, max-age=3600';
const MANIFEST_CACHE_CONTROL = 'no-cache';

const MANIFEST_VERSION = 1;

/** Sniffed type → the format name sharp reports for it. */
const DECODER_FORMAT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
});

class ImageSizeRefusal extends Error {
  /** @param {string} reason a short machine-readable code */
  constructor(reason, message = reason) {
    super(message);
    this.name = 'ImageSizeRefusal';
    this.reason = reason;
  }
}

/**
 * The image type the bytes say they are, from their magic numbers.
 *
 * @param {Buffer} buffer
 * @returns {'image/png'|'image/jpeg'|'image/webp'|'image/gif'|null}
 */
function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (
    buffer.length >= 8
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12
    && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.toString('latin1', 0, 6))) {
    return 'image/gif';
  }
  return null;
}

/** sharp input options shared by the header read and every encode. */
function inputOptions() {
  return {
    limitInputPixels: MAX_INPUT_PIXELS,
    // Refuse truncated and corrupt data instead of encoding garbage.
    failOn: 'error',
    // The first frame only. Animated files are refused before this matters.
    pages: 1,
    sequentialRead: true,
  };
}

function isPixelLimitError(err) {
  return /pixel limit/i.test(String(err?.message ?? ''));
}

/**
 * The email copy of an image renderImageSizes has already checked:
 * IMAGE_EMAIL_HEIGHT high, never enlarged, upright, as a palette PNG that
 * keeps a logo's transparency at a small byte count.
 *
 * @param {Buffer} buffer
 * @returns {Promise<{ width: number, height: number, buffer: Buffer, tones: number[] }>}
 */
async function renderEmailCopy(buffer, { sharp = require('sharp') } = {}) {
  let output;
  try {
    output = await sharp(buffer, inputOptions())
      .rotate()
      .resize({ height: IMAGE_EMAIL_HEIGHT, withoutEnlargement: true })
      .png({ palette: true, compressionLevel: 9, effort: 10 })
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    throw new ImageSizeRefusal(isPixelLimitError(err) ? 'too-many-pixels' : 'unreadable');
  }
  return { width: output.info.width, height: output.info.height, buffer: output.data, tones: await logoTones(output.data, sharp) };
}

/**
 * The header picture of an email, from an image renderImageSizes has already
 * checked: never enlarged, upright, and cut around its middle to at most half
 * as high as it is wide. Clear parts become white, because a JPEG has none.
 *
 * @param {Buffer} buffer
 * @returns {Promise<{ width: number, height: number, buffer: Buffer }>}
 */
async function renderEmailPicture(buffer, { sharp = require('sharp') } = {}) {
  let output;
  try {
    const upright = (await sharp(buffer, inputOptions()).metadata()).autoOrient;
    const width = Math.min(IMAGE_EMAIL_PICTURE_WIDTH, upright.width);
    const height = Math.max(1, Math.min(Math.round(width / 2), Math.round((upright.height * width) / upright.width)));
    output = await sharp(buffer, inputOptions())
      .rotate()
      .resize({ width, height, fit: 'cover' })
      .flatten({ background: 'white' })
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    throw new ImageSizeRefusal(isPixelLimitError(err) ? 'too-many-pixels' : 'unreadable');
  }
  return { width: output.info.width, height: output.info.height, buffer: output.data };
}

/** The `tones` of shared/imageSizes, without the few stray pixels at each end. */
async function logoTones(png, sharp) {
  const pixels = await sharp(png).ensureAlpha().raw().toBuffer();
  const seen = [];
  let clear = false;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 250) clear = true;
    if (pixels[i + 3] >= 128) seen.push(relativeLuminance([pixels[i], pixels[i + 1], pixels[i + 2]]));
  }
  if (!clear || seen.length === 0) return [];
  seen.sort((a, b) => a - b);
  return [0.05, 0.95].map((share) => Number(seen[Math.floor(share * (seen.length - 1))].toFixed(3)));
}

/**
 * Render every display size of one image. Pure apart from the decoder.
 *
 * @param {Buffer} buffer the original's bytes
 * @param {{ sharp?: Function }} [deps]
 * @returns {Promise<{ type: string, width: number, height: number,
 *   sizes: Array<{ target: number, width: number, height: number, buffer: Buffer }> }>}
 * @throws {ImageSizeRefusal}
 */
async function renderImageSizes(buffer, { sharp = require('sharp'), email = false, emailPicture = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new ImageSizeRefusal('not-an-image');
  if (buffer.length > MAX_SOURCE_BYTES) throw new ImageSizeRefusal('too-large');
  const type = sniffImageType(buffer);
  if (!type) throw new ImageSizeRefusal('not-an-image');
  if (!Object.prototype.hasOwnProperty.call(DECODER_FORMAT, type)) {
    throw new ImageSizeRefusal('unsupported-type');
  }

  // The header only. sharp reads dimensions without decoding pixels.
  let meta;
  try {
    meta = await sharp(buffer, inputOptions()).metadata();
  } catch (err) {
    throw new ImageSizeRefusal(isPixelLimitError(err) ? 'too-many-pixels' : 'unreadable');
  }
  if (meta.format !== DECODER_FORMAT[type]) throw new ImageSizeRefusal('not-an-image');
  if (!(meta.width > 0) || !(meta.height > 0)) throw new ImageSizeRefusal('unreadable');
  if (meta.width * meta.height > MAX_INPUT_PIXELS) throw new ImageSizeRefusal('too-many-pixels');
  if ((meta.pages ?? 1) > 1) throw new ImageSizeRefusal('animated');

  // EXIF orientations 5 to 8 swap the axes once the image is upright.
  const turned = meta.orientation >= 5 && meta.orientation <= 8;
  const width = turned ? meta.height : meta.width;
  const height = turned ? meta.width : meta.height;

  const sizes = [];
  // Only widths narrower than the original. A copy at or above it would be
  // the original re-encoded, listed at a width it does not have; the page
  // lists the original itself at its own width instead.
  for (const target of IMAGE_SIZE_WIDTHS.filter((candidate) => candidate < width)) {
    let output;
    try {
      // rotate() with no angle applies the EXIF orientation. sharp writes
      // no metadata unless asked (keepMetadata/withMetadata), so the output
      // carries no EXIF, GPS, XMP or ICC block.
      output = await sharp(buffer, inputOptions())
        .rotate()
        .resize({ width: target })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer({ resolveWithObject: true });
    } catch (err) {
      throw new ImageSizeRefusal(isPixelLimitError(err) ? 'too-many-pixels' : 'unreadable');
    }
    sizes.push({ target, width: output.info.width, height: output.info.height, buffer: output.data });
  }
  return {
    type, width, height, sizes,
    email: email ? await renderEmailCopy(buffer, { sharp }) : null,
    emailPicture: emailPicture ? await renderEmailPicture(buffer, { sharp }) : null,
  };
}

/** Write one copy beside its original. */
async function saveCopy(bucket, { source, path, type, buffer }) {
  await replaceObject(bucket.file(path), buffer, {
    contentType: type,
    metadata: { contentType: type, cacheControl: SIZE_CACHE_CONTROL, metadata: { imageSizeOf: source } },
  });
}

/** Write one email copy, and give its manifest entry. */
async function saveEmailCopy(bucket, { source, path, type, copy }) {
  const { buffer, ...entry } = copy;
  await saveCopy(bucket, { source, path, type, buffer });
  return { path, ...entry, bytes: buffer.length };
}

function isNotFound(err) {
  return err?.code === 404 || /no such object/i.test(String(err?.message ?? ''));
}

/** A GCS generation as the event states it, or null. */
function eventGeneration(object) {
  const value = object?.generation == null ? '' : String(object.generation);
  return /^[0-9]{1,24}$/.test(value) ? value : null;
}

/**
 * The finalize handler. Takes the event's object data (name, size,
 * contentType, metadata, generation).
 *
 * @param {{ bucket: object, db?: object, log?: Pick<Console,'warn'|'error'|'info'>,
 *           now?: () => number, render?: typeof renderImageSizes }} deps
 */
function createImageSizesHandler({ bucket, db, log = console, now = Date.now, render = renderImageSizes }) {
  /** Whether the name still holds this generation: 'current', 'stale' or 'gone'. */
  async function sourceState(name, generation) {
    try {
      const [meta] = await bucket.file(name).getMetadata();
      return String(meta?.generation) === generation ? 'current' : 'stale';
    } catch (err) {
      if (isNotFound(err)) return 'gone';
      throw err;
    }
  }

  async function readManifest(paths) {
    try {
      const [buffer] = await bucket.file(paths.manifest).download();
      return JSON.parse(buffer.toString('utf8'));
    } catch {
      return null;
    }
  }

  async function writeManifest(name, paths, generation, fields) {
    const manifest = {
      version: MANIFEST_VERSION,
      source: name,
      sourceGeneration: generation,
      type: IMAGE_SIZE_TYPE,
      sizes: [],
      ...fields,
      createdAt: new Date(now()).toISOString(),
    };
    await replaceObject(bucket.file(paths.manifest), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), {
      contentType: 'application/json',
      metadata: {
        contentType: 'application/json',
        cacheControl: MANIFEST_CACHE_CONTROL,
        metadata: { imageSizeOf: name },
      },
    });
    return manifest;
  }

  /**
   * Write the manifest, then look again. If the name moved on while it was
   * written, take back this run's copies and its manifest; the newer
   * generation's run writes its own.
   */
  async function publish(name, paths, generation, fields) {
    await writeManifest(name, paths, generation, fields);
    const state = await sourceState(name, generation);
    if (state === 'current') return 'current';
    if (state === 'gone') {
      await removeObjects(bucket, paths.prefix);
      return 'gone';
    }
    await removeObjects(bucket, `${paths.prefix}${generation}/`);
    const stored = await readManifest(paths);
    if (stored?.sourceGeneration === generation) {
      await bucket.file(paths.manifest).delete({ ignoreNotFound: true });
    }
    return 'stale';
  }

  const outcome = (state, result) => {
    if (state === 'stale') return { status: 'stale' };
    if (state === 'gone') return { status: 'source-gone' };
    return result;
  };

  return async function onImageFinalized(object) {
    const name = object?.name;
    // Our own output first, so a size write costs no more than this line.
    if (isImageSizePath(name)) return { status: 'skipped', reason: 'own-output' };
    if (object?.metadata?.imageSizeOf) return { status: 'skipped', reason: 'own-output' };
    const paths = imageSizePaths(name);
    if (!paths) return { status: 'skipped', reason: 'out-of-scope' };
    const generation = eventGeneration(object);
    if (!generation) return { status: 'skipped', reason: 'no-generation' };
    const emailPath = imageEmailCopyPath(name, generation);
    const picturePath = imageEmailPicturePath(name, generation);

    const initial = await sourceState(name, generation);
    if (initial !== 'current') return outcome(initial);
    // A stopped upload request can leave an object after its speaker vanished.
    if (db && await queuePhotoIfSpeakerIsGone(db, object)) return { status: 'cleanup-requested' };

    const refuse = async (reason) => {
      log.warn(`mediaImageSizes refused ${name}: ${reason}`);
      const state = await publish(name, paths, generation, { status: 'refused', reason });
      return outcome(state, { status: 'refused', reason });
    };

    const declaredBytes = Number(object.size);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_SOURCE_BYTES) return refuse('too-large');

    let buffer;
    try {
      // This generation's bytes, never whatever the name holds by now.
      [buffer] = await bucket.file(name, { generation }).download();
    } catch (err) {
      if (isNotFound(err)) return outcome(await sourceState(name, generation));
      throw err;
    }

    let rendered;
    try {
      rendered = await render(buffer, { email: Boolean(emailPath), emailPicture: Boolean(picturePath) });
    } catch (err) {
      if (err instanceof ImageSizeRefusal) return refuse(err.reason);
      log.error(`mediaImageSizes failed for ${name}`, err);
      const state = await publish(name, paths, generation, { status: 'failed', reason: 'processing-error' });
      return outcome(state, { status: 'failed', reason: 'processing-error' });
    }

    const beforeWrite = await sourceState(name, generation);
    if (beforeWrite !== 'current') return outcome(beforeWrite);

    const written = [];
    for (const size of rendered.sizes) {
      const path = imageSizeCopyPath(name, generation, size.target);
      await saveCopy(bucket, { source: name, path, type: IMAGE_SIZE_TYPE, buffer: size.buffer });
      written.push({ target: size.target, width: size.width, height: size.height, path, bytes: size.buffer.length });
    }
    let email = null;
    if (emailPath && rendered.email) {
      email = await saveEmailCopy(bucket, { source: name, path: emailPath, type: IMAGE_EMAIL_TYPE, copy: rendered.email });
    }
    let emailPicture = null;
    if (picturePath && rendered.emailPicture) {
      emailPicture = await saveEmailCopy(bucket, { source: name, path: picturePath, type: IMAGE_EMAIL_PICTURE_TYPE, copy: rendered.emailPicture });
    }
    const state = await publish(name, paths, generation, {
      status: 'ready',
      sourceType: rendered.type,
      width: rendered.width,
      height: rendered.height,
      sizes: written,
      ...(email ? { email } : {}),
      ...(emailPicture ? { emailPicture } : {}),
    });
    if (state !== 'current') return outcome(state);

    // Copies of earlier generations of this name are no longer listed.
    const ours = `${paths.prefix}${generation}/`;
    await removeObjects(bucket, paths.prefix, (path) => path === paths.manifest || path.startsWith(ours));
    return { status: 'ready', sizes: written.length };
  };
}

/**
 * The delete handler: remove an original's sizes once it is gone.
 *
 * @param {{ bucket: object, log?: Pick<Console,'warn'|'error'|'info'> }} deps
 */
function createImageSizesCleanupHandler({ bucket, log = console }) {
  return async function onImageDeleted(object) {
    const name = object?.name;
    if (isImageSizePath(name)) return { status: 'skipped', reason: 'own-output' };
    const paths = imageSizePaths(name);
    if (!paths) return { status: 'skipped', reason: 'out-of-scope' };
    // A delete event also fires for the old generation of an overwritten
    // object. The original is still there then, and so are its uses.
    const [stillThere] = await bucket.file(name).exists();
    if (stillThere) return { status: 'skipped', reason: 'overwritten' };
    const removed = await removeObjects(bucket, paths.prefix);
    if (removed > 0) log.info?.(`mediaImageSizesCleanup removed ${removed} object(s) for ${name}`);
    return { status: 'removed', removed };
  };
}

/**
 * The deployable triggers, on the event's own bucket (EVENT_STORAGE_BUCKET,
 * the bucket every upload handler writes through core/storage.cjs).
 *
 * The deploy always has the variable: packages/shared/src/config/deploy.cjs
 * requires it, and the deploy writes it to functions/.env, which
 * firebase-tools loads when it reads the triggers. The emulator reads the
 * triggers without that file, so it falls back to the project's default
 * bucket from FIREBASE_CONFIG, which firebase-tools always sets there.
 * A bare `require` of the barrel in a unit test has neither, and
 * firebase-functions throws at definition time without a bucket, so that
 * case exports nothing rather than guessing a bucket.
 */
function defaultBucket(env) {
  try {
    const bucket = JSON.parse(env.FIREBASE_CONFIG || '{}').storageBucket;
    return typeof bucket === 'string' ? bucket.trim() : '';
  } catch {
    return '';
  }
}

function buildHandlers(env = process.env) {
  const bucketName = (env.EVENT_STORAGE_BUCKET || '').trim() || defaultBucket(env);
  if (!bucketName) return {};
  const { onObjectFinalized, onObjectDeleted } = require('firebase-functions/v2/storage');
  const region = (env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const runtimeBucket = () => require('../core/storage.cjs').getBucket();
  return {
    mediaImageSizes: onObjectFinalized({
      bucket: bucketName,
      region,
      memory: '1GiB',
      timeoutSeconds: 120,
      // One image at a time per instance: decoding is the memory cost,
      // and two at once could pass the limit. Each upload also fires up to
      // seven short runs for its own writes (a library upload adds its two
      // email copies), so the cap leaves room for those; it still bounds the bill
      // when many files land together.
      concurrency: 1,
      maxInstances: 10,
      retry: false,
    }, async (event) => {
      const { getDb } = require('../core/firestore.cjs');
      await createImageSizesHandler({ bucket: runtimeBucket(), db: getDb() })(event.data);
    }),
    mediaImageSizesCleanup: onObjectDeleted({
      bucket: bucketName,
      region,
      memory: '256MiB',
      maxInstances: 5,
      retry: false,
    }, async (event) => {
      await createImageSizesCleanupHandler({ bucket: runtimeBucket() })(event.data);
    }),
  };
}

module.exports = {
  createImageSizesHandler,
  createImageSizesCleanupHandler,
  renderImageSizes,
  renderEmailCopy,
  renderEmailPicture,
  saveEmailCopy,
  sniffImageType,
  ImageSizeRefusal,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    MAX_SOURCE_BYTES,
    MAX_INPUT_PIXELS,
    WEBP_QUALITY,
    SIZE_CACHE_CONTROL,
    MANIFEST_CACHE_CONTROL,
    buildHandlers,
  },
};
