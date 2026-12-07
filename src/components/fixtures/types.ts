export type FixtureRoute = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: RegExp;
  handle: (req: { params: Record<string, string>; query: URLSearchParams; body: unknown }) => unknown;
};

/** Longest-real-string probes for the overflow check (CLAUDE.md: no text overflow at 320 px). */
export const LONG = {
  title: 'Sony WH-1000XM6 Wireless Industry-Leading Noise Canceling Over-Ear Headphones with Auto NC Optimizer, Crystal-Clear Hands-Free Calling, 40-Hour Battery Life — Midnight Black (2026 Model, Renewed Premium)',
  name: 'Maximiliana Alexandrina Vanderbilt-Montgomery',
  group: 'The Extended Hoffmann-Okonkwo Family Holiday Gift Exchange Committee 2026',
  occasion: "Grandma Rosalind's 90th Birthday Celebration Weekend at the Lake House",
  email: 'maximiliana.alexandrina.vanderbilt-montgomery@extremely-long-subdomain.example.co.uk',
  store: "Grandpa Joe's Hardware, Garden & Feed Supply (Main Street)",
  url: 'https://www.example-retailer-with-a-very-long-domain-name.com/products/sony-wh-1000xm6-wireless-noise-canceling-headphones-midnight-black?variant=48213947239847',
};
