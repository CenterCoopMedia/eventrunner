// The refusals of a gallery's pictures, each on its own picture (issue 2622).
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: {}, features: {} }) }));

import GalleryFields from './GalleryFields.jsx';
import { ServerErrorSummary } from './formControls.jsx';

const REASON = 'This picture is already in the gallery.';
const ERROR = { status: 400, message: '', fieldErrors: [2, 3].map((n) => ({ field: `images.${n}.url`, message: `Picture ${n}: ${REASON}` })) };

function Form() {
  const formRef = useRef(null);
  const [error, setError] = useState(null);
  const errorFor = (field) => error?.fieldErrors.find((segment) => segment.field === field)?.message;
  const images = ['a', 'b', 'c'].map((name) => ({ url: `cms-images/${name}/${name}.png`, alt: name }));
  return (
    <form ref={formRef}>
      <ServerErrorSummary error={error} formRef={formRef} />
      <button type="button" onClick={() => setError(ERROR)}>Save</button>
      <GalleryFields values={{ layout: 'grid', images }} onChange={vi.fn()} errorFor={errorFor} />
    </form>
  );
}

describe('GalleryFields', () => {
  it('links each refused picture to its own row', () => {
    render(<Form />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    for (const n of [2, 3]) {
      fireEvent.click(screen.getByRole('button', { name: `Picture ${n}: ${REASON}` }));
      expect(screen.getByRole('textbox', { name: `Alt text for picture ${n}` })).toHaveFocus();
    }
  });
});
