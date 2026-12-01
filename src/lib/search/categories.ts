/** Category enum shared with platform's AI validator (`ParsedQuery.category`). */
export const CATEGORIES = [
  'tv', 'laptops', 'phones', 'headphones', 'audio', 'cameras', 'gaming', 'storage', 'computers',
  'appliances', 'kitchen', 'home', 'furniture', 'tools', 'toys', 'books', 'clothing', 'shoes',
  'sports', 'outdoors', 'beauty', 'health', 'grocery', 'pets', 'automotive', 'office',
] as const;

export type Category = (typeof CATEGORIES)[number];

/** Words (singular) that signal a category in a query and match product category/title text. */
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
