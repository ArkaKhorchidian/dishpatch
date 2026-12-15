// Dishpatch rules engine — pure functions, no I/O.
// Decides what a dinner still needs, spots duplicates, and flags allergy/diet problems.

export const CATEGORIES = ['main', 'side', 'salad', 'appetizer', 'bread', 'dessert', 'drink', 'other'];

export const CATEGORY_LABEL = {
  main: 'main', side: 'side', salad: 'salad', appetizer: 'appetizer',
  bread: 'bread', dessert: 'dessert', drink: 'drink', other: 'other',
};

export const CATEGORY_EMOJI = {
  main: '🍗', side: '🥔', salad: '🥗', appetizer: '🧀',
  bread: '🥖', dessert: '🥧', drink: '🍷', other: '🍽️',
};

// Ingredients a dish can contain.
export const ALLERGENS = ['meat', 'fish', 'shellfish', 'dairy', 'eggs', 'nuts', 'gluten', 'alcohol'];

// Restriction -> ingredients that person can't eat.
export const RESTRICTION_RULES = {
  'vegetarian': ['meat', 'fish', 'shellfish'],
  'pescatarian': ['meat'],
  'vegan': ['meat', 'fish', 'shellfish', 'dairy', 'eggs'],
  'gluten-free': ['gluten'],
  'dairy-free': ['dairy'],
  'nut-allergy': ['nuts'],
  'shellfish-allergy': ['shellfish'],
  'egg-allergy': ['eggs'],
  'no-alcohol': ['alcohol'],
};

// Restrictions that are safety issues (alert the host), not just preferences.
export const ALLERGY_RESTRICTIONS = new Set(['nut-allergy', 'shellfish-allergy', 'egg-allergy', 'gluten-free']);

export const RESTRICTION_LABEL = {
  'vegetarian': 'vegetarian', 'pescatarian': 'pescatarian', 'vegan': 'vegan',
  'gluten-free': 'gluten-free', 'dairy-free': 'dairy-free', 'nut-allergy': 'nut allergy',
  'shellfish-allergy': 'shellfish allergy', 'egg-allergy': 'egg allergy', 'no-alcohol': 'no alcohol',
};

const ALLERGEN_WORD = {
  nuts: 'nuts', shellfish: 'shellfish', gluten: 'gluten', eggs: 'eggs', dairy: 'dairy',
  meat: 'meat', fish: 'fish', alcohol: 'alcohol',
};

/** How many of each category a dinner of `n` people should have. */
export function targets(n) {
  const people = Math.max(1, Number(n) || 8);
  return {
    main: Math.max(1, Math.ceil(people / 10)),
    side: Math.max(2, Math.round(people / 4)),
    salad: 1,
    appetizer: people >= 8 ? 1 : 0,
    bread: people >= 10 ? 1 : 0,
    dessert: Math.max(1, Math.round(people / 8)),
    drink: Math.max(1, Math.round(people / 8)),
    other: 0,
  };
}

export function allDishes(event) {
  const out = [];
  for (const g of Object.values(event.guests || {})) {
    if (g.left) continue;
    for (const d of g.dishes || []) out.push({ ...d, by: g.name, guestId: g.id });
  }
  return out;
}

export function counts(event) {
  const c = Object.fromEntries(CATEGORIES.map((k) => [k, 0]));
  for (const d of allDishes(event)) c[d.category] = (c[d.category] || 0) + 1;
  return c;
}

/** Categories still short, biggest shortfall first. Main always outranks the rest. */
export function gaps(event) {
  const t = targets(event.headcount);
  const c = counts(event);
  const priority = ['main', 'side', 'drink', 'salad', 'dessert', 'appetizer', 'bread'];
  return priority
    .filter((k) => c[k] < t[k])
    .map((k) => ({ category: k, have: c[k], need: t[k] }))
    .sort((a, b) => {
      if (a.category === 'main') return -1;
      if (b.category === 'main') return 1;
      return (b.need - b.have) - (a.need - a.have);
    });
}

const STOP = new Set(['a', 'an', 'the', 'some', 'my', 'of', 'and', 'with', 'w', 'homemade', 'famous', 'big', 'small', 'tray', 'bowl', 'grandma', 'grandmas', 'mom', 'moms', 'nana', 'aunt', 'aunts', 'dad', 'dads', 's']);

export function normalizeDish(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w && !STOP.has(w)).map((w) => w.replace(/oes$/, 'o').replace(/([^s])s$/, '$1')).filter(Boolean);
}

/** Two dish names are the same dish if their meaningful words mostly overlap. */
export function sameDish(a, b) {
  const A = new Set(normalizeDish(a));
  const B = new Set(normalizeDish(b));
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  const smaller = Math.min(A.size, B.size);
  // "pumpkin pie" vs "pumpkin pie with whipped cream" -> dup; "apple pie" vs "pumpkin pie" -> not.
  return inter === smaller || inter / new Set([...A, ...B]).size >= 0.67;
}

function canEat(restrictions, dish) {
  const banned = new Set((restrictions || []).flatMap((r) => RESTRICTION_RULES[r] || []));
  return !(dish.contains || []).some((x) => banned.has(x));
}

/** Allergy conflicts between dishes on the table and guests with allergies. */
export function allergyConflicts(event) {
  const out = [];
  const guests = Object.values(event.guests || {}).filter((g) => !g.left);
  for (const d of allDishes(event)) {
    for (const g of guests) {
      for (const r of g.restrictions || []) {
        if (!ALLERGY_RESTRICTIONS.has(r)) continue;
        const hit = (RESTRICTION_RULES[r] || []).find((x) => (d.contains || []).includes(x));
        if (hit && g.id !== d.guestId) out.push({ dish: d.name, by: d.by, guest: g.name, restriction: r, allergen: hit });
      }
    }
  }
  return out;
}

/** Guests with a diet who have no main they can eat yet. */
export function dietCoverage(event) {
  const mains = allDishes(event).filter((d) => d.category === 'main');
  const out = [];
  for (const g of Object.values(event.guests || {})) {
    if (g.left || !(g.restrictions || []).length) continue;
    const diets = g.restrictions.filter((r) => !ALLERGY_RESTRICTIONS.has(r) && r !== 'no-alcohol');
    if (!diets.length) continue;
    if (mains.length && !mains.some((m) => canEat(g.restrictions, m))) {
      out.push({ guest: g.name, restrictions: diets });
    }
  }
  return out;
}

/**
 * Evaluate dishes a guest just added (already stored on the event).
 * Returns everything the reply needs to say.
 */
export function evaluateAddition(event, guestId, added) {
  const t = targets(event.headcount);
  const c = counts(event);
  const others = allDishes(event).filter((d) => d.guestId !== guestId);
  const duplicates = [];
  const overfull = [];
  for (const d of added) {
    const twin = others.find((o) => sameDish(o.name, d.name));
    if (twin) duplicates.push({ dish: d.name, by: twin.by });
    if (t[d.category] > 0 && c[d.category] > t[d.category] + (d.category === 'side' ? 1 : 0)) {
      overfull.push({ category: d.category, have: c[d.category], need: t[d.category] });
    } else if (t[d.category] === 0 && d.category !== 'other' && c[d.category] > 1) {
      overfull.push({ category: d.category, have: c[d.category], need: 1 });
    }
  }
  const conflicts = allergyConflicts(event).filter((x) => added.some((d) => d.name === x.dish));
  const open = gaps(event);
  const needsSwap = duplicates.length > 0 || overfull.length > 0;
  return {
    duplicates,
    overfull,
    conflicts,
    gaps: open,
    suggestion: needsSwap && open.length ? open[0].category : null,
  };
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function describeEvaluation(event, ev, guestName) {
  const lines = [];
  for (const d of ev.duplicates) lines.push(`Heads up: ${d.by} is already bringing ${d.dish.toLowerCase()}.`);
  for (const o of ev.overfull) {
    if (!ev.duplicates.length) {
      lines.push(`That's the ${ordinal(o.have)} ${CATEGORY_LABEL[o.category]} for ${event.headcount} people.`);
    }
  }
  if (ev.suggestion) {
    const g = ev.gaps.find((x) => x.category === ev.suggestion);
    const missing = g.have === 0 ? `there's no ${CATEGORY_LABEL[g.category]} yet` : `we're short on ${CATEGORY_LABEL[g.category]}`;
    lines.push(`And ${missing}. Could you bring a ${CATEGORY_LABEL[g.category]} instead? Just text what you'd make.`);
  }
  for (const x of ev.conflicts) {
    const warn = `⚠️ ${x.guest} has a ${RESTRICTION_LABEL[x.restriction]}. Please label your ${x.dish.toLowerCase()} (it has ${ALLERGEN_WORD[x.allergen]}).`;
    if (!lines.includes(warn)) lines.push(warn);
  }
  return lines.join('\n');
}

export function boardText(event, { forHost = false } = {}) {
  const c = counts(event);
  const t = targets(event.headcount);
  const guests = Object.values(event.guests || {}).filter((g) => !g.left);
  const dishes = allDishes(event);
  const head = `${event.title} · ${event.date} · ${event.headcount} people`;
  const rows = [];
  for (const k of CATEGORIES) {
    const items = dishes.filter((d) => d.category === k);
    if (!items.length && !t[k]) continue;
    const need = t[k] ? ` (${c[k]}/${t[k]})` : '';
    const names = items.map((d) => (forHost ? `${d.name} – ${d.by}` : d.name)).join(', ');
    rows.push(`${CATEGORY_EMOJI[k]} ${CATEGORY_LABEL[k]}${need}: ${names || '—'}`);
  }
  const open = gaps(event);
  const needLine = open.length
    ? `Still needed: ${open.map((g) => { const n = g.need - g.have; const l = CATEGORY_LABEL[g.category]; return `${n} ${l}${n > 1 && !l.endsWith('s') && l !== 'bread' ? 's' : ''}`; }).join(', ')}`
    : 'The menu is covered 🎉';
  const lines = [head, '', ...rows, '', needLine];
  if (forHost) {
    const diets = guests.filter((g) => (g.restrictions || []).length)
      .map((g) => `${g.name}: ${g.restrictions.map((r) => RESTRICTION_LABEL[r]).join(', ')}`);
    if (diets.length) lines.push('', 'Dietary: ' + diets.join(' · '));
    const conf = allergyConflicts(event);
    for (const x of conf) lines.push(`⚠️ ${x.dish} (${x.by}) has ${ALLERGEN_WORD[x.allergen]}, and ${x.guest} has a ${RESTRICTION_LABEL[x.restriction]}`);
    for (const x of dietCoverage(event)) lines.push(`⚠️ No ${x.restrictions.map((r) => RESTRICTION_LABEL[r]).join('/')} main for ${x.guest} yet`);
    lines.push('', `${guests.length} guest${guests.length === 1 ? '' : 's'} replied.`);
  }
  return lines.join('\n');
}

/** Structured menu for the web page's live ticket. Names only for the host or the sample dinner. */
export function boardData(event, { names = false } = {}) {
  const c = counts(event);
  const t = targets(event.headcount);
  const dishes = allDishes(event);
  const rows = CATEGORIES.filter((k) => t[k] || dishes.some((d) => d.category === k)).map((k) => ({
    category: k, have: c[k], need: t[k],
    items: dishes.filter((d) => d.category === k).map((d) => ({ name: d.name, by: names ? d.by : null })),
  }));
  const alerts = names
    ? allergyConflicts(event).map((x) => `${x.dish} (${x.by}) has ${ALLERGEN_WORD[x.allergen]}. ${x.guest}: ${RESTRICTION_LABEL[x.restriction]}`)
    : [];
  return { title: event.title, date: event.date, headcount: event.headcount, rows, alerts: [...new Set(alerts)] };
}
