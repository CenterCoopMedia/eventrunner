import { lazy, Suspense } from 'react';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

// A page can paint its photo while the optional caption code loads. Keep
// that plain figure if the enhancement chunk or its stylesheet fails.
const CaptionedImageFigure = lazy(() => import('./CaptionedImageFigure.jsx').catch(
  () => ({ default: ({ fallback }) => fallback }),
));

export default function ImageFigure({
  children,
  placement,
  assetPath,
  className,
  style,
  mediaClassName,
  legacyCaptionClass = 'mt-2xs font-data text-caption text-text-secondary',
}) {
  const { language: pageLanguage, text: localized } = usePublicLanguage();
  const placedCaption = typeof placement.caption === 'string' ? placement.caption.trim() : '';
  const placedCredit = typeof placement.credit === 'string' ? placement.credit.trim() : '';
  const legacyCaption = placement.captionMode === 'hidden' ? '' : placedCaption;
  // The plain figure is also the fallback if the caption code fails to load,
  // so it keeps a credit staff typed for this placement.
  const plain = legacyCaption || placedCredit || className || mediaClassName ? (
    <figure className={className} style={style} lang={placement.publicLanguage}>
      {mediaClassName ? <div className={mediaClassName}>{children}</div> : children}
      {legacyCaption || placedCredit ? (
        <figcaption className={legacyCaptionClass}>
          {legacyCaption}
          {legacyCaption && placedCredit ? ' ' : null}
          {placedCredit ? <small lang={pageLanguage}>{localized('Credit:', 'Crédito:')} {placedCredit}</small> : null}
        </figcaption>
      ) : null}
    </figure>
  ) : children;
  if (!assetPath && !placement.captionMode && !placement.captionAlign && !placedCredit) return plain;

  return (
    <Suspense fallback={plain}>
      <CaptionedImageFigure
        assetPath={assetPath}
        placement={placement}
        placedCaption={placedCaption}
        placedCredit={placedCredit}
        className={className}
        style={style}
        mediaClassName={mediaClassName}
        fallback={plain}
      >
        {children}
      </CaptionedImageFigure>
    </Suspense>
  );
}
