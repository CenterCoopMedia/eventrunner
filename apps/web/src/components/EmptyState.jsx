// Designed empty state: orients the reader with one plain sentence under a
// hairline rule, then offers exactly one next action (interface guidelines:
// Writing). The rule opens the block the way it opens any other section
// (design brief §2.1) — never a card. Builders pass the action as a single
// link or button element.
//
// The `empty-state` motif slot sits above the sentence (brief §3.8). It is
// the third and last place the public site renders a motif, which is what
// holds the three-per-page density rule (§2.3) without a counter. Under the
// `none` set — four of the six presets — it renders nothing at all, so this
// is the same block it was before. Under `botanical` it is Field Guide's
// unlabeled plate (visual story, Field Guide, moment 3); under
// `cartographic` the message uses the rule and text without an illustration.
//
// The admin has no motif layer at all (admin identity story): the room is
// not a preset, so nothing here is shared with it.
// The block sits inside a Plate, which is Field Guide's moment 3: "a section
// with no content yet renders the empty-state motif inside the plate frame
// with the label line blank and one plain sentence under it". The plate
// draws no frame and takes no space in the other five presets, so this is
// the same empty state they already had.
//
// `page` says that the block is the whole page, so its title is the page's one
// h1. Inside a page with its own h1 the title is an h2. Both look the same.
// `centered` is for a page that centers its own title (components/homeLook.js).
import { useState } from 'react';
import Motif, { useMotifArt } from './editorial/Motif.jsx';
import Plate from './editorial/Plate.jsx';
import Rule from './editorial/Rule.jsx';

export default function EmptyState({ title, description, action = null, page = false, centered = false }) {
  const Title = page ? 'h1' : 'h2';
  const art = useMotifArt('empty-state');
  // The saved copy of the site holds no drawing, so a block that opens with no
  // signal has none. It gets none later either: that would move the page.
  const [drawn] = useState(() => navigator.onLine !== false);
  return (
    <div className={centered ? 'py-lg text-center text-balance [--motif-side:center]' : 'py-lg'}>
      <Rule />
      <Plate className="mt-lg">
        {drawn ? <Motif slot="empty-state" src={art} /> : null}
        <Title className="mt-lg font-heading text-h3 font-semibold text-text-primary">{title}</Title>
        {description ? (
          <p className="mt-xs text-body text-text-secondary">{description}</p>
        ) : null}
        {action ? <div className="mt-md">{action}</div> : null}
      </Plate>
    </div>
  );
}
