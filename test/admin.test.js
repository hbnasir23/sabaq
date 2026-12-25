import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeApp, ADMIN } from './helpers.js';

const auth = { Authorization: `Bearer ${ADMIN}` };

describe('admin API', () => {
  it('requires the bearer token', async () => {
    const { app } = await makeApp();
    expect((await request(app).get('/api/stats')).status).toBe(401);
    expect((await request(app).get('/api/stats').set({ Authorization: 'Bearer wrong' })).status).toBe(401);
  });

  it('reports stats and masks learner phone numbers', async () => {
    const { app } = await makeApp();
    await request(app).post('/dev/simulate').send({ from: '923009998877', text: 'hi', name: 'Bilal' });
    await request(app).post('/dev/simulate').send({ from: '923009998877', text: 'b' });

    const stats = (await request(app).get('/api/stats').set(auth)).body;
    expect(stats).toMatchObject({ learners: 1, attempts: 1, accuracy_pct: 100, graded_by: { exact: 1 } });

    const list = (await request(app).get('/api/learners').set(auth)).body;
    expect(list.items[0]).toMatchObject({ wa_id: '***8877', name: 'Bilal', answered: 1, correct: 1 });
    expect(JSON.stringify(list)).not.toContain('923009998877');
    // register grid: every question as a column, and this learner's mark on the first one
    expect(list.questions.map((q) => `${q.lesson}.${q.position}`)).toEqual(['1.1', '1.2', '2.1', '2.2', '3.1', '3.2']);
    expect(list.items[0].marks).toEqual({ [list.questions[0].id]: true });

    const detail = (await request(app).get(`/api/learners/${list.items[0].id}`).set(auth)).body;
    expect(detail.attempts[0]).toMatchObject({ answer_text: 'b', correct: true, graded_by: 'exact' });
  });

  it('validates params', async () => {
    const { app } = await makeApp();
    expect((await request(app).get('/api/learners?limit=1000').set(auth)).status).toBe(400);
    expect((await request(app).get('/api/learners/abc').set(auth)).status).toBe(400);
    expect((await request(app).get('/api/learners/99').set(auth)).status).toBe(404);
  });

  it('exposes health, readiness and Prometheus metrics', async () => {
    const { app } = await makeApp();
    expect((await request(app).get('/healthz')).body).toEqual({ ok: true });
    expect((await request(app).get('/readyz')).body).toMatchObject({ ok: true, db: 'pglite', whatsapp: 'simulator' });
    await request(app).post('/dev/simulate').send({ from: '923001', text: 'hi' });
    const m = await request(app).get('/metrics');
    expect(m.text).toContain('sabaq_inbound_messages_total{type="text",outcome="processed"} 1');
    expect(m.text).toContain('sabaq_outbound_messages_total{status="simulated"} 3');
  });

  it('keeps the simulator off in production unless the live demo is on, and then needs the admin token', async () => {
    const off = await makeApp({ env: { NODE_ENV: 'production' } });
    expect((await request(off.app).post('/dev/simulate').send({ from: '923001', text: 'hi' })).status).toBe(404);

    const demo = await makeApp({ env: { NODE_ENV: 'production', DEMO_SIMULATOR: 'true' } });
    expect((await request(demo.app).post('/dev/simulate').send({ from: '923001', text: 'hi' })).status).toBe(401);
    const ok = await request(demo.app).post('/dev/simulate').set(auth).send({ from: '923001', text: 'hi' });
    expect(ok.status).toBe(200);
    expect(ok.body.replies.length).toBeGreaterThan(0);
  });

  it('keeps the live demo chat simulated when real WhatsApp credentials are set', async () => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(String(url)); return new Response('{}', { status: 200 }); };
    const live = await makeApp({
      env: { NODE_ENV: 'production', DEMO_SIMULATOR: 'true', WA_ACCESS_TOKEN: 'real', WA_PHONE_NUMBER_ID: '1' },
      fetchImpl,
    });
    expect((await request(live.app).get('/readyz')).body.whatsapp).toBe('cloud-api');
    const ok = await request(live.app).post('/dev/simulate').set(auth).send({ from: '923001', text: 'hi' });
    expect(ok.status).toBe(200);
    expect(ok.body.replies.length).toBeGreaterThan(0);
    expect(calls.filter((u) => u.includes('graph.facebook.com'))).toEqual([]);
  });
});
