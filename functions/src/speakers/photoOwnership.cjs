'use strict';

const { imageSizePaths } = require('shared/imageSizes');
const { scanUsage } = require('../media/usage.cjs');

const photoReferences = [
  ['speakers', 'headshotPath', (speaker) => speaker.headshotPath],
  ['speakers', 'pendingEdits.headshotPath', (speaker) => speaker.pendingEdits?.headshotPath],
  ['speakers_public', 'headshotPath', (speaker) => speaker.headshotPath],
];

async function namedSpeakerPhotos({ db, transaction, path, folder = false }) {
  const results = await Promise.all(photoReferences.map(async ([collection, field, read]) => {
    const rows = db.collection(collection);
    const matches = folder
      ? rows.where(field, '>=', path).where(field, '<', `${path}\uf8ff`)
      : rows.where(field, '==', path).limit(1);
    const snapshot = await transaction.get(matches.select(field));
    return snapshot.docs.map((speaker) => read(speaker.data()));
  }));
  return new Set(results.flat().filter(Boolean));
}

async function speakerPhotosUsedByContent({ db, transaction, paths }) {
  // A direct link to a display size keeps its original too: deleting the
  // original would trigger removal of the entire sizes folder.
  const sizes = paths.map((path) => imageSizePaths(path)?.prefix);
  const usage = await scanUsage({ db, transaction, paths: [...new Set([...paths, ...sizes.filter(Boolean)])] });
  return paths.filter((path, index) => usage[path].length > 0 || usage[sizes[index]]?.length > 0);
}

function speakerCreationStamp(snapshot) {
  const stamp = snapshot.createTime;
  return stamp ? `${stamp.seconds}:${stamp.nanoseconds}` : null;
}

function requestSpeakerPhotoCleanup(db, path) {
  return db.collection('speaker_photo_cleanup').doc().create({ path });
}

async function queuePhotoIfSpeakerIsGone(db, object) {
  const creation = object.metadata?.speakerCreated;
  if (!creation || !object.name.startsWith('speaker-photos/')) return false;
  const [, speakerId] = object.name.split('/');
  const speaker = await db.collection('speakers').doc(speakerId).get();
  if (speaker.exists && speakerCreationStamp(speaker) === creation) return false;
  await requestSpeakerPhotoCleanup(db, object.name);
  return true;
}

module.exports = { speakerCreationStamp, requestSpeakerPhotoCleanup, queuePhotoIfSpeakerIsGone, namedSpeakerPhotos, speakerPhotosUsedByContent };
