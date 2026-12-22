// What stands in for the formatted text editor while it loads (#2318). The
// browser test e2e/admin-text-editor-room.spec.js measures the room it holds.
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const loaded = vi.hoisted(() => ({ resolve: null }));
vi.mock('./RichTextEditor.jsx', () => new Promise((resolve) => {
  loaded.resolve = () => resolve({ default: ({ label }) => <textarea aria-label={label} /> });
}));
import RichTextField from './RichTextField.jsx';

it('shows the stored text, cleaned and out of reach of the keyboard, until the editor is there', async () => {
  const { container } = render(<RichTextField label="Description" value={'<p>Read a <a href="/faq">budget</a>.</p><img src="x" onerror="alert(1)">'} onChange={() => {}} />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading formatted text editor…');
  const text = container.querySelector('.admin-rich-text');
  expect(text).toHaveTextContent('Read a budget.');
  expect(text).toHaveAttribute('inert');
  expect(text.querySelector('img')).toBeNull();

  await vi.waitFor(() => expect(loaded.resolve).toBeTypeOf('function'));
  loaded.resolve();
  expect(await screen.findByRole('textbox', { name: 'Description' })).toBeInTheDocument();
  expect(screen.queryByRole('status')).toBeNull();
});
