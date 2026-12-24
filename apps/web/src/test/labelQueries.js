// Label queries that cost a section, not a page.
//
// getByLabelText asks every form control in its container for its labels,
// and jsdom answers each by walking the whole document, once more for every
// <label for>. After any DOM change on the event settings page (116 controls,
// 41 labels) one screen-wide query takes about 400ms; the same query inside
// the matching label's own panel takes about 50ms. In AdminSettings and
// AdminBranding that walk was over 60% of the run time.
//
// These queries keep Testing Library's lookup and its results. They run it
// inside the nearest <section> that holds the one <label> whose text matches
// and the control that label names. Testing Library also matches each part
// of a control's labels and of its aria-labelledby, and those parts joined.
// So whenever another label, or an aria-labelledby part, is part of the text,
// or that section cannot be shown (no such name, two of them, a regex, extra
// options, a control outside the section), they run the screen-wide query
// instead, so a result never differs from screen's.
import { screen, within } from '@testing-library/react';

const CONTROL_NAMES = new Set(['BUTTON', 'METER', 'OUTPUT', 'PROGRESS', 'SELECT', 'TEXTAREA', 'INPUT']);

// The text Testing Library matches a <label> on: its text, without the text
// of any control inside it, trimmed and with whitespace collapsed.
function labelText(node) {
  if (CONTROL_NAMES.has(node.nodeName)) return '';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  return Array.from(node.childNodes, labelText).join('');
}
const normalize = (text) => text.trim().replace(/\s+/g, ' ');

// The text Testing Library takes from an element that aria-labelledby names.
const referencedText = (element) => (element.nodeName === 'LABEL'
  ? labelText(element)
  : element.value || element.textContent);

// A label part that is not empty and appears in the text could join with
// other parts into a second match, so the scoped query cannot be trusted.
const partOf = (part, text) => {
  const normalized = normalize(part ?? '');
  return normalized !== '' && text.includes(normalized);
};

function sectionFor(text, options) {
  if (typeof text !== 'string') return null;
  if (options && Object.keys(options).some((key) => key !== 'selector')) return null;
  const labels = Array.from(document.querySelectorAll('label'));
  const matching = labels.filter((label) => normalize(labelText(label)) === text);
  const ariaLabelled = Array.from(document.querySelectorAll('[aria-label]'))
    .filter((element) => normalize(element.getAttribute('aria-label')) === text);
  if (matching.length + ariaLabelled.length !== 1) return null;
  const [label] = matching;
  if (labels.some((other) => other !== label && partOf(labelText(other), text))) return null;
  for (const element of document.querySelectorAll('[aria-labelledby]')) {
    for (const id of element.getAttribute('aria-labelledby').split(/[\t\n\f\r ]+/)) {
      const named = document.getElementById(id);
      if (named && partOf(referencedText(named), text)) return null;
    }
  }
  if (!label) return ariaLabelled[0].parentElement;
  const control = label.control;
  let section = label.closest('section');
  // A label outside any section: the nearest element that holds its control.
  if (!section && control) for (section = label; !section.contains(control);) section = section.parentElement;
  if (!section || (control && !section.contains(control))) return null;
  return section;
}

const scope = (text, options) => {
  const section = sectionFor(text, options);
  return section ? within(section) : screen;
};

export const getByLabelText = (text, options) => scope(text, options).getByLabelText(text, options);
export const queryByLabelText = (text, options) => scope(text, options).queryByLabelText(text, options);

// getByRole has the same cost: it works out the name of every element with
// that role, and on the branding page one button query took longer than the
// click it was for. These find the elements whose own text holds the name,
// then ask Testing Library inside each one's parent, so its lookup still
// decides and a hidden element still does not match. Anything but one result
// asks the whole screen, with screen's result or error.
const referenced = (ids) => ids.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(referencedText).join(' ');
const nameText = (element) => normalize(element.hasAttribute('aria-labelledby')
  ? referenced(element.getAttribute('aria-labelledby'))
  : element.getAttribute('aria-label')
    ?? (element.nodeName === 'FIELDSET' ? element.querySelector(':scope > legend') : element)?.textContent
    ?? '');
const named = (role, selector) => (name) => {
  const parents = new Set(Array.from(document.querySelectorAll(selector))
    .filter((element) => nameText(element).includes(name)).map((element) => element.parentElement));
  const found = new Set([...parents].flatMap((parent) => within(parent).queryAllByRole(role, { name })));
  return found.size === 1 ? [...found][0] : screen.getByRole(role, { name });
};
export const getButton = named('button', 'button');
export const getGroup = named('group', 'fieldset, [role="group"]');
export const getRadio = named('radio', 'input[type="radio"]');
