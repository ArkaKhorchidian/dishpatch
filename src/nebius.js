// Nebius Token Factory parser: turns a guest's messy text into structured dishes + restrictions.
// Every call records live model / latency / tokens-per-second for the badge (never hardcoded).

import { ALLERGENS, CATEGORIES, RESTRICTION_RULES } from './rules.js';
import { fallbackParse, categorize, containsOf } from './parse-fallback.js';

const BASE = (process.env.NEBIUS_BASE_URL || 'https://api.tokenfactory.nebius.com/v1').replace(/\/$/, '');
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_SECONDS || 12) * 1000;
const INTENTS = ['add_dish', 'change_dish', 'remove_dish', 'leave', 'chitchat'];
const RESTRICTIONS = Object.keys(RESTRICTION_RULES);

export const telemetry = {
  last: null, // { model, latency_ms, tokens_per_sec, completion_tokens, at, ok }
  calls: 0,
  fallbacks: 0,
};

const SYSTEM = `You parse text messages sent to a holiday dinner coordinator. A guest is saying what they'll bring and any dietary needs.
Return ONLY a JSON object with these keys:
- "intent": one of ${JSON.stringify(INTENTS)}. "change_dish" if they are replacing what they said before ("instead", "actually", "switch to"). "remove_dish" if they take something back without a replacement. "leave" if they can't come. "chitchat" if no dish or diet info.
- "dishes": array of {"name": short dish name in Title Case, "category": one of ${JSON.stringify(CATEGORIES)}, "contains": subset of ${JSON.stringify(ALLERGENS)} that the dish typically contains}. Split separate items ("pie and wine" = 2 dishes). Don't invent dishes.
- "restrictions": the SENDER's own needs, subset of ${JSON.stringify(RESTRICTIONS)}.
- "name": the sender's first name if they state it, else null.
If they only name a course and no dish ("I'll do a main instead", "I can bring a side"), return an empty "dishes" array - do not invent a dish called "Main".
Be realistic about "contains": pecan pie -> ["nuts","gluten","eggs","dairy"]; pumpkin pie -> ["gluten","eggs","dairy"] (no nuts); mac and cheese -> ["dairy","gluten"]; wine -> ["alcohol"]; turkey -> ["meat"]; green salad -> [].`;

const EXAMPLES = [
  ['prob bringing grandmas stuffing lol + wine. im veggie - Maya',
    { intent: 'add_dish', dishes: [{ name: "Grandma's Stuffing", category: 'side', contains: ['gluten', 'dairy'] }, { name: 'Wine', category: 'drink', contains: ['alcohol'] }], restrictions: ['vegetarian'], name: 'Maya' }],
  ['ok actually ill do a roast chicken instead',
    { intent: 'change_dish', dishes: [{ name: 'Roast Chicken', category: 'main', contains: ['meat'] }], restrictions: [], name: null }],
];

export function hasNebius() {
  return Boolean(process.env.NEBIUS_API_KEY && process.env.NEBIUS_MODEL_ID);
}

function clean(raw) {
  const out = { intent: 'chitchat', dishes: [], restrictions: [], name: null };
  if (!raw || typeof raw !== 'object') return out;
  if (INTENTS.includes(raw.intent)) out.intent = raw.intent;
  if (Array.isArray(raw.dishes)) {
    out.dishes = raw.dishes
      .filter((d) => d && typeof d.name === 'string' && d.name.trim())
      .slice(0, 6)
      .map((d) => {
        const name = d.name.trim().slice(0, 60);
        return {
          name,
          category: CATEGORIES.includes(d.category) ? d.category : categorize(name),
          contains: Array.isArray(d.contains) ? trustNuts(name, d.contains.filter((x) => ALLERGENS.includes(x))) : containsOf(name),
        };
      });
  }
  if (Array.isArray(raw.restrictions)) out.restrictions = [...new Set(raw.restrictions.filter((r) => RESTRICTIONS.includes(r)))];
  if (typeof raw.name === 'string' && /^[A-Za-z][A-Za-z' -]{0,24}$/.test(raw.name.trim())) out.name = raw.name.trim();
  if (out.intent === 'chitchat' && (out.dishes.length || out.restrictions.length)) out.intent = 'add_dish';
  return out;
}

function extractJson(text) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

/**
 * Parse a guest message. Always resolves within TIMEOUT_MS: on any failure it uses the keyword parser.
 * @returns {Promise<{parsed: object, meta: {source: string, model?: string, latency_ms?: number, tokens_per_sec?: number}}>}
 */
export async function parseMessage(text, { fetchImpl = fetch } = {}) {
  const base = fallbackParse(text);
  if (!hasNebius()) {
    telemetry.fallbacks++;
    return { parsed: base, meta: { source: 'keyword-fallback', reason: 'nebius-not-configured' } };
  }
  const model = process.env.NEBIUS_MODEL_ID;
  const messages = [{ role: 'system', content: SYSTEM }];
  for (const [u, a] of EXAMPLES) {
    messages.push({ role: 'user', content: u }, { role: 'assistant', content: JSON.stringify(a) });
  }
  messages.push({ role: 'user', content: String(text).slice(0, 800) });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetchImpl(`${BASE}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.NEBIUS_API_KEY}` },
      body: JSON.stringify({ model, messages, temperature: 0, max_tokens: 400, response_format: { type: 'json_object' } }),
    });
    const latency = Math.round(performance.now() - t0);
    if (!res.ok) throw new Error(`nebius ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = await res.json();
    const content = body.choices?.[0]?.message?.content;
    const json = extractJson(content);
    if (!json) throw new Error('nebius returned non-JSON');
    const completion = body.usage?.completion_tokens ?? null;
    const meta = {
      source: 'nebius',
      model: body.model || model,
      latency_ms: latency,
      tokens_per_sec: completion ? Math.round((completion / (latency / 1000)) * 10) / 10 : null,
      completion_tokens: completion,
    };
    telemetry.calls++;
    telemetry.last = { ...meta, ok: true, at: new Date().toISOString() };
    const parsed = clean(json);
    // Nebius reads intent; the keyword layer still supplies headcount/date for host setup,
    // and the bare-category pledge ("a main instead") when the model named no dish.
    return { parsed: { ...parsed, headcount: base.headcount, date: base.date, category: parsed.dishes.length ? null : base.category }, meta };
  } catch (err) {
    telemetry.fallbacks++;
    telemetry.last = { source: 'nebius', model, ok: false, error: String(err.message || err).slice(0, 160), latency_ms: Math.round(performance.now() - t0), at: new Date().toISOString() };
    return { parsed: base, meta: { source: 'keyword-fallback', reason: err.name === 'AbortError' ? 'timeout' : 'error' } };
  } finally {
    clearTimeout(timer);
  }
}

/** Startup check that NEBIUS_MODEL_ID is live (retired IDs are a disqualifier). */
export async function checkModel({ fetchImpl = fetch } = {}) {
  if (!hasNebius()) return { ok: false, reason: 'not configured' };
  try {
    const res = await fetchImpl(`${BASE}/models`, { headers: { Authorization: `Bearer ${process.env.NEBIUS_API_KEY}` } });
    if (!res.ok) return { ok: false, reason: `models ${res.status}` };
    const body = await res.json();
    const ids = (body.data || []).map((m) => m.id);
    return { ok: ids.includes(process.env.NEBIUS_MODEL_ID), reason: ids.includes(process.env.NEBIUS_MODEL_ID) ? 'live' : 'model id not in /models', sample: ids.slice(0, 8) };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}

// A false nut warning makes people ignore real ones, so only keep "nuts" when the dish name names a nut.
function trustNuts(name, contains) {
  return contains.includes('nuts') && !containsOf(name).includes('nuts') ? contains.filter((x) => x !== 'nuts') : contains;
}
