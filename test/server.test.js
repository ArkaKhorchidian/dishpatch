import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../src/server.js';
import { memoryStore } from '../src/store.js';
import { fallbackParse } from '../src/parse-fallback.js';
import { verifyWebhook, parseInbound } from '../src/linq.js';

const SECRET = 'whsec_' + Buffer.from('test-secret-bytes-0123456789').toString('base64');

function sign(body, id = 'msg_1', ts = Math.floor(Date.now() / 1000)) {
  const key = Buffer.from(SECRET.slice(6), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` };
}

test('signature verification', () => {
  const body = '{"a":1}';
  assert.ok(verifyWebhook(sign(body), Buffer.from(body), SECRET).ok);
  assert.ok(!verifyWebhook(sign(body), Buffer.from('{"a":2}'), SECRET).ok);
  assert.ok(!verifyWebhook(sign(body, 'm', Math.floor(Date.now() / 1000) - 400), Buffer.from(body), SECRET).ok);
});

test('parseInbound handles both payload versions and ignores outbound', () => {
  const v2 = { event_type: 'message.received', event_id: 'e1', data: { id: 'm1', direction: 'inbound', chat: { id: 'c1' }, sender_handle: { handle: '+15551234567' }, parts: [{ type: 'text', value: 'hi' }] } };
  assert.deepEqual(parseInbound(v2), { eventId: 'e1', messageId: 'm1', chatId: 'c1', sender: '+15551234567', text: 'hi', hasMedia: false });
  const v1 = { event_type: 'message.received', data: { is_from_me: false, chat_id: 'c2', from: '+1555', message: { id: 'm2', parts: [{ type: 'text', value: 'yo' }] } } };
  assert.equal(parseInbound(v1).chatId, 'c2');
  assert.equal(parseInbound({ ...v2, data: { ...v2.data, direction: 'outbound' } }), null);
  assert.equal(parseInbound({ event_type: 'reaction.added', data: {} }), null);
});

test('http: health, brain, turns, webhook end to end', async () => {
  process.env.LINQ_WEBHOOK_SECRET = SECRET;
  process.env.LINQ_PHONE_NUMBER = '+15550001111';
  const sent = [];
  const store = memoryStore();
  const { server } = createApp({
    store,
    parse: async (t) => ({ parsed: fallbackParse(t), meta: { source: 'nebius', model: 'test/model', latency_ms: 321, tokens_per_sec: 88.8 } }),
    linq: { sendText: async (chatId, text) => { sent.push({ chatId, text }); }, startTyping: async () => {} },
  });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(base + '/');
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(html, /sms:\+15550001111\?&amp;body=START/);

    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.ok, true);

    const brain = await (await fetch(base + '/api/brain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'pumpkin pie', session: 's1' }) })).json();
    assert.match(brain.replies[0], /Pumpkin pie/i);
    assert.ok(brain.board.rows.some((r) => r.category === 'dessert' && r.items.length));
    assert.equal(brain.badge.model, 'test/model');
    assert.equal(brain.badge.latency_ms, 321);

    const payload = JSON.stringify({ event_type: 'message.received', event_id: 'evt_1', data: { id: 'm1', direction: 'inbound', chat: { id: 'chat_9' }, sender_handle: { handle: '+15551234567' }, parts: [{ type: 'text', value: 'START' }] } });
    const bad = await fetch(base + '/webhooks/linq', { method: 'POST', headers: { 'content-type': 'application/json', ...sign(payload) }, body: payload + ' ' });
    assert.equal(bad.status, 401);
    const ok = await fetch(base + '/webhooks/linq', { method: 'POST', headers: { 'content-type': 'application/json', ...sign(payload) }, body: payload });
    assert.equal(ok.status, 200);
    // replay of same event id is ignored
    await fetch(base + '/webhooks/linq', { method: 'POST', headers: { 'content-type': 'application/json', ...sign(payload, 'msg_2') }, body: payload });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatId, 'chat_9');
    assert.match(sent[0].text, /Dishpatch/);

    const turns = await (await fetch(base + '/api/turns')).json();
    assert.ok(turns.turns.length >= 2);
    assert.ok(!JSON.stringify(turns).includes('5551234567'));

    const stats = await (await fetch(base + '/api/stats')).json();
    assert.equal(stats.unique_senders, 1);

    const join = await fetch(base + '/j/NOPE');
    assert.equal(join.status, 404);
  } finally {
    server.close();
  }
});
