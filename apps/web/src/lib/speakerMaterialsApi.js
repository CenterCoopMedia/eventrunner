// Speaker session materials use the same authenticated POST wire contract as
// the admin client, but every authorization decision remains on the server.
// The browser sends file bytes to the function because storage.rules keeps
// session-materials closed to direct client reads and writes.
import { callAdminEndpoint } from '../admin/adminApi.js';
import { fileToBase64, formatBytes } from './mediaUpload.js';

export const MAX_SPEAKER_MATERIAL_FILE_BYTES = 9 * 1024 * 1024;

// lib/speakerSpanish.js shows `spanish` on a Spanish page.
const refusal = (message, spanish) => Object.assign(new Error(message), { spanish });

function idTokenGetter(user) {
  return () => {
    if (!user || typeof user.getIdToken !== 'function') {
      return Promise.reject(new Error('not signed in'));
    }
    return user.getIdToken();
  };
}

export function listSpeakerSessionMaterials({ user, sessionId }) {
  return callAdminEndpoint(
    'listSessionMaterials',
    { sessionId },
    idTokenGetter(user),
  ).then((payload) => (Array.isArray(payload.materials) ? payload.materials : []));
}

export function addSpeakerMaterialLink({ user, sessionId, url, label, createId }) {
  return callAdminEndpoint(
    'addSessionMaterialLink',
    { createId, sessionId, url, label },
    idTokenGetter(user),
  );
}

export async function uploadSpeakerMaterialFile({ user, sessionId, file, createId }) {
  if (!file) throw refusal('Choose a file to upload.', 'Elige un archivo para subir.');
  if (!Number.isFinite(file.size) || file.size <= 0) throw refusal('Choose a file that is not empty.', 'Elige un archivo que no esté vacío.');
  if (file.size > MAX_SPEAKER_MATERIAL_FILE_BYTES) {
    throw refusal(
      `That file is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_SPEAKER_MATERIAL_FILE_BYTES)}.`,
      `Ese archivo pesa ${formatBytes(file.size)}. El límite es de ${formatBytes(MAX_SPEAKER_MATERIAL_FILE_BYTES)}.`,
    );
  }
  const data = await fileToBase64(file);
  return callAdminEndpoint(
    'uploadSessionMaterial',
    {
      createId,
      sessionId,
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      data,
    },
    idTokenGetter(user),
  );
}

export function updateSpeakerMaterial({ user, materialId, filename, url, expected }) {
  return callAdminEndpoint(
    'updateSessionMaterial',
    {
      materialId,
      filename,
      ...(url == null ? {} : { url }),
      expected,
    },
    idTokenGetter(user),
  );
}
