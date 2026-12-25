/**
 * Create a record under the id its form keeps. `expected` holds what an
 * earlier create sent when its answer was lost: the record may be stored, so
 * this saves over those values, and creates only when there is no record.
 */
export async function createContent(call, body, expected) {
  const options = { alreadyDone: 'unconfirmed' };
  if (expected) {
    try {
      return await call('cmsUpdateContent', { ...body, expected }, options);
    } catch (err) {
      if (err?.code !== 'not-found') throw err;
    }
  }
  return call('cmsCreateContent', body, options);
}
