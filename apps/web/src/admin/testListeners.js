// Test helper for the admin's mocked collection listeners. A page registers
// its listeners as it mounts, which can come after the test's last await on a
// loaded machine, so a test waits for each named listener before it pushes
// rows into it. The wait ends on that condition, not on a timer.
import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * Resolves once every named listener is registered in `listeners`.
 *
 * @param {Map<string, Function>} listeners the test's map of listeners by collection name
 * @param {...string} names
 */
export async function waitForListener(listeners, ...names) {
  await waitFor(() => {
    for (const name of names) expect(listeners.get(name), `listener ${name}`).toBeTypeOf('function');
  });
}
