// The promo code field on the ticket review step (ADR 0004). The server
// prices the code; this only asks for a preview to
// show the lower total. The reservation checks the code again.
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { PublicLink as Link } from '../PublicLink.jsx';
import { secondaryActionClass } from '../controlClasses.js';
import { TextField } from '../forms/publicForm.jsx';

export default function PromoCodeField({ code, applied, error, busy, unknown, onChange, onApply, onRemove, onContinueWithoutPromo }) {
  const { text } = usePublicLanguage();
  if (applied) {
    return (
      <div className="flex flex-wrap items-center gap-sm">
        <p>{text('Promo code', 'Se aplicó el código promocional')} <span className="font-data font-semibold">{applied.code}</span>{text(' is applied.', '.')}</p>
        <button type="button" className={secondaryActionClass} onClick={onRemove}>{text('Remove code', 'Quitar el código')}</button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-end gap-sm">
      <div className="min-w-0 grow">
        <TextField
          label={text('Promo code', 'Código promocional')} value={code} error={error || undefined} readOnly={busy || unknown} autoComplete="off" autoCapitalize="characters" maxLength={32}
          onChange={onChange}
          // Enter applies the code. The review form's own submit is Pay.
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (!busy && !unknown) onApply(); } }}
        />
      </div>
      {unknown ? (
        <div className="w-full space-y-xs">
          <p role="status">{text('We don’t know whether the promo code applies. The code check doesn’t place an order.', 'No sabemos si el código promocional es válido. Revisar el código no crea un pedido.')}</p>
          <div className="flex flex-wrap gap-sm">
            <button type="button" className={secondaryActionClass} onClick={onContinueWithoutPromo}>{text('Continue without a promo code', 'Continuar sin código promocional')}</button>
            <Link to="/tickets/status" target="_blank" rel="noopener" className={secondaryActionClass}>{text('How to find an earlier order (opens in a new tab)', 'Cómo encontrar un pedido anterior (se abre en una pestaña nueva)')}</Link>
          </div>
        </div>
      ) : (
        <button type="button" className={secondaryActionClass} aria-busy={busy} aria-disabled={busy} onClick={onApply}>{busy ? text('Checking code…', 'Revisando el código…') : text('Apply code', 'Aplicar el código')}</button>
      )}
    </div>
  );
}
