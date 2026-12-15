import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targets, gaps, sameDish, evaluateAddition, allergyConflicts, dietCoverage, boardText } from '../src/rules.js';
import { fallbackParse } from '../src/parse-fallback.js';

function ev(guests, headcount = 12) {
  return { code: 'T1', title: 'Test dinner', date: 'Dec 24', headcount, guests };
}

test('targets scale with headcount', () => {
  assert.equal(targets(12).main, 2);
  assert.equal(targets(4).main, 1);
  assert.ok(targets(20).side >= 5);
});

test('gaps puts main first', () => {
  const e = ev({ a: { id: 'a', name: 'A', restrictions: [], dishes: [{ name: 'Apple Pie', category: 'dessert', contains: [] }] } });
  assert.equal(gaps(e)[0].category, 'main');
});

test('sameDish catches near-duplicates but not different pies', () => {
  assert.ok(sameDish('Pumpkin Pie', "Grandma's pumpkin pies"));
  assert.ok(sameDish('Mac and Cheese', 'mac & cheese'));
  assert.ok(!sameDish('Apple Pie', 'Pumpkin Pie'));
});

test('evaluateAddition flags overfull dessert and suggests main', () => {
  const e = ev({
    a: { id: 'a', name: 'Rosa', restrictions: [], dishes: [{ name: 'Pumpkin Pie', category: 'dessert', contains: [] }] },
    b: { id: 'b', name: 'Dev', restrictions: [], dishes: [{ name: 'Pecan Pie', category: 'dessert', contains: ['nuts'] }] },
    c: { id: 'c', name: 'Maya', restrictions: [], dishes: [{ name: 'Apple Pie', category: 'dessert', contains: [] }] },
  });
  const r = evaluateAddition(e, 'c', [{ name: 'Apple Pie', category: 'dessert', contains: [] }]);
  assert.equal(r.overfull[0].category, 'dessert');
  assert.equal(r.suggestion, 'main');
});

test('duplicate dish is reported with who', () => {
  const e = ev({
    a: { id: 'a', name: 'Rosa', restrictions: [], dishes: [{ name: 'Pumpkin Pie', category: 'dessert', contains: [] }] },
    c: { id: 'c', name: 'Maya', restrictions: [], dishes: [{ name: 'Pumpkin pie', category: 'dessert', contains: [] }] },
  });
  const r = evaluateAddition(e, 'c', [{ name: 'Pumpkin pie', category: 'dessert', contains: [] }]);
  assert.equal(r.duplicates[0].by, 'Rosa');
});

test('allergy conflicts and diet coverage', () => {
  const e = ev({
    a: { id: 'a', name: 'Sam', restrictions: ['nut-allergy'], dishes: [] },
    b: { id: 'b', name: 'Dev', restrictions: [], dishes: [{ name: 'Pecan Pie', category: 'dessert', contains: ['nuts'] }, { name: 'Turkey', category: 'main', contains: ['meat'] }] },
    c: { id: 'c', name: 'Priya', restrictions: ['vegetarian'], dishes: [] },
  });
  assert.equal(allergyConflicts(e)[0].guest, 'Sam');
  assert.equal(dietCoverage(e)[0].guest, 'Priya');
  const board = boardText(e, { forHost: true });
  assert.match(board, /nut allergy/);
  assert.match(board, /No vegetarian main for Priya/);
});

test('fallback parser handles messy texts', () => {
  const p = fallbackParse("prob bringing grandma's stuffing lol + wine. I'm vegetarian - Maya");
  assert.deepEqual(p.dishes.map((d) => d.category).sort(), ['drink', 'side']);
  assert.deepEqual(p.restrictions, ['vegetarian']);
  assert.equal(p.name, 'Maya');

  const q = fallbackParse('pecan pie and mac and cheese, allergic to shellfish');
  assert.ok(q.dishes.find((d) => /pecan/i.test(d.name)).contains.includes('nuts'));
  assert.ok(q.restrictions.includes('shellfish-allergy'));

  const r = fallbackParse("actually I'll do a roast chicken instead");
  assert.equal(r.intent, 'change_dish');
  assert.equal(r.dishes[0].category, 'main');

  const h = fallbackParse('Dec 24, 12 people');
  assert.equal(h.headcount, 12);
  assert.match(h.date, /Dec 24/);
});
