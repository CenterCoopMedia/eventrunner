// Changes to the browser-owned session ids in deviceBookmarks.js. Only the
// save and merge controls change them, and those load after first paint, so
// this module loads with them (#1933). The header reads the ids at render.
import { DEVICE_BOOKMARK_KEY, getDeviceBookmarks, publish, readIds, validId } from './deviceBookmarks.js';

function change(update) {
  try {
    const storage = globalThis.localStorage;
    const ids = update(readIds(storage));
    storage.setItem(DEVICE_BOOKMARK_KEY, JSON.stringify(ids));
    publish({ available: true, ids, merging: getDeviceBookmarks().merging });
    return true;
  } catch {
    publish({ available: false, ids: [], merging: getDeviceBookmarks().merging });
    return false;
  }
}

export function setDeviceBookmarked(id, bookmarked) {
  if (!validId(id)) return false;
  return change((ids) => bookmarked ? [...new Set([...ids, id])] : ids.filter((value) => value !== id));
}

export function removeDeviceBookmarks(ids) {
  const removed = new Set(ids);
  return change((current) => current.filter((id) => !removed.has(id)));
}

// Keep an in-flight import and a row's remove action from racing in this tab.
export function setDeviceMergePending(ids) {
  publish({ ...getDeviceBookmarks(), merging: ids });
}
