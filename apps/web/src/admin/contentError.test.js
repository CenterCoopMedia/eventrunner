import { describe, expect, it } from 'vitest';
import { isFieldRefusal } from './contentError.js';

const fields = [{ field: 'title', message: 'Check title and try again.' }];

describe('a refusal of fields', () => {
  it('is a 4xx that names fields', () => {
    expect(isFieldRefusal({ status: 400, fieldErrors: fields })).toBe(true);
    expect(isFieldRefusal({ status: 400, fieldErrors: [] })).toBe(false);
  });

  it('is never a 5xx: the change may be stored', () => {
    expect(isFieldRefusal({ status: 503, fieldErrors: fields })).toBe(false);
  });

  it('is never a lost answer, even one that ends in a 409 (issue 2551)', () => {
    expect(isFieldRefusal({ code: 'unconfirmed', status: 409, fieldErrors: [{ field: null, message: 'It may be saved.' }] })).toBe(false);
  });
});
