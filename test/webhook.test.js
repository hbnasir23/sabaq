import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeApp, APP_SECRET, outbox } from './helpers.js';
import { signBody } from '../src/whatsapp/signature.js';
import { buildTextPayload } from '../src/whatsapp/parse.js';

function post(app, payload, { secret = APP_SECRET } = {}) {
  const raw = JSON.stringify(payload);
  return request(app)
    .post('/webhook')
    .set('content-type', 'application/json')
    .set('x-hub-signature-256', signBody(raw, secret))
    .send(raw);
}

describe('GET /webhook (Meta verification)', () => {
  it('echoes the challenge for the right verify token', async () => {
    const { app } = await makeApp({ env: { WA_VERIFY_TOKEN: 'secret-verify' } });
    const res = await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'secret-verify', 'hub.challenge': '12345' });
    expect(res.status).toBe(200);
    expect(res.text).toBe('12345');
  });

  it('rejects a wrong verify token', async () => {
    const { app } = await makeApp();
    const res = await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' });
    expect(res.status).toBe(403);
  });
});

describe('POST /webhook', () => {
  it('rejects a bad signature and processes nothing', async () => {
    const { app, db, queue } = await makeApp();
    const res = await post(app, buildTextPayload({ from: '923001110000', text: 'hi' }), { secret: 'wrong' });
    expect(res.status).toBe(401);
    await queue.idle();
    expect((await db.query('SELECT COUNT(*)::int AS n FROM learners')).rows[0].n).toBe(0);
  });

  it('acks a valid message, then creates the learner and sends the first lesson', async () => {
    const { app, db, queue } = await makeApp();
    const res = await post(app, buildTextPayload({ from: '923001110001', text: 'hi', name: 'Ayesha Khan' }));
    expect(res.status).toBe(200);
    await queue.idle();
    const sent = await outbox(db, '923001110001');
    expect(sent[0].body).toMatch(/^Assalam o Alaikum Ayesha!/);
    expect(sent.map((s) => s.status)).toEqual(['simulated', 'simulated', 'simulated']);
    expect(sent.at(-1).body).toContain('You meet your teacher at 9 am');
  });

  it('processes a redelivered message id only once', async () => {
    const { app, db, queue } = await makeApp();
    const payload = buildTextPayload({ from: '923001110002', text: 'hi', id: 'wamid.SAME' });
    await post(app, payload);
    await post(app, payload);
    await queue.idle();
    await post(app, payload); // after the first one finished, too
    await queue.idle();
    expect((await db.query('SELECT COUNT(*)::int AS n FROM inbound_messages')).rows[0].n).toBe(1);
    expect((await outbox(db, '923001110002')).length).toBe(3);
  });

  it('returns 200 for status callbacks that carry no messages', async () => {
    const { app } = await makeApp();
    const res = await post(app, {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.x', status: 'delivered' }] } }] }],
    });
    expect(res.status).toBe(200);
  });

  it('rejects malformed JSON with 400', async () => {
    const { app } = await makeApp({ env: { WA_APP_SECRET: '' } });
    const res = await request(app).post('/webhook').set('content-type', 'application/json').send('{"bad json');
    expect(res.status).toBe(400);
  });
});
