// Rich-text sanitizer for CMS-authored HTML (richtext fields).
//
// Editors are trusted-ish, but the published collection is world-readable
// data and rich text reaches the DOM via dangerouslySetInnerHTML, so every
// richtext value passes through this allowlist first. The policy is
// deny-by-default:
//   - allowed tags keep only their allowlisted attributes (href on <a>,
//     nothing anywhere else — no style, no event handlers, no target);
//   - actively dangerous elements are removed with their contents;
//   - any other unknown element is unwrapped so its text survives;
//   - hrefs must be relative or http(s)/mailto/tel — javascript: and
//     friends are dropped.
//
// DOM-based (DOMParser) rather than regex-based: the browser's parser is
// the same one that will interpret the output, so there is no parse
// differential to smuggle markup through.

import {
  RICH_TEXT_ALLOWED_TAGS,
  RICH_TEXT_DROP_WITH_CONTENT_TAGS,
  isSafeRichTextHref,
} from 'shared/richText';

const ALLOWED_TAGS = new Set(RICH_TEXT_ALLOWED_TAGS);

// Removed entirely, contents included — script bodies and iframe fallbacks
// must not leak into the page as text.
const DROP_WITH_CONTENT = new Set(RICH_TEXT_DROP_WITH_CONTENT_TAGS);
const HEADING_TAGS = new Set(['h2', 'h3', 'h4']);

// Defensive cap on total elements walked. A ~1MB Firestore doc could in
// principle nest far deeper than any legitimate editor content would; this
// keeps a pathological document bounded instead of pegging the main thread.
const MAX_NODES_WALKED = 20000;

function isEmbedSourceHeading(heading, doc) {
  const walker = doc.createTreeWalker(heading, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let text = '';
  let walked = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // Leave code examples alone and never scan a nested heading twice.
    if (++walked > MAX_NODES_WALKED || node.localName === 'code' || HEADING_TAGS.has(node.localName)) return false;
    if (node.nodeType === Node.TEXT_NODE) text += node.data;
  }
  text = text.trim();
  if (!text.startsWith('<')) return false;

  // Read the shape of the decoded paste without activating its contents.
  const template = doc.createElement('template');
  template.innerHTML = text;
  const embed = template.content.querySelector('iframe, object, embed, script');
  if (!embed) return false;
  // A tag name at the start of a heading can be ordinary prose. The HTML
  // parser implicitly closes the element even when the author did not.
  if (embed.localName !== 'embed' && !new RegExp(`</${embed.localName}\\s*>`, 'i').test(text)) return false;
  return Array.from(template.content.childNodes).every((node) =>
    node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.COMMENT_NODE
    || (node.nodeType === Node.TEXT_NODE && !node.data.trim()));
}

/** True for hrefs we allow on <a>: relative paths, fragments, http(s), mailto, tel. */
export function isSafeHref(value) {
  return isSafeRichTextHref(value);
}

// Builds a *fresh* output tree rather than mutating the parsed one in
// place. An earlier version unwrapped disallowed wrappers (div, span,
// font…) by repeatedly doing `parent.insertBefore(child.firstChild, child)`
// — but each such move relocates the *entire remaining nested subtree* in
// one call, and DOM implementations do O(subtree size) bookkeeping per
// move (rooted-document flags etc.), so a chain of n nested wrappers cost
// O(n^2)+ overall even though the node-visitation itself was linear.
// Nested unknown wrappers are exactly what unfiltered rich-text paste
// produces, so that cost was reachable from ordinary CMS content.
//
// Building fresh avoids the problem structurally: every node we append is
// either a brand-new (empty, or previously-appended-and-therefore-small)
// element or a text node, so every appendChild is O(1) — nothing we ever
// move carries an unprocessed subtree with it. Iterative (explicit stack)
// rather than recursive so pathological depth can't blow the JS call stack.
function cleanTree(sourceRoot, doc, { routeLink, omitEmbedSourceHeadings }) {
  const rootFragment = doc.createDocumentFragment();
  const stack = [
    { children: Array.from(sourceRoot.childNodes), index: 0, target: rootFragment },
  ];
  let walked = 0;
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.children.length) {
      stack.pop();
      continue;
    }
    if (walked++ > MAX_NODES_WALKED) return rootFragment;
    const child = frame.children[frame.index];
    frame.index += 1;

    if (child.nodeType === Node.TEXT_NODE) {
      frame.target.appendChild(doc.createTextNode(child.data));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) {
      // Comments, CDATA, processing instructions: gone.
      continue;
    }
    const tag = child.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      // Skip entirely — don't descend, contents go with it.
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      // Unknown-but-harmless wrapper: keep its children by appending them
      // straight into the current target, dropping the wrapper itself.
      stack.push({ children: Array.from(child.childNodes), index: 0, target: frame.target });
      continue;
    }
    if (omitEmbedSourceHeadings && HEADING_TAGS.has(tag) && isEmbedSourceHeading(child, doc)) {
      continue;
    }
    // Allowed element: rebuild it with only the allowlisted attributes.
    const clean = doc.createElement(tag);
    if (tag === 'a') {
      const href = child.getAttribute('href');
      if (href !== null && isSafeHref(href)) {
        const route = routeLink?.(href);
        clean.setAttribute('href', route?.href ?? href);
        if (route) clean.setAttribute('data-public-route', route.to);
        // Links in body copy may point anywhere the CMS allows; sever the
        // opener relationship either way.
        clean.setAttribute('rel', 'noopener noreferrer');
      }
    }
    frame.target.appendChild(clean);
    stack.push({ children: Array.from(child.childNodes), index: 0, target: clean });
  }
  return rootFragment;
}

/**
 * Move every heading up one level, keeping its look through data-size, when
 * none is an h2 (#2039). A section with a hidden title has no h2 of its own,
 * so a rich text that opens with a Heading 3 would follow the page h1 with
 * an h3. A text with a Heading 2 already has its top level, and lifting it
 * would merge its levels, so it keeps them.
 */
function liftHeadings(container, doc) {
  const headings = container.querySelectorAll('h2, h3, h4');
  if (headings.length === 0 || container.querySelector('h2')) return;
  for (const heading of headings) {
    const level = Number(heading.localName[1]);
    const lifted = doc.createElement(`h${level - 1}`);
    lifted.setAttribute('data-size', heading.localName);
    lifted.append(...heading.childNodes);
    heading.replaceWith(lifted);
  }
}

/**
 * Sanitize a CMS richtext value to the allowlisted subset. Always returns a
 * string; non-strings and parse failures come back as ''.
 *
 * `liftHeadings` moves the text's headings up a level for a section whose
 * block headings are h2 (see liftHeadings above).
 */
export function sanitizeHtml(html, options = {}) {
  if (typeof html !== 'string' || html === '') return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (!doc?.body) return '';
    const container = doc.createElement('div');
    container.appendChild(cleanTree(doc.body, doc, options));
    if (options.liftHeadings) liftHeadings(container, doc);
    return container.innerHTML;
  } catch {
    // Never let a pathological document take the renderer down with it.
    return '';
  }
}

export default sanitizeHtml;
