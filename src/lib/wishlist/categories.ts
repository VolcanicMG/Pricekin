/** Item-type category enum (wishlist `ItemType`, also the AI item-type classifier's allowed values). */
export const CATEGORIES = [
  'tv', 'laptops', 'phones', 'headphones', 'audio', 'cameras', 'gaming', 'storage', 'computers',
  'appliances', 'kitchen', 'home', 'furniture', 'tools', 'toys', 'books', 'clothing', 'shoes',
  'sports', 'outdoors', 'beauty', 'health', 'grocery', 'pets', 'automotive', 'office',
] as const;

export type Category = (typeof CATEGORIES)[number];

/** Words (singular) that signal a category in an item title. */
export const CATEGORY_KEYWORDS: Record<Category, string[]> = {
  tv: ['tv', 'television', 'oled', 'qled'],
  laptops: ['laptop', 'notebook', 'macbook', 'chromebook'],
  phones: ['phone', 'smartphone', 'iphone', 'cellphone'],
  headphones: ['headphone', 'earbud', 'earphone', 'airpod', 'headset'],
  audio: ['speaker', 'soundbar', 'amplifier', 'subwoofer'],
  cameras: ['camera', 'camcorder', 'gopro', 'lens'],
  gaming: ['console', 'playstation', 'xbox', 'nintendo', 'gamepad', 'controller'],
  storage: ['ssd', 'hdd', 'nvme', 'flash drive', 'memory card', 'sd card', 'hard drive'],
  computers: ['desktop', 'monitor', 'keyboard', 'mouse', 'router', 'webcam', 'tablet'],
  appliances: ['refrigerator', 'fridge', 'dishwasher', 'washer', 'dryer', 'microwave', 'oven'],
  kitchen: ['blender', 'toaster', 'cookware', 'kettle', 'skillet', 'knife', 'mixer', 'air fryer', 'coffee maker'],
  home: ['vacuum', 'mattress', 'lamp', 'bedding', 'curtain', 'rug'],
  furniture: ['sofa', 'couch', 'chair', 'desk', 'table', 'bookshelf'],
  tools: ['drill', 'saw', 'wrench', 'toolbox', 'screwdriver'],
  toys: ['toy', 'lego', 'puzzle', 'doll'],
  books: ['book', 'novel', 'textbook'],
  clothing: ['shirt', 'jacket', 'jeans', 'dress', 'hoodie', 'coat'],
  shoes: ['shoe', 'sneaker', 'boot', 'sandal'],
  sports: ['bike', 'treadmill', 'dumbbell', 'yoga'],
  outdoors: ['tent', 'backpack', 'sleeping bag', 'hiking'],
  beauty: ['makeup', 'perfume', 'skincare', 'shampoo'],
  health: ['vitamin', 'supplement', 'thermometer'],
  grocery: ['coffee', 'snack', 'cereal'],
  pets: ['dog', 'cat', 'pet'],
  automotive: ['tire', 'dash cam', 'car'],
  office: ['printer', 'stapler', 'notebook paper', 'ink'],
};

/** Crude English singular: "tvs"→"tv", "batteries"→"battery", "boxes"→"box"; short words and "-ss" are left alone. */
function singular(w: string): string {
  if (w.length < 3 || w.endsWith('ss') || w.endsWith('us')) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** First category (enum order) with a keyword in `title`: whole words (plural ok) or multi-word phrases. */
export function guessCategory(title: string): Category | undefined {
  const s = ` ${title.normalize('NFC').toLowerCase()} `;
  const words = s.split(/[^\p{L}\p{N}'-]+/u).map((t) => t.replace(/^[-']+|[-']+$/g, '')).filter(Boolean);
  return (
    CATEGORIES.find((c) => CATEGORY_KEYWORDS[c].some((k) => (k.includes(' ') ? s.includes(` ${k}`) : words.some((w) => w === k || singular(w) === k)))) ??
    // Big screens and TV panel types are TVs even with no keyword ("Hisense 55 inch U8").
    (/\b(?:[4-9]\d|1\d\d)\s*(?:-|\s)?(?:inch|in\b|")|\b(?:mini[\s-]?led|qled|oled)\b/.test(s) ? 'tv' : undefined)
  );
}
