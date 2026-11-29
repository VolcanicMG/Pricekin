/** What an adapter pulls from one retailer page/API response. Text is already cleaned (H10). */
export type Extracted = {
  title: string;
  brand: string | null;
  category: string | null;
  gtin: string | null;
  model: string | null;
  externalId: string | null;
  priceCents: number;
  listPriceCents: number | null;
  inStock: boolean;
  imageUrl: string | null;
  unitQty: number | null;
  unitKind: string | null;
};
