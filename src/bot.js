// Dishpatch conversation brain. Channel-agnostic: takes one inbound text, returns replies + host notifications.
// Used by the Linq webhook and by the /api/brain web tester.

import { withLock } from './store.js';
import {
  CATEGORY_EMOJI, CATEGORY_LABEL, RESTRICTION_LABEL, ALLERGY_RESTRICTIONS,
  evaluateAddition, describeEvaluation, boardText, gaps, allergyConflicts, sameDish,
} from './rules.js';
import { fallbackParse, categorize } from './parse-fallback.js';

const CODE_WORDS = ['HOLLY', 'MERRY', 'SNOW', 'COCOA', 'TINSEL', 'FROST', 'JINGLE', 'GINGER', 'PIE', 'FEAST', 'CANDY', 'SPICE', 'STAR', 'BELL', 'PINE'];

const NOT_A_NAME = /^(thanks?|thank you|thx|ty|ok(ay)?|k|yes|yeah|yep|no|nope|nah|cool|great|sure|lol|haha|nice|perfect|awesome|sounds good|got it|will do|done|hmm+|what|why|how|who|maybe|idk|nothing|sorry)$/i;

const pKey = (id) => `p:${id}`;
const eKey = (code) => `e:${code}`;

function plural(n, w) { return `${n} ${w}${n === 1 || w.endsWith('s') || w === 'bread' ? '' : 's'}`; }

function needLine(event) {
  const g = gaps(event);
  if (!g.length) return 'The menu is fully covered 🎉';
  const top = g.slice(0, 3).map((x) => plural(x.need - x.have, CATEGORY_LABEL[x.category]));
  return 'Still needed: ' + top.join(', ') + (g.length > 3 ? ' and a few extras' : '');
}

function intro(number) {
  return [
    "Hi! I'm Dishpatch 🍽️ I run holiday dinners over text so nobody brings the 4th pie.",
    '',
    '• Hosting? Text HOST',
    '• Got an invite code? Text DINNER + the code',
    "• Just trying it out? Tell me what you'd bring to a sample 12-person dinner, like \"mac and cheese, I'm vegetarian\"",
    '',
    'Text STOP anytime to stop messages.',
  ].join('\n');
}

async function newCode(store) {
  for (let i = 0; i < 20; i++) {
    const code = CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)] + String(10 + Math.floor(Math.random() * 90));
    if (!(await store.get(eKey(code)))) return code;
  }
  return 'D' + Date.now().toString(36).toUpperCase().slice(-6);
}

function addGuest(event, person, name) {
  if (!event.guests[person.id]) {
    const n = Object.keys(event.guests).length + 1;
    event.guests[person.id] = { id: person.id, name: name || person.name || `Guest ${n}`, restrictions: [], dishes: [], lastAdded: [], lastFlagged: [] };
  }
  const g = event.guests[person.id];
  g.left = false;
  if (name) g.name = name;
  return g;
}

function seedDemo(code, person) {
  const ev = {
    code, demo: true, title: 'Sample dinner', date: 'Dec 24', headcount: 12, hostId: null, hostChatId: null,
    createdAt: new Date().toISOString(), guests: {},
  };
  const seed = [
    ['demo-rosa', 'Aunt Rosa', [], [{ name: 'Pumpkin Pie', category: 'dessert', contains: ['gluten', 'eggs', 'dairy'] }]],
    ['demo-dev', 'Dev', [], [{ name: 'Pecan Pie', category: 'dessert', contains: ['nuts', 'gluten', 'eggs', 'dairy'] }]],
    ['demo-sam', 'Sam', ['nut-allergy'], [{ name: 'Green Bean Casserole', category: 'side', contains: ['dairy', 'gluten'] }]],
    ['demo-priya', 'Priya', ['vegetarian'], [{ name: 'Wine', category: 'drink', contains: ['alcohol'] }]],
  ];
  for (const [id, name, restrictions, dishes] of seed) ev.guests[id] = { id, name, restrictions, dishes, lastAdded: [] };
  return ev;
}

/**
 * @param {{senderId: string, chatId: string|null, text: string}} msg
 * @param {{store: object, parse: Function, number?: string, publicUrl?: string}} deps
 * @returns {Promise<{replies: string[], notify: {chatId: string, text: string}[], meta: object}>}
 */
export async function handle(msg, deps) {
  return withLock(pKey(msg.senderId), () => handleInner(msg, deps));
}

async function handleInner({ senderId, chatId, text }, { store, parse, number = '', publicUrl = '' }) {
  const raw = String(text || '').trim();
  const cmd = raw.toUpperCase().replace(/[!.?]+$/, '');
  let person = (await store.get(pKey(senderId))) || { id: senderId, chatId, state: 'idle', eventCode: null, role: null, name: null, optedOut: false };
  if (chatId) person.chatId = chatId;
  const out = { replies: [], notify: [], meta: { source: 'rules' } };
  const save = () => store.set(pKey(senderId), person);

  // --- Compliance first ---
  if (/^(STOP|UNSUBSCRIBE|STOPALL|CANCEL|END|QUIT)$/.test(cmd)) {
    person.optedOut = true;
    await save();
    out.replies.push("You're unsubscribed from Dishpatch. Text START if you want back in.");
    return out;
  }
  if (person.optedOut && !/^(START|UNSTOP|HI|HELLO)$/.test(cmd)) return out; // stay silent

  if (/^(START|UNSTOP|HI|HELLO|HEY|HELP|INFO)$/.test(cmd)) {
    person.optedOut = false;
    if (person.state !== 'idle' && person.state !== 'in_event') person.state = 'idle';
    await save();
    if (person.eventCode && cmd === 'HELP') {
      out.replies.push(`You're in ${person.eventCode}. Text what you're bringing, STATUS for the menu, UNDO to remove your last dish, or STOP to stop messages.`);
    } else {
      out.replies.push(intro(number));
    }
    return out;
  }

  // --- Host setup ---
  const hostMatch = raw.match(/^(?:i'?m\s+|we'?re\s+)?host(?:ing)?\b[\s:,-]*(.*)$/i);
  if (hostMatch) {
    const rest = hostMatch[1] || '';
    const p = fallbackParse(rest);
    if (p.headcount) return createEvent(person, p, out, { store, number, publicUrl, save });
    person.state = 'awaiting_host_details';
    await save();
    out.replies.push('Love it 🎄 When is it and how many people? e.g. "Dec 24, 12 people"');
    return out;
  }
  if (person.state === 'awaiting_host_details') {
    const p = fallbackParse(raw);
    if (!p.headcount) {
      out.replies.push('How many people are coming? Just a number works, like "12 people".');
      const n = raw.match(/^\s*(\d{1,3})\s*$/);
      if (!n) return out;
      p.headcount = Number(n[1]);
      out.replies.pop();
    }
    return createEvent(person, p, out, { store, number, publicUrl, save });
  }

  // --- Joining ---
  const joinMatch = raw.match(/^dinner\b[\s:#-]*([a-z0-9-]{3,14})?\s*$/i);
  const bareCode = person.state === 'awaiting_code' ? raw.match(/^\s*([a-z0-9-]{3,14})\s*$/i) : null;
  if (joinMatch || bareCode) {
    const code = (joinMatch?.[1] || bareCode?.[1] || '').toUpperCase();
    if (!code) {
      person.state = 'awaiting_code';
      await save();
      out.replies.push("What's the code your host sent? Like: DINNER HOLLY42");
      return out;
    }
    return joinEvent(person, code, out, { store, save });
  }

  // --- Commands inside an event ---
  if (/^(STATUS|MENU|BOARD|LIST)$/.test(cmd)) {
    const ev = person.eventCode && (await store.get(eKey(person.eventCode)));
    if (!ev) { out.replies.push("You're not in a dinner yet. Text HOST to plan one, or DINNER + code to join one."); return out; }
    out.replies.push(boardText(ev, { forHost: ev.hostId === person.id || ev.demo }));
    return out;
  }

  // --- Free text: dishes / diet ---
  // Cheap paths that skip the model: UNDO, and a bare first name answering "what's your name?"
  let quick = null;
  if (/^(UNDO|REMOVE)$/.test(cmd)) {
    quick = { intent: 'remove_dish', dishes: [], restrictions: [], name: null };
  } else if (person.eventCode && /^[A-Za-z][A-Za-z'-]{1,20}(\s[A-Za-z][A-Za-z'-]{1,20})?$/.test(raw)
    && categorize(raw) === 'other' && !NOT_A_NAME.test(raw)) {
    const evq = await store.get(eKey(person.eventCode));
    const gq = evq?.guests?.[person.id];
    if (gq && /^Guest \d+$/.test(gq.name)) {
      const name = raw.split(/\s+/)[0];
      quick = { intent: 'set_name', dishes: [], restrictions: [], name: name.charAt(0).toUpperCase() + name.slice(1).toLowerCase() };
    }
  }
  const parsedRes = quick ? { parsed: quick, meta: { source: 'rules' } } : await parse(raw);
  out.meta = parsedRes.meta;
  const parsed = parsedRes.parsed;

  let code = person.eventCode;
  let joinedDemo = false;
  if (!code || !(await store.get(eKey(code)))) {
    if (!parsed.dishes.length && !parsed.restrictions.length) {
      out.replies.push(intro(number));
      return out;
    }
    code = `DEMO-${senderId.slice(-4).toUpperCase()}`;
    await store.set(eKey(code), seedDemo(code, person));
    person.eventCode = code;
    person.role = 'guest';
    person.state = 'in_event';
    joinedDemo = true;
  }

  return withLock(eKey(code), async () => {
    const ev = await store.get(eKey(code));
    const guest = addGuest(ev, person, parsed.name);
    if (parsed.name) person.name = parsed.name;
    const isHost = ev.hostId === person.id;

    if (parsed.intent === 'set_name') {
      await store.set(eKey(code), ev); await save();
      const mine = guest.dishes.map((d) => d.name).join(', ');
      out.replies.push(`Thanks, ${guest.name}! ✅${mine ? ` The host will see you're bringing ${mine}.` : ' What are you bringing?'}`);
      return out;
    }
    if (parsed.intent === 'remove_dish' && !parsed.dishes.length) {
      const gone = guest.dishes.pop();
      await store.set(eKey(code), ev); await save();
      out.replies.push(gone ? `Removed ${gone.name}. ${needLine(ev)}` : "You haven't added anything yet. What are you bringing?");
      return out;
    }
    if (parsed.intent === 'leave') {
      guest.left = true;
      await store.set(eKey(code), ev); await save();
      out.replies.push("No problem, I've taken you off the list. Text DINNER " + ev.code + ' if plans change.');
      if (ev.hostChatId && !isHost) out.notify.push({ chatId: ev.hostChatId, text: `${guest.name} can't make it. ${needLine(ev)}` });
      return out;
    }

    const conflictsBefore = new Set(allergyConflicts(ev).map((x) => `${x.dish}|${x.guest}|${x.allergen}`));
    const newAllergies = parsed.restrictions.filter((r) => ALLERGY_RESTRICTIONS.has(r) && !guest.restrictions.includes(r));
    guest.restrictions = [...new Set([...guest.restrictions, ...parsed.restrictions])];

    let added = [];
    if (parsed.dishes.length) {
      // guest.pendingSwap: they said "a main instead" last turn without naming it. This is the name.
      if (parsed.intent === 'change_dish' || guest.pendingSwap) {
        // Replace what Dishpatch pushed back on; otherwise the most recent dish.
        const drop = guest.pendingSwap?.drop?.length ? guest.pendingSwap.drop
          : (guest.lastFlagged?.length ? guest.lastFlagged : guest.dishes.slice(-1).map((d) => d.name));
        guest.dishes = guest.dishes.filter((d) => !drop.includes(d.name));
      }
      // A dish promised as "a main" lands in that slot even when the keyword parser can't place it.
      if (guest.pledge) for (const d of parsed.dishes) if (d.category === 'other') d.category = guest.pledge;
      guest.pendingSwap = null;
      guest.pledge = null;
      added = parsed.dishes.filter((d) => !guest.dishes.some((m) => sameDish(m.name, d.name)));
      guest.dishes.push(...added);
      guest.lastAdded = added.map((d) => d.name);
    }
    // No dish named, just a slot ("I'll do a main instead") - remember it for the next message.
    const pledged = parsed.dishes.length ? null : parsed.category || null;
    if (pledged) {
      guest.pledge = pledged;
      guest.pendingSwap = parsed.intent === 'change_dish'
        ? { drop: guest.lastFlagged?.length ? guest.lastFlagged : guest.dishes.slice(-1).map((d) => d.name) }
        : null;
    }
    const evaluation = added.length ? evaluateAddition(ev, person.id, added) : null;
    if (evaluation) {
      const crowded = new Set(evaluation.overfull.map((o) => o.category));
      guest.lastFlagged = added
        .filter((d) => evaluation.duplicates.some((x) => x.dish === d.name) || crowded.has(d.category))
        .map((d) => d.name);
    }
    await store.set(eKey(code), ev);
    person.state = 'in_event';
    await save();

    const lines = [];
    if (joinedDemo) lines.push("You've joined a sample 12-person dinner (4 people already replied). Here's how it works:", '');
    if (added.length) {
      const who = guest.name.startsWith('Guest ') ? '' : `, ${guest.name}`;
      lines.push(`Got it${who}: ${added.map((d) => `${CATEGORY_EMOJI[d.category]} ${d.name}`).join(', ')}`);
      const said = describeEvaluation(ev, evaluation, guest.name);
      if (said) lines.push(said);
      else lines.push(needLine(ev));
    } else if (pledged) {
      const swap = guest.pendingSwap?.drop?.length ? ` I'll swap out ${guest.pendingSwap.drop.join(' and ').toLowerCase()} once you do.` : '';
      lines.push(`${CATEGORY_EMOJI[pledged]} A ${CATEGORY_LABEL[pledged]} it is - what are you making?${swap}`);
    } else if (parsed.restrictions.length) {
      lines.push(`Noted: ${parsed.restrictions.map((r) => RESTRICTION_LABEL[r]).join(', ')}. I'll make sure the host knows. What are you bringing?`);
      for (const x of allergyConflicts(ev).filter((c) => c.guest === guest.name && newAllergies.includes(c.restriction))) {
        lines.push(`Heads up: ${x.by} is bringing ${x.dish.toLowerCase()}, which has ${x.allergen}. I've flagged it to the host.`);
      }
    } else {
      lines.push('Tell me what you\'re bringing, like "mac and cheese and a salad". Text STATUS to see the menu.');
    }
    if (parsed.restrictions.length && (added.length || pledged)) lines.push(`Noted: ${parsed.restrictions.map((r) => RESTRICTION_LABEL[r]).join(', ')} 👍`);
    // A guest who just told us about an allergy hears about dishes that already clash with it.
    for (const x of allergyConflicts(ev).filter((c) => c.guest === guest.name && newAllergies.includes(c.restriction))) {
      lines.push(`Heads up: ${x.by} is bringing ${x.dish.toLowerCase()}, which has ${x.allergen}. I've flagged it to the host.`);
    }
    if (joinedDemo) lines.push('', 'Text STATUS to see the host view. To plan a real dinner, text HOST.');
    else if (!isHost && guest.name.startsWith('Guest ') && added.length) lines.push("What's your name, so the host knows who's bringing it?");
    out.replies.push(lines.join('\n'));

    // Host alerts: new allergies and new allergy conflicts only (no spam).
    if (ev.hostChatId && !isHost) {
      const alerts = [];
      for (const r of newAllergies) alerts.push(`${guest.name} has a ${RESTRICTION_LABEL[r]}.`);
      for (const x of allergyConflicts(ev)) {
        if (!conflictsBefore.has(`${x.dish}|${x.guest}|${x.allergen}`)) alerts.push(`${x.dish} (${x.by}) has ${x.allergen}, and ${x.guest} has a ${RESTRICTION_LABEL[x.restriction]}.`);
      }
      if (alerts.length) out.notify.push({ chatId: ev.hostChatId, text: '⚠️ Dishpatch heads-up\n' + [...new Set(alerts)].join('\n') });
    }
    return out;
  });
}

async function createEvent(person, p, out, { store, number, publicUrl, save }) {
  const code = await newCode(store);
  const title = p.name ? `${p.name}'s dinner` : 'Holiday dinner';
  const ev = {
    code, demo: false, title, date: p.date || 'date TBD', headcount: Math.min(200, Math.max(2, p.headcount)),
    hostId: person.id, hostChatId: person.chatId, createdAt: new Date().toISOString(), guests: {},
  };
  addGuest(ev, person, p.name || 'Host');
  await store.set(eKey(code), ev);
  Object.assign(person, { eventCode: code, role: 'host', state: 'in_event' });
  if (p.name) person.name = p.name;
  await save();
  const invite = `Text DINNER ${code} to ${number || 'this number'} to tell me what you're bringing 🍽️`;
  const link = publicUrl ? `\n\nOr share this link: ${publicUrl}/j/${code}` : '';
  out.replies.push(`🎄 Your dinner is set: ${ev.date}, ${ev.headcount} people. Code: ${code}`);
  out.replies.push(`Paste this in your family chat:\n\n"${invite}"${link}`);
  out.replies.push("I'll steer guests away from duplicates and text you about allergies. Text STATUS anytime for the menu. Bringing something yourself? Just tell me.");
  return out;
}

async function joinEvent(person, code, out, { store, save }) {
  const ev = await store.get(eKey(code));
  if (!ev) {
    person.state = 'awaiting_code';
    await save();
    out.replies.push(`Hmm, I can't find a dinner with code ${code}. Double-check it with your host?`);
    return out;
  }
  await withLock(eKey(code), async () => {
    const fresh = await store.get(eKey(code));
    addGuest(fresh, person, null);
    await store.set(eKey(code), fresh);
    Object.assign(person, { eventCode: code, role: fresh.hostId === person.id ? 'host' : 'guest', state: 'in_event' });
    await save();
    out.replies.push(`You're in for ${fresh.title}, ${fresh.date} 🎄\n\nWhat are you bringing? Add any allergies or diet too, and your name so the host knows it's you.\n\n${needLine(fresh)}`);
  });
  return out;
}
