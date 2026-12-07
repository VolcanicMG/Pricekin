// v0.30 "Find it at": plain links to each store's own search. Pure; nothing is fetched server-side, no affiliate tags.

/** Fixed list: store name, the listing retailer it stands for (null = never hidden), and its search URL prefix. */
const STORES: { name: string; retailer: RegExp | null; search: string }[] = [
  { name: 'Amazon', retailer: /^(amazon\.[a-z.]{2,6}|amzn\.com)$/, search: 'https://www.amazon.com/s?k=' },
  { name: 'Walmart', retailer: /^walmart\.com$/, search: 'https://www.walmart.com/search?q=' },
  { name: 'Best Buy', retailer: /^bestbuy\.com$/, search: 'https://www.bestbuy.com/site/searchpage.jsp?st=' },
  { name: 'Target', retailer: /^target\.com$/, search: 'https://www.target.com/s?searchTerm=' },
  { name: 'eBay', retailer: /^ebay\.com$/, search: 'https://www.ebay.com/sch/i.html?_nkw=' },
  { name: 'Google Shopping', retailer: null, search: 'https://www.google.com/search?tbm=shop&q=' },
];
const MAX_QUERY = 80;

/**
 * The search words for a product: brand + model when both are known (model alone when it already names the brand),
 * else the title. Control characters dropped, whitespace collapsed, cut at a word boundary to 80 characters.
 */
export function searchQuery(p: { title: string; brand: string | null; model: string | null }): string {
  const tidy = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const brand = tidy(p.brand ?? '');
  const model = tidy(p.model ?? '');
  let q = brand && model ? (model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`) : tidy(p.title);
  if (q.length > MAX_QUERY) {
    const cut = q.slice(0, MAX_QUERY + 1);
    q = (cut.lastIndexOf(' ') > MAX_QUERY / 2 ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, MAX_QUERY)).trim();
  }
  return q;
}

/**
 * "Find it at" links for a product, minus stores it already has a listing at.
 * @param retailers The product's listing retailers (`listings.retailer`).
 */
export function findAtLinks(p: { title: string; brand: string | null; model: string | null }, retailers: string[]): { name: string; url: string }[] {
  const q = searchQuery(p);
  if (!q) return [];
  return STORES.filter((s) => !s.retailer || !retailers.some((r) => s.retailer!.test(r))).map((s) => ({ name: s.name, url: s.search + encodeURIComponent(q) }));
}
