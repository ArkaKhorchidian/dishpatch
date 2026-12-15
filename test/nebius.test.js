import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, telemetry } from '../src/nebius.js';

test('nebius parse: cleans model JSON and records live badge numbers', async () => {
  process.env.NEBIUS_API_KEY = 'k'; process.env.NEBIUS_MODEL_ID = 'some/open-model';
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.model, 'some/open-model');
    assert.match(url, /\/chat\/completions$/);
    return new Response(JSON.stringify({
      model: 'some/open-model',
      usage: { completion_tokens: 40 },
      choices: [{ message: { content: '{"intent":"add_dish","dishes":[{"name":"Pecan Pie","category":"dessert","contains":["nuts","plutonium"]}],"restrictions":["vegan","made-up"],"name":"Maya"}' } }],
    }), { status: 200 });
  };
  const { parsed, meta } = await parseMessage('pecan pie, vegan, Maya', { fetchImpl });
  assert.equal(meta.source, 'nebius');
  assert.equal(meta.model, 'some/open-model');
  assert.ok(meta.latency_ms >= 0 && meta.tokens_per_sec > 0);
  assert.deepEqual(parsed.dishes[0].contains, ['nuts']);
  assert.deepEqual(parsed.restrictions, ['vegan']);
  assert.equal(telemetry.last.ok, true);
});

test('nebius parse: falls back on error instead of hanging', async () => {
  process.env.NEBIUS_API_KEY = 'k'; process.env.NEBIUS_MODEL_ID = 'some/open-model';
  const fetchImpl = async () => new Response('boom', { status: 500 });
  const { parsed, meta } = await parseMessage('green salad', { fetchImpl });
  assert.equal(meta.source, 'keyword-fallback');
  assert.equal(parsed.dishes[0].category, 'salad');
});

test('model nut tag is dropped when the dish name has no nut', async () => {
  const { parseMessage } = await import('../src/nebius.js');
  process.env.NEBIUS_API_KEY = 'k'; process.env.NEBIUS_MODEL_ID = 'm';
  const body = { model: 'm', usage: { completion_tokens: 5 }, choices: [{ message: { content: JSON.stringify({ dishes: [{ name: 'Pumpkin Pie', category: 'dessert', contains: ['nuts', 'gluten'] }, { name: 'Pecan Pie', category: 'dessert', contains: ['nuts'] }] }) } }] };
  const fetchImpl = async () => ({ ok: true, json: async () => body });
  const r = await parseMessage('pumpkin pie and pecan pie', { fetchImpl });
  assert.deepEqual(r.parsed.dishes[0].contains, ['gluten']);
  assert.deepEqual(r.parsed.dishes[1].contains, ['nuts']);
});
