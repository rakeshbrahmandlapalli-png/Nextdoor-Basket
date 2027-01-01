// A basket carried in a shop link, e.g. /s/<slug>?v=basket&items=<product id>.2_<product id>.1
// It holds product IDs and quantities only. Prices always come from the shop's own catalogue.

/** The data has an in-stock flag but no stock counts, so this is the only per-item limit we can enforce. */
export const MAX_QTY = 99;
export const MAX_BASKET_LINES = 30;

export type BasketLine = { productId: string; qty: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeBasket(lines: BasketLine[]) {
  return lines.map(({ productId, qty }) => `${productId}.${qty}`).join("_");
}

/** Anyone can write a link, so anything malformed is dropped. Returns null when nothing usable is left. */
export function decodeBasket(value: string | null | undefined): BasketLine[] | null {
  if (!value) return null;
  const lines: BasketLine[] = [];
  for (const part of value.split("_").slice(0, MAX_BASKET_LINES)) {
    const [productId, qty] = part.split(".");
    if (UUID.test(productId) && /^\d{1,2}$/.test(qty ?? "") && Number(qty) > 0) lines.push({ productId: productId.toLowerCase(), qty: Number(qty) });
  }
  return lines.length > 0 ? lines : null;
}
