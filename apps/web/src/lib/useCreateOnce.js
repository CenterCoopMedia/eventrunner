import { useRef } from 'react';
import { newKey } from 'shared/requestIntent';

/**
 * Sends a form's new record under one id until the server confirms it, so a
 * press after a lost answer cannot add a second record (#1790, server half
 * functions/src/core/createOnce.cjs).
 *
 * `createOnce(content, send)` calls `send(createId)`. The id is dropped after
 * a success, when `scope` (the record the form adds to) changes, and when the
 * person changes `content` after the server said `already-created`: that is a
 * new record. The same content pressed again keeps the id.
 */
export function useCreateOnce(scope = '') {
  const pending = useRef(null);
  return async function createOnce(content, send) {
    const mark = JSON.stringify(content);
    const last = pending.current;
    if (!last || last.scope !== scope || (last.refused !== null && last.refused !== mark)) {
      pending.current = { id: newKey(), scope, refused: null };
    }
    const mine = pending.current;
    try {
      const result = await send(mine.id);
      if (pending.current === mine) pending.current = null;
      return result;
    } catch (error) {
      if (error?.code === 'already-created') mine.refused = mark;
      throw error;
    }
  };
}
