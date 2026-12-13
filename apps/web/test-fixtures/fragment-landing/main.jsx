// A link from a scrolled page to a footer the next page holds back while it
// loads, with a placeholder above the reader that the test swaps for a block
// of another height (e2e/fragment-landing.spec.js).
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import ScrollReset from '../../src/components/ScrollReset.jsx';

const params = new URLSearchParams(window.location.search);
const placeholderHeight = Number(params.get('placeholder'));
const blockHeight = Number(params.get('block'));
const replace = params.has('replace');

function Target() {
  const [swapped, setSwapped] = useState(false);
  const [loaded, setLoaded] = useState(false);
  window.fixture = { swap: () => setSwapped(true), draw: () => setLoaded(true) };
  return (
    <>
      {/* replace: a lazy block takes the placeholder's place (a DOM change).
          Otherwise the same element changes height, as an image does when
          it loads (no DOM change). */}
      {!replace
        ? <div style={{ height: swapped ? blockHeight : placeholderHeight }} />
        : swapped
          ? <section key="block" style={{ height: blockHeight }} />
          : <div key="placeholder" style={{ height: placeholderHeight }} />}
      {Array.from({ length: 14 }, (_, row) => <p key={row} style={{ height: 100, margin: 0 }}>Row {row}</p>)}
      {loaded ? null : <div data-page-load data-loading-stage="loading" />}
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={['/from']}>
    <ScrollReset />
    <div className="page-surface">
      <main id="main-content">
        <Routes>
          <Route path="/from" element={<div style={{ height: 5000 }}><Link id="go" to="/to#site-footer">Footer</Link></div>} />
          <Route path="/to" element={<Target />} />
        </Routes>
      </main>
      <footer id="site-footer" style={{ height: 200 }}>Footer</footer>
    </div>
  </MemoryRouter>,
);
