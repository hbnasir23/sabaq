import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeApp, ADMIN } from './helpers.js';

const admin = { Authorization: `Bearer ${ADMIN}` };
const ayesha = { name: 'Ayesha Khan', email: 'Ayesha@School.pk', password: 'correct-horse' };

describe('teacher accounts', () => {
  it('signs up as pending, waits for approval, then signs in', async () => {
    const { app } = await makeApp();
    expect((await request(app).post('/api/auth/signup').send(ayesha)).status).toBe(201);
    expect((await request(app).post('/api/auth/signup').send(ayesha)).status).toBe(409);

    const waiting = await request(app).post('/api/auth/login').send({ email: 'ayesha@school.pk', password: ayesha.password });
    expect(waiting.status).toBe(403);
    expect(waiting.body.error).toBe('pending');

    const list = (await request(app).get('/api/teachers').set(admin)).body.items;
    expect(list[0]).toMatchObject({ email: 'ayesha@school.pk', status: 'pending' });
    expect(JSON.stringify(list)).not.toContain('scrypt');
    await request(app).post(`/api/teachers/${list[0].id}/approve`).set(admin).expect(200);

    const ok = await request(app).post('/api/auth/login').send({ email: 'ayesha@school.pk', password: ayesha.password });
    expect(ok.status).toBe(200);
    const teacher = { Authorization: `Bearer ${ok.body.token}` };
    expect((await request(app).get('/api/me').set(teacher)).body).toEqual({ role: 'teacher', name: 'Ayesha Khan' });
    expect((await request(app).get('/api/stats').set(teacher)).status).toBe(200);
    // teachers can't manage other teachers
    expect((await request(app).get('/api/teachers').set(teacher)).status).toBe(403);

    // rejecting a teacher locks out their existing session immediately
    await request(app).post(`/api/teachers/${list[0].id}/reject`).set(admin).expect(200);
    expect((await request(app).get('/api/stats').set(teacher)).status).toBe(401);
  });

  it('refuses wrong passwords, forged tokens and weak sign-ups', async () => {
    const { app } = await makeApp();
    await request(app).post('/api/auth/signup').send(ayesha);
    expect((await request(app).post('/api/auth/login').send({ email: ayesha.email, password: 'nope-nope' })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'nobody@x.pk', password: 'whatever1' })).status).toBe(401);
    expect((await request(app).get('/api/stats').set({ Authorization: 'Bearer t.eyJzdWIiOjEsImV4cCI6OTk5OTk5OTk5OTk5OX0.forged' })).status).toBe(401);
    const weak = await request(app).post('/api/auth/signup').send({ ...ayesha, email: 'b@x.pk', password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error).toMatch(/8 characters/);
  });

  it('lets an approved teacher use the live demo chat', async () => {
    const { app } = await makeApp({ env: { NODE_ENV: 'production', DEMO_SIMULATOR: 'true' } });
    await request(app).post('/api/auth/signup').send(ayesha);
    await request(app).post('/api/teachers/1/approve').set(admin);
    const { token } = (await request(app).post('/api/auth/login').send(ayesha)).body;
    const r = await request(app).post('/dev/simulate').set({ Authorization: `Bearer ${token}` }).send({ from: '923001', text: 'hi' });
    expect(r.status).toBe(200);
  });
});
