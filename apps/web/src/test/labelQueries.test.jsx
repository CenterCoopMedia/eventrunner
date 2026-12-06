// The scoped label queries must find exactly what the screen-wide ones find:
// they exist only to make the same lookup cheaper.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { getByLabelText, queryByLabelText } from './labelQueries.js';

function Field({ id, label, hint }) {
  return (
    <div>
      <label htmlFor={id}>{label}{hint ? <span> {hint}</span> : null}</label>
      <input id={id} />
    </div>
  );
}

describe('scoped label queries', () => {
  it('finds the control the screen-wide query finds', () => {
    render(
      <>
        <section><h2>Identity</h2><Field id="name" label="Event name" /><Field id="zone" label="Time zone" /></section>
        <section><h2>Venue</h2><Field id="venue" label="Venue name" /></section>
      </>,
    );
    for (const label of ['Event name', 'Time zone', 'Venue name']) {
      expect(getByLabelText(label)).toBe(screen.getByLabelText(label));
    }
  });

  it('matches a label on its whole text, nested text included', () => {
    render(<section><Field id="cap" label="Capacity" hint="(seats)" /></section>);
    expect(getByLabelText('Capacity (seats)')).toBe(screen.getByLabelText('Capacity (seats)'));
    expect(queryByLabelText('Capacity')).toBeNull();
  });

  it('still refuses a label that names two controls on the page', () => {
    render(
      <>
        <section><Field id="a" label="Email" /></section>
        <section><Field id="b" label="Email" /></section>
      </>,
    );
    expect(() => getByLabelText('Email')).toThrow(/multiple elements/i);
  });

  it('still counts an aria-label outside the section', () => {
    render(
      <>
        <section><Field id="a" label="Search" /></section>
        <input aria-label="Search" />
      </>,
    );
    expect(() => getByLabelText('Search')).toThrow(/multiple elements/i);
  });

  it('still counts one part of an aria-labelledby outside the section', () => {
    render(
      <>
        <section><Field id="a" label="Email" /></section>
        <span id="part-1">Email</span><span id="part-2">Required</span>
        <input aria-labelledby="part-1 part-2" />
      </>,
    );
    expect(() => screen.getByLabelText('Email')).toThrow(/multiple elements/i);
    expect(() => getByLabelText('Email')).toThrow(/multiple elements/i);
  });

  it('still counts two labels that join to the text outside the section', () => {
    render(
      <>
        <section><Field id="a" label="Work email" /></section>
        <label htmlFor="b">Work</label><label htmlFor="b">email</label><input id="b" />
      </>,
    );
    expect(() => screen.getByLabelText('Work email')).toThrow(/multiple elements/i);
    expect(() => getByLabelText('Work email')).toThrow(/multiple elements/i);
  });

  it('finds a control outside the label’s own section', () => {
    render(
      <>
        <section><label htmlFor="far">Far field</label></section>
        <input id="far" />
      </>,
    );
    expect(getByLabelText('Far field')).toBe(document.getElementById('far'));
  });

  it('accepts a pattern and a missing label as the screen query does', () => {
    render(<section><Field id="d" label="Domain verified" /></section>);
    expect(queryByLabelText(/domain verified/i)).toBe(document.getElementById('d'));
    expect(queryByLabelText('Not here')).toBeNull();
  });
});
