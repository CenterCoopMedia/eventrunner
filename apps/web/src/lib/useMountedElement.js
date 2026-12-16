import { useLayoutEffect, useState } from 'react';

/**
 * The element `ref` points to after each commit, as state, so an effect
 * that lists it runs again when the element mounts, unmounts or changes.
 * A ref alone does not do that: a component that renders its element only
 * once its words are known (EditHoldBar) mounts it in a later commit than
 * the one that made it shown, and an effect keyed on `shown` never sees it
 * (#2071).
 *
 * @param {{ current: Element|null }} ref
 * @returns {Element|null}
 */
export function useMountedElement(ref) {
  const [element, setElement] = useState(null);
  // No dependency list: a ref changes without a render of its own. The
  // comparison sets state only when the element changed, so it settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (ref.current !== element) setElement(ref.current);
  });
  return element;
}
