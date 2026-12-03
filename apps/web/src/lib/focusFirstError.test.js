// Where a rejected submit puts the reader.
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { focusFirstError, useFocusFirstError } from './focusFirstError.js';

/** Build a form in the document, so focus has somewhere real to go. */
function form(html) {
  const element = document.createElement('form');
  element.innerHTML = html;
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('focusFirstError', () => {
  it('focuses the first field the form marked invalid', () => {
    const element = form(`
      <input id="one" />
      <input id="two" aria-invalid="true" />
      <input id="three" aria-invalid="true" />
    `);
    expect(focusFirstError(element)).toBe(true);
    expect(document.activeElement.id).toBe('two');
  });

  it('takes document order, which is the order a reader meets the fields', () => {
    const element = form(`
      <input id="late" aria-invalid="true" />
      <input id="early" aria-invalid="true" />
    `);
    focusFirstError(element);
    expect(document.activeElement.id).toBe('late');
  });

  it('falls back to a field the browser rejected', () => {
    const element = form('<input id="mail" type="email" value="not-an-address" required />');
    expect(focusFirstError(element)).toBe(true);
    expect(document.activeElement.id).toBe('mail');
  });

  it('skips a field nobody can reach', () => {
    const element = form(`
      <input id="off" aria-invalid="true" disabled />
      <input id="on" aria-invalid="true" />
    `);
    focusFirstError(element);
    expect(document.activeElement.id).toBe('on');
  });

  it('says so when there is nothing to focus', () => {
    expect(focusFirstError(form('<input id="fine" />'))).toBe(false);
    expect(focusFirstError(null)).toBe(false);
    expect(focusFirstError(undefined)).toBe(false);
    expect(focusFirstError({})).toBe(false);
  });
});

describe('useFocusFirstError', () => {
  /** A form with one refused field and a message to fall back to. */
  function setup(html = '<input name="a" aria-invalid="true">') {
    const element = form(`${html}<p tabindex="-1">Refused</p>`);
    return { ref: { current: element }, fallback: { current: element.querySelector('p') }, field: element.querySelector('input') };
  }

  it('moves the focus to the refused field once the render that asks for it commits', () => {
    const { ref, field } = setup();
    const { rerender } = renderHook(({ request }) => useFocusFirstError(ref, request), { initialProps: { request: 0 } });
    expect(document.activeElement).toBe(document.body);
    rerender({ request: 1 });
    expect(document.activeElement).toBe(field);
  });

  it('asks again only for a new request', () => {
    const { ref, field } = setup();
    const { rerender } = renderHook(({ request }) => useFocusFirstError(ref, request), { initialProps: { request: 1 } });
    expect(document.activeElement).toBe(field);
    field.blur();
    rerender({ request: 1 });
    expect(document.activeElement).toBe(document.body);
    rerender({ request: 2 });
    expect(document.activeElement).toBe(field);
  });

  it('falls back when no field is refused, or when the refusal is not about a field', () => {
    const plain = setup('<input name="a">');
    renderHook(() => useFocusFirstError(plain.ref, 'refused', { fallback: plain.fallback }));
    expect(document.activeElement).toBe(plain.fallback.current);
    const marked = setup();
    renderHook(() => useFocusFirstError(marked.ref, 'refused', { fallback: marked.fallback, toField: false }));
    expect(document.activeElement).toBe(marked.fallback.current);
  });
});

