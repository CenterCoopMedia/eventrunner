'use strict';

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

module.exports = { speakerCreationStamp, requestSpeakerPhotoCleanup, queuePhotoIfSpeakerIsGone };
