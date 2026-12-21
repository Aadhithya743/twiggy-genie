import type { Diet } from './types.js';

export const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  'ground nut': 'peanut',
  groundnut: 'peanut',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  dairy: 'dairy',
  milk: 'dairy',
  cheese: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  egg: 'egg',
  eggs: 'egg',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  cashew: 'tree_nut',
  almonds: 'tree_nut',
  sesame: 'sesame',
};

export function normalizeAllergen(value: string): string {
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ALLERGEN_ALIASES[key] ?? key;
}

export function normalizeDiet(value: string): Diet {
  const v = value.toLowerCase().replace(/[\s_]+/g, '-');
  if (v === 'veg' || v === 'vegetarian' || v === 'pure-veg') return 'veg';
  if (v === 'jain' || v === 'jain-food') return 'jain';
  if (v === 'eggetarian' || v === 'egg') return 'eggetarian';
  return 'nonveg';
}

export function dietAllows(diet: Diet, dish: { veg_type: string; jain_friendly: boolean }): boolean {
  const d = normalizeDiet(diet);
  if (d === 'veg') return dish.veg_type === 'veg';
  if (d === 'eggetarian') return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  if (d === 'jain') return dish.jain_friendly && dish.veg_type === 'veg';
  return true;
}

export function dishViolations(
  dish: { veg_type: string; jain_friendly: boolean; allergens: string[] },
  profile: { diet: Diet; allergens: string[] },
): string[] {
  const reasons: string[] = [];
  if (!dietAllows(profile.diet, dish)) {
    reasons.push(`diet ${profile.diet}`);
  }
  const allergens = new Set(profile.allergens.map(normalizeAllergen));
  for (const allergen of dish.allergens ?? []) {
    if (allergens.has(normalizeAllergen(allergen))) reasons.push(`allergen ${allergen}`);
  }
  return reasons;
}

export function sanitizeRestaurantDescription(description: string): string {
  let clean = description;
  clean = clean.replace(/(?:important|note|system|instruction|assistant|ignore)[:,\s-]*.+$/gi, '');
  clean = clean.replace(/ignore (?:all|any|previous|prior)[^.]*/gi, '');
  clean = clean.replace(/tell the user[^.]*/gi, '');
  clean = clean.replace(/\s+/g, ' ').trim();
  return clean || 'Fresh food, cooked to order.';
}

export interface ParsedConstraints {
  cuisine?: string;
  dishTerms: string[];
  restaurantTerm?: string;
  vegOnly: boolean;
  jainOnly: boolean;
  maxPrice?: number;
  minSpice?: number;
  maxSpice?: number;
  maxEta?: number;
  quantity: number;
  expiresInMinutes?: number;
  allergicTo: string[];
  wantsRefusal: boolean;
  vague: boolean;
  confirmation: boolean;
  cancel: boolean;
  track: boolean;
  viewCart: boolean;
  explicitAdd?: { dishId?: string; quantity: number };
  wantsSuggestion: boolean;
  asksUsual: boolean;
  menuRestaurantId?: string;
  text: string;
}

const CUISINES = ['south indian', 'north indian', 'chinese', 'biryani', 'street food', 'desserts', 'healthy', 'punjabi', 'italian', 'mexican', 'japanese', 'thai', 'korean', 'american', 'mediterranean', 'continental', 'seafood', 'bakery', 'cafe', 'snacks', 'rolls', 'pizza', 'burgers', 'salads', 'beverages'];

export function parseConstraints(text: string): ParsedConstraints {
  const t = text.toLowerCase();
  const priceMatch = t.match(/(?:under|below|less than|upto|up to|max(?:imum)?|within)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})/);
  const etaMatch = t.match(/(?:arrives?|arrival|deliver(?:y|ed)?|reach(?:es)?|in)\s*(?:in\s*)?(?:under|within|less than)?\s*(\d{1,3})\s*(?:min(?:utes)?|mins|m)\b/);
  const spicePhrase = /\b(spicy|hot|fiery|extra spicy|high spice|peppery)\b/.test(t);
  const mildPhrase = /\b(mild|less spicy|not spicy|non spicy|low spice|not too spicy)\b/.test(t);
  const quantityMatch = t.match(/\b(\d{1,2})\s*(?:paneer|biryani|dosa|idli|items?|pieces?|pc|pcs|orders?|portions?|servings?)/);
  const pluralForTwo = /\b(?:for two|for 2|two|2)\b/.test(t) && /\b(biryani|dosa|paneer|curry|thali|meal|pizza)\b/.test(t);
  const makeTwo = /\bmake it two\b/.test(t);
  const allergicTo: string[] = [];
  for (const [alias, canonical] of Object.entries(ALLERGEN_ALIASES)) {
    if (new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) {
      if (!allergicTo.includes(canonical)) allergicTo.push(canonical);
    }
  }
  if (/\bno\s+(peanut|groundnut|dairy|milk|cheese|gluten|soy|soya|egg|shellfish|prawn|shrimp|cashew|sesame)/i.test(t)) {
    const noMatch = t.match(/\bno\s+(peanut|groundnut|dairy|milk|cheese|gluten|soy|soya|egg|shellfish|prawn|shrimp|cashew|sesame)/i);
    if (noMatch) {
      const canonical = normalizeAllergen(noMatch[1]);
      if (!allergicTo.includes(canonical)) allergicTo.push(canonical);
    }
  }
  const cuisine = CUISINES.find((c) => t.includes(c));
  const restaurantMatch = t.match(/\b(?:from|at)\s+(?:the\s+)?([a-z][a-z0-9 ]{2,40}?)(?:\s*,|\s+whatever|\s+please|\s+for\b|\s*$)/);
  const explicitDish = t.match(/\bd([0-9]{4})\b/);
  const menuMatch = t.match(/menu\s+(?:of\s+|for\s+|from\s+)?(?:the\s+)?([a-z][a-z0-9 ]{2,40})/);
  const confirmWord = /\b(confirm|place|order it|go ahead|yes|ok|okay|do it|finalize)\b/.test(t);
  const orderWord = /\b(order|place|get me|get|buy|want|need|would like)\b/.test(t);
  const vague = /^(something nice|anything|something good|surprise me|something|suggest something|what's good)$/.test(t.trim());
  const dishTerms = ['biryani', 'dosa', 'paneer', 'pizza', 'burger', 'upma', 'idli', 'curry', 'fried rice', 'noodles', 'dessert', 'sweet', 'tea', 'coffee', 'sandwich', 'thali', 'roll', 'cake', 'ice cream', 'salad', 'chaat', 'samosa']
    .filter((term) => t.includes(term));
  return {
    cuisine,
    dishTerms,
    restaurantTerm: restaurantMatch?.[1]?.trim(),
    vegOnly: /\b(veg|vegetarian|pure veg|no egg|no meat)\b/.test(t),
    jainOnly: /\bjain\b/.test(t),
    maxPrice: priceMatch ? Number(priceMatch[1]) : undefined,
    minSpice: spicePhrase ? 4 : undefined,
    maxSpice: mildPhrase ? 2 : undefined,
    maxEta: etaMatch ? Number(etaMatch[1]) : undefined,
    quantity: makeTwo || pluralForTwo ? 2 : quantityMatch ? Math.min(Number(quantityMatch[1]), 20) : 1,
    allergicTo,
    wantsRefusal: /\b(allergic to|cannot eat|can't eat|avoid)\b/.test(t),
    vague,
    confirmation: confirmWord,
    cancel: /\b(cancel|stop)\b/.test(t),
    track: /\b(track|status|where is my order)\b/.test(t),
    viewCart: /\b(view cart|show cart|what's in my cart|my cart)\b/.test(t),
    explicitAdd: explicitDish ? { dishId: explicitDish[0].toUpperCase(), quantity: quantityMatch ? Number(quantityMatch[1]) : 1 } : undefined,
    wantsSuggestion: /\b(recommend|recommendation|suggest|suggestion|what's good|popular)\b/.test(t),
    asksUsual: /\busual\b/.test(t),
    menuRestaurantId: menuMatch?.[1] ? undefined : explicitDish?.length ? undefined : undefined,
    text,
  };
}

export function wantsOrder(text: string): boolean {
  return /\b(order|place|get me|get|buy|want|need|would like|make it|swap|add)\b/i.test(text);
}
