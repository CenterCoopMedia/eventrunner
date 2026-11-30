// banner: the home page hero's look as a block any page can add (#1453).
//
// It draws through EventHero itself, so it keeps the hero's composition in
// every site style: the text on the theme band and the picture beside it,
// with the veil between them, never words over the photograph (#345). On a
// phone the picture stacks above the text, as the hero's does.
//
// The brand background is the flat brand color with the text in the page
// background color; a gradient that shades is banned (design brief §2.4).
// The theme publish gate holds that pair at 4.5:1 in every mode
// (THEME_CONTRAST_PAIRS), and the button switches to the light ground with
// strong brand text for the same reason (shared/buttonStyle).
import EventHero from '../EventHero.jsx';
import CtaBlock from './CtaBlock.jsx';
import { bannerFields } from './bannerBlockFields.js';
import './banner.css';

const BRAND_BUTTON = Object.freeze({ color: 'surface', textColor: 'accent-strong' });

export default function BannerBlock({ block }) {
  const banner = bannerFields(block);
  if (!banner) return null;
  const button = banner.button ? (
    <div className="mt-lg flex flex-wrap gap-sm">
      <CtaBlock block={{
        ...banner.button,
        size: 'large',
        publicLanguage: block.publicLanguage,
        ...(banner.background === 'brand' ? BRAND_BUTTON : null),
      }} />
    </div>
  ) : null;
  return (
    <div className={`banner-block banner-block--${banner.background}`} lang={block.publicLanguage}>
      <EventHero name={banner.heading} nameAs="h3" tagline={banner.text} image={banner.image} lazy>
        {button}
      </EventHero>
    </div>
  );
}
