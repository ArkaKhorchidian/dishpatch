// Keyword parser. Used when Nebius is slow, down, or unconfigured, so the bot never hangs.
// Returns the same shape as the Nebius parser.

const CATEGORY_WORDS = {
  main: ['turkey', 'ham', 'roast', 'brisket', 'lasagna', 'chicken', 'beef', 'lamb', 'salmon', 'prime rib', 'tenderloin', 'pot roast', 'casserole', 'curry', 'tofurky', 'wellington', 'pork', 'duck', 'goose', 'meatloaf', 'enchiladas', 'biryani', 'paella'],
  side: ['potato', 'potatoes', 'mash', 'stuffing', 'dressing', 'mac', 'macaroni', 'yams', 'green beans', 'beans', 'carrots', 'brussels', 'sprouts', 'corn', 'rice', 'gratin', 'cranberry', 'gravy', 'veggies', 'vegetables', 'squash', 'pilaf', 'dolma', 'kugel'],
  salad: ['salad', 'slaw'],
  appetizer: ['cheese board', 'charcuterie', 'dip', 'chips', 'crackers', 'deviled eggs', 'shrimp cocktail', 'appetizer', 'apps', 'hummus', 'crudite', 'bruschetta', 'olives'],
  bread: ['bread', 'rolls', 'biscuits', 'cornbread', 'baguette', 'focaccia', 'challah'],
  dessert: ['pie', 'cake', 'cookies', 'brownies', 'pudding', 'tart', 'cheesecake', 'dessert', 'ice cream', 'baklava', 'fudge', 'trifle', 'yule log', 'cupcakes', 'cobbler', 'crumble'],
  drink: ['wine', 'beer', 'cider', 'eggnog', 'champagne', 'prosecco', 'soda', 'juice', 'cocktail', 'punch', 'whiskey', 'bourbon', 'drinks', 'sparkling', 'coffee', 'tea', 'cocoa', 'seltzer', 'water'],
};

const CONTAINS_WORDS = {
  meat: ['turkey', 'ham', 'brisket', 'chicken', 'beef', 'lamb', 'pork', 'bacon', 'sausage', 'prime rib', 'meatball', 'meatloaf', 'duck', 'goose', 'charcuterie', 'prosciutto', 'pot roast', 'tenderloin', 'wellington'],
  fish: ['salmon', 'tuna', 'cod', 'fish', 'anchov'],
  shellfish: ['shrimp', 'crab', 'lobster', 'oyster', 'clam', 'scallop', 'mussel', 'paella'],
  dairy: ['cheese', 'mac', 'butter', 'cream', 'milk', 'gratin', 'cheesecake', 'eggnog', 'ice cream', 'mash', 'mashed', 'pudding', 'lasagna', 'fudge', 'cocoa'],
  eggs: ['egg', 'cake', 'cookies', 'brownies', 'pie', 'cheesecake', 'eggnog', 'quiche', 'kugel', 'cupcake'],
  nuts: ['pecan', 'walnut', 'almond', 'peanut', 'pistachio', 'hazelnut', 'cashew', 'baklava', 'nut'],
  gluten: ['bread', 'rolls', 'biscuit', 'pie', 'cake', 'cookie', 'brownie', 'stuffing', 'mac', 'pasta', 'lasagna', 'cracker', 'beer', 'cornbread', 'baguette', 'focaccia', 'tart', 'cobbler', 'crumble', 'baklava', 'cupcake', 'challah', 'gravy', 'wellington'],
  alcohol: ['wine', 'beer', 'cider', 'champagne', 'prosecco', 'whiskey', 'bourbon', 'cocktail', 'eggnog', 'rum'],
};

const RESTRICTION_PATTERNS = [
  ['vegan', /\bvegan\b/i],
  ['vegetarian', /\bveg(etari[ae]n|gie)\b|\bdon'?t eat meat\b|\bno meat\b/i],
  ['pescatarian', /\bpesc[ae]tarian\b/i],
  ['gluten-free', /\bgluten[- ]?free\b|\bceliac\b|\bcoeliac\b|\bno gluten\b|\bgf\b/i],
  ['dairy-free', /\bdairy[- ]?free\b|\blactose\b|\bno dairy\b/i],
  ['nut-allergy', /\bnut allerg|\ballergic to (pea)?nuts?\b|\b(pea)?nut[- ]free\b|\bno nuts\b/i],
  ['shellfish-allergy', /\bshellfish allerg|\ballergic to shellfish\b|\bno shellfish\b/i],
  ['egg-allergy', /\begg allerg|\ballergic to eggs?\b/i],
  ['no-alcohol', /\bsober\b|\bdon'?t drink\b|\bno alcohol\b/i],
];

function has(text, word) {
  return new RegExp(`\\b${word.replace(/\s+/g, '\\s+')}`, 'i').test(text);
}

export function categorize(name) {
  // Longest keyword match wins ("cheese board" beats "cheese", "pot roast" beats "roast").
  let best = { cat: 'other', len: 0 };
  for (const [cat, words] of Object.entries(CATEGORY_WORDS)) {
    for (const w of words) if (has(name, w) && w.length > best.len) best = { cat, len: w.length };
  }
  // A "pie" that's a meat pie is still dessert by keyword; fine for a fallback.
  return best.cat;
}

export function containsOf(name) {
  const out = [];
  for (const [a, words] of Object.entries(CONTAINS_WORDS)) {
    if (words.some((w) => has(name, w))) out.push(a);
  }
  if (/\b(vegan|veggie|vegetarian|tofu)\b/i.test(name)) return out.filter((x) => !['meat', 'fish', 'shellfish'].includes(x));
  if (/\bgluten[- ]?free\b|\bgf\b/i.test(name)) return out.filter((x) => x !== 'gluten');
  if (/\b(nut[- ]?free)\b/i.test(name)) return out.filter((x) => x !== 'nuts');
  return out;
}

export function restrictionsOf(text) {
  const out = RESTRICTION_PATTERNS.filter(([, re]) => re.test(text)).map(([k]) => k);
  if (out.includes('vegan')) return out.filter((r) => r !== 'vegetarian');
  return out;
}

const NAME_RE = /\b(?:[Ii]'?m|[Ii] am|[Tt]his is|[Ii]t'?s|[Nn]ame'?s|[Mm]y name is)\s+([A-Z][a-zA-Z'-]{1,20})\b/;
const NOT_NAMES = new Set(['Bringing', 'Making', 'Vegetarian', 'Vegan', 'Allergic', 'Gluten', 'Going', 'Gonna', 'Just', 'Not', 'Doing', 'Probably', 'Prob', 'The', 'A', 'Lactose', 'Celiac']);

export function nameOf(text) {
  const m = text.match(NAME_RE);
  if (m && !NOT_NAMES.has(m[1])) return m[1];
  const sig = text.match(/[-–—]\s*([A-Z][a-z]{1,20})\s*$/);
  if (sig && !NOT_NAMES.has(sig[1])) return sig[1];
  return null;
}

function stripNoise(text) {
  return text
    .replace(NAME_RE, '')
    .replace(/[-–—]\s*[A-Z][a-z]{1,20}\s*$/, '')
    .replace(/\b(i'?ll|i will|i'?m|i am|we'?ll|we will|gonna|going to|planning (?:to|on)|prob(?:ably)?|maybe|can|could|will)\s+(bring(?:ing)?|make|making|do|doing|grab|grabbing|bake|baking)\b/gi, '')
    .replace(/\b(bringing|bring|making|baking|instead|actually|switch(?:ing)? to|change (?:it )?to|let'?s do|ok(?:ay)?|sure|lol|lmao|haha|please|thanks?|prob(?:ably)?|maybe|def(?:initely)?|just|gonna)\b/gi, '')
    .replace(/\b(and )?(i'?m|i am|we'?re) [^,.;!+&]*(vegetarian|vegan|allergic|gluten|dairy|celiac|lactose|pescatarian|sober)[^,.;!+&]*/gi, '')
    .replace(/\b(allergic to [a-z ]+|[a-z]+ allergy|no (meat|dairy|gluten|nuts|alcohol)|gluten[- ]free|dairy[- ]free)\b/gi, '');
}

// Bare category words name a slot, not a dish: "a main instead", "sides", "dessert".
// They become a pledge the bot asks about, never a dish called "Main" on the host board.
const BARE_CATEGORY = [
  ['main', /^(?:main|mains|main course|main dish|entree|entr\u00e9e|entrees)$/i],
  ['side', /^(?:side|sides|side dish|side dishes)$/i],
  ['salad', /^(?:salad|salads)$/i],
  ['appetizer', /^(?:appetizers?|apps?|starters?|hors d'?oeuvres?)$/i],
  ['bread', /^(?:breads?)$/i],
  ['dessert', /^(?:desserts?|sweets)$/i],
  ['drink', /^(?:drinks?|beverages?)$/i],
];

function bareCategory(segment) {
  for (const [cat, re] of BARE_CATEGORY) if (re.test(segment)) return cat;
  return null;
}

function segmentsOf(text) {
  return stripNoise(text)
    .split(/\s*(?:,|;|\+|&|\band\b|\bplus\b|\balso\b|\n|\.(?=\s|$))\s*/i)
    .map((s) => s.replace(/^\s*(a|an|some|the|my|our)\s+/i, '').replace(/[!?.]+$/g, '').trim())
    .filter((s) => s.length >= 3 && /[a-z]/i.test(s));
}

export function dishesOf(text) {
  return segmentsOf(text)
    .filter((s) => !bareCategory(s) && categorize(s) !== 'other')
    .map((s) => ({ name: s.charAt(0).toUpperCase() + s.slice(1), category: categorize(s), contains: containsOf(s) }));
}

/** A slot the sender committed to without naming a dish ("I'll do a main instead"). */
export function categoryOf(text) {
  for (const s of segmentsOf(text)) {
    const cat = bareCategory(s);
    if (cat) return cat;
  }
  return null;
}

export function fallbackParse(text) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  let intent = 'add_dish';
  if (/\b(instead|switch(ing)? to|change (it )?to|actually)\b/i.test(t)) intent = 'change_dish';
  if (/\b(can'?t make it|not coming|cancel|drop me)\b/i.test(t)) intent = 'leave';
  const dishes = dishesOf(t);
  const category = dishes.length ? null : categoryOf(t);
  const restrictions = restrictionsOf(t);
  if (!dishes.length && !restrictions.length && !category && intent === 'add_dish') intent = 'chitchat';
  const headcount = (lower.match(/\b(\d{1,3})\s*(people|ppl|guests|of us|adults|person)\b/) || [])[1];
  const dateMatch = t.match(/\b(dec(?:ember)?\.?\s*\d{1,2}(?:st|nd|rd|th)?|\d{1,2}\/\d{1,2}|christmas(?: eve| day)?|new year'?s(?: eve| day)?|tomorrow|tonight|(?:this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i);
  return {
    intent,
    dishes,
    category,
    restrictions,
    name: nameOf(t),
    headcount: headcount ? Number(headcount) : null,
    date: dateMatch ? dateMatch[0] : null,
  };
}
