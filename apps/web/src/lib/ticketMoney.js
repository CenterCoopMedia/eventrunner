// Ticket prices as text, apart from the order code so the home page can load
// them with its first paint.

/** Currency units follow the currency, including zero- and three-decimal currencies. */
export function currencyDigits(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch { return 2; }
}

export function formatTicketMoney(amount, currency) {
  if (!Number.isSafeInteger(amount) || !currency) return 'Not available';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() })
      .format(amount / (10 ** currencyDigits(currency)));
  } catch { return `${amount} ${currency}`; }
}
