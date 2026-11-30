/**
 * The name of an order line as the customer reads it. A stamp made on the home page's bot card is named there by
 * its card name ("עגול 40"), so from the cart on it reads "עגול 40 (PRINT R 540)": the name the customer chose it by,
 * then the catalog title that the studio, the reports and the invoice keep using. A line without a card name reads
 * its catalog title alone. Pure on purpose: the cart and the checkout import it, and the browser must not load the
 * catalog (see stamp-bot/card-types.ts).
 */
export function lineName(line: { productName: string; cardName?: string | null }): string {
  const card = (line.cardName ?? '').trim();
  return card && card !== line.productName ? `${card} (${line.productName})` : line.productName;
}
