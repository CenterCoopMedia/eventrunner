// banner: the home page hero's look as a block any page can add (#1453).
//
// It draws through EventHero itself, so it keeps the hero's composition in
// every site style: the text on the theme band and the picture beside it,
// with the veil between them, never words over the photograph (#345). On a
// phone the picture stacks above the text, as the hero's does.
//
// The brand backgrounds, the flat brand color and the brand gradient
// between the brand color and its strong step (banner.css), set the text in
// the page background color. The theme publish gate holds that text at 4.5:1
// on both brand tokens in every mode (THEME_CONTRAST_PAIRS), and the button
// switches to the light ground with strong brand text for the same reason
// (shared/buttonStyle).
import EventHero from '../EventHero.jsx';
import CtaBlock from './CtaBlock.jsx';
import { bannerFields } from './bannerBlockFields.js';
import { useAboveTitle, useBlockHeading } from './blockHeading.js';
import './banner.css';

const BRAND_BUTTON = Object.freeze({ color: 'surface', textColor: 'accent-strong' });

export default function BannerBlock({ block }) {
  const banner = bannerFields(block);
  const heading = useBlockHeading();
  const aboveTitle = useAboveTitle();
  if (!banner) return null;
  const button = banner.button ? (
    <div className="mt-lg flex flex-wrap gap-sm">
      <CtaBlock block={{
        ...banner.button,
        size: 'large',
        publicLanguage: block.publicLanguage,
        ...(banner.background === 'brand' || banner.background === 'gradient' ? BRAND_BUTTON : null),
      }} />
    </div>
  ) : null;
  return (
    <div
      className={[
        'banner-block',
        `banner-block--${banner.background}`,
        banner.gradient ? '' : 'banner-block--no-gradient',
        banner.imageSize === 'theme' ? '' : `banner-block--size-${banner.imageSize}`,
        banner.imageSide === 'start' ? 'banner-block--image-start' : '',
      ].filter(Boolean).join(' ')}
      lang={block.publicLanguage}
    >
      <EventHero name={banner.heading} nameAs={aboveTitle ? 'p' : `h${heading.level}`} tagline={banner.text} image={banner.image} lazy>
        {button}
      </EventHero>
    </div>
  );
}
