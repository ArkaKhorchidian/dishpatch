import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/bot.js';
import { memoryStore } from '../src/store.js';
import { fallbackParse } from '../src/parse-fallback.js';

const parse = async (t) => ({ parsed: fallbackParse(t), meta: { source: 'keyword-fallback' } });

function harness() {
  const store = memoryStore();
  const say = (senderId, text, chatId = `chat-${senderId}`) => handle({ senderId, chatId, text }, { store, parse, number: '+15550001111', publicUrl: 'https://dp.test' });
  return { store, say };
}

test('START gives intro', async () => {
  const { say } = harness();
  const r = await say('u1', 'START');
  assert.match(r.replies[0], /Dishpatch/);
  assert.match(r.replies[0], /HOST/);
});

test('judge path: START then a dish joins the sample dinner and gets steered', async () => {
  const { say } = harness();
  await say('judge', 'START');
  const r = await say('judge', 'apple pie and wine');
  const text = r.replies.join('\n');
  assert.match(text, /sample 12-person dinner/);
  assert.match(text, /Apple pie/i);
  assert.match(text, /main/); // steered toward the missing main
  const s = await say('judge', 'STATUS');
  assert.match(s.replies[0], /Still needed/);
  assert.match(s.replies[0], /nut allergy/);
});

test('full flow: host creates, guest joins, conflict notifies host', async () => {
  const { say, store } = harness();
  const h = await say('host', 'HOST Dec 24, 12 people');
  const code = h.replies[0].match(/Code: (\S+)/)[1];
  assert.match(h.replies[1], new RegExp(`DINNER ${code}`));
  assert.match(h.replies[1], /dp\.test\/j\//);

  await say('sam', `DINNER ${code}`);
  const s = await say('sam', "I'm Sam, nut allergy. bringing mashed potatoes");
  assert.match(s.replies[0], /Sam/);
  assert.equal(s.notify.length, 1);
  assert.match(s.notify[0].text, /Sam has a nut allergy/);
  assert.equal(s.notify[0].chatId, 'chat-host');

  await say('dev', `dinner ${code.toLowerCase()}`);
  const d = await say('dev', 'pecan pie');
  assert.match(d.replies[0], /Sam has a nut allergy/);
  assert.match(d.notify[0].text, /Pecan pie .* has nuts/i);
  assert.match(d.replies[0], /What's your name/);
  const n = await say('dev', 'Dev');
  assert.match(n.replies[0], /Thanks, Dev/);

  const swap = await say('dev', "actually I'll bring a turkey instead");
  assert.match(swap.replies[0], /Turkey/);
  const ev = await store.get(`e:${code}`);
  assert.deepEqual(ev.guests.dev.dishes.map((x) => x.name), ['Turkey']);

  const board = await say('host', 'status');
  assert.match(board.replies[0], /Turkey – Dev/);
  assert.match(board.replies[0], /Mashed potatoes – Sam/i);
});

test('unknown code and STOP', async () => {
  const { say } = harness();
  const r = await say('x', 'DINNER NOPE99');
  assert.match(r.replies[0], /can't find/);
  const s = await say('x', 'STOP');
  assert.match(s.replies[0], /unsubscribed/);
  const silent = await say('x', 'pie');
  assert.equal(silent.replies.length, 0);
  const back = await say('x', 'START');
  assert.match(back.replies[0], /Dishpatch/);
});

test('HOST without details asks, then accepts', async () => {
  const { say } = harness();
  const a = await say('h2', 'HOST');
  assert.match(a.replies[0], /how many/i);
  const b = await say('h2', 'Christmas Eve, 8 people');
  assert.match(b.replies[0], /8 people/);
});

test('UNDO removes last dish without a model call', async () => {
  const { say } = harness();
  let calls = 0;
  const store = memoryStore();
  const countingParse = async (t) => { calls++; return parse(t); };
  const s = (t) => handle({ senderId: 'g', chatId: 'c', text: t }, { store, parse: countingParse });
  await s('green salad');
  const before = calls;
  const r = await s('UNDO');
  assert.equal(calls, before);
  assert.match(r.replies[0], /Removed Green salad/i);
});

test('"instead" replaces only the dish that was pushed back on', async () => {
  const { say, store } = harness();
  await say('m', 'pumpkin pie and a green salad'); // demo: pumpkin pie is a duplicate
  await say('m', "ok I'll bring a roast chicken instead");
  const ev = await store.get('e:DEMO-M');
  assert.deepEqual(ev.guests.m.dishes.map((d) => d.name).sort(), ['Green salad', 'Roast chicken']);
});

test('a bare course swaps when the dish name arrives next', async () => {
  const { say, store } = harness();
  await say('n', 'pumpkin pie and wine');            // demo: both are duplicates
  const ask = await say('n', "actually I'll bring a main instead");
  assert.match(ask.replies[0], /what are you making/i);
  assert.match(ask.replies[0], /swap out/i);
  let ev = await store.get('e:DEMO-N');
  assert.deepEqual(ev.guests.n.dishes.map((d) => d.name), ['Pumpkin pie', 'Wine']); // nothing dropped yet

  const done = await say('n', 'roast chicken');
  assert.match(done.replies[0], /Roast chicken/);
  ev = await store.get('e:DEMO-N');
  assert.deepEqual(ev.guests.n.dishes.map((d) => d.name), ['Roast chicken']);
  assert.equal(ev.guests.n.dishes[0].category, 'main');
});

test('a bare course is never a dish on the board', async () => {
  const p = fallbackParse("I'll do a side instead");
  assert.deepEqual(p.dishes, []);
  assert.equal(p.category, 'side');
  assert.equal(p.intent, 'change_dish');
  const q = fallbackParse('bringing dessert');
  assert.deepEqual(q.dishes, []);
  assert.equal(q.category, 'dessert');
  // A real dish still wins over the course word it contains.
  const r = fallbackParse('green salad');
  assert.deepEqual(r.dishes.map((d) => d.name), ['Green salad']);
  assert.equal(r.category, null);
});
