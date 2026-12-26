import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeApp, fakeLlm, ADMIN } from './helpers.js';
import { looksLikeDoubt, doubtChecks, OFF_TOPIC, NOTED } from '../src/bot/doubt.js';

const admin = { Authorization: `Bearer ${ADMIN}` };
const mcq = { kind: 'mcq', prompt: 'Which is right?', options: ['A) x', 'B) y'], answer: 'B' };
const short = { kind: 'short', prompt: 'Say good night', answer: 'Good night' };
const say = (app, text, from = '923001112233') => request(app).post('/dev/simulate').send({ from, text });

describe('spotting questions', () => {
  it('flags help requests and leaves answers alone', () => {
    expect(looksLikeDoubt('please explain passive voice', short)).toBe('strong');
    expect(looksLikeDoubt('mujhe samajh nahi aya', short)).toBe('strong');
    expect(looksLikeDoubt('I dont understand', short)).toBe('strong');
    expect(looksLikeDoubt('What is a noun?', mcq)).toBe('strong'); // a question mark in MCQ is never an answer
    expect(looksLikeDoubt('How are you?', short)).toBe('weak'); // might be a valid greeting: let the LLM decide
    expect(looksLikeDoubt('good nite', short)).toBe(null);
    expect(looksLikeDoubt('b', mcq)).toBe(null);
  });

  it('rejects explanations that give the answer away or ramble', () => {
    expect(doubtChecks('Use it at bedtime, for example: good night!', short)).toContain('gives_away_answer');
    expect(doubtChecks('x'.repeat(500), short)).toContain('too_long');
    expect(doubtChecks('Use it when you go to sleep.', short)).toEqual([]);
  });

  const greeting = {
    kind: 'mcq',
    prompt: 'You meet your teacher at 9 am. What do you say?',
    options: ['A) Good night', 'B) Good morning', 'C) Good evening'],
    answer: 'B',
  };

  it('rejects a multiple-choice explanation that names the correct option', () => {
    expect(doubtChecks('Before noon we say "GOOD MORNING" to people.', greeting)).toContain('gives_away_answer');
  });

  it('allows a multiple-choice explanation without the correct option', () => {
    expect(doubtChecks('Greetings change with the time of day. 9 am is early in the day.', greeting)).toEqual([]);
  });

  it('allows a multiple-choice explanation that mentions a wrong option', () => {
    expect(doubtChecks('Good night is for bedtime.', greeting)).toEqual([]);
  });
});

describe('questions mid-exercise', () => {
  it('explains an English question, then repeats the exercise without marking it', async () => {
    const llm = fakeLlm({ doubt: () => ({ kind: 'english', reply: 'Passive voice puts the object first: "The cake was eaten."' }) });
    const { app, db } = await makeApp({ llm });
    await say(app, 'hi');
    const r = (await say(app, 'I am stuck, can you explain passive voice?')).body.replies;
    expect(r[0]).toMatch(/^💡 Passive voice/);
    expect(r[1]).toMatch(/back to your exercise[\s\S]*❓/);
    const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM attempts');
    expect(rows[0].n).toBe(0);
    const help = (await request(app).get('/api/help').set(admin)).body.items;
    expect(help[0]).toMatchObject({ kind: 'english', lesson: 1, position: 1 });
  });

  it('steers other subjects back to English', async () => {
    const llm = fakeLlm({ doubt: () => ({ kind: 'other', reply: '' }) });
    const { app } = await makeApp({ llm });
    await say(app, 'hi');
    const r = (await say(app, 'what is 12 times 8?')).body.replies;
    expect(r[0].startsWith(OFF_TOPIC)).toBe(true);
    expect(r[0]).toContain('❓');
  });

  it('still grades a question-shaped answer when the LLM says it is an answer', async () => {
    const llm = fakeLlm({ doubt: () => ({ kind: 'answer', reply: '' }) });
    const { app } = await makeApp({ llm });
    await say(app, 'hi');
    await say(app, 'b'); // lesson 1, question 1 (multiple choice)
    const r = (await say(app, 'Good night, how are you?')).body.replies; // free text, has a "?"
    expect(r[0]).toMatch(/^✅/);
    expect(llm.calls).toContain('doubt');
  });

  it('a clear letter in multiple choice never costs an LLM call', async () => {
    const llm = fakeLlm();
    const { app } = await makeApp({ llm });
    await say(app, 'hi');
    await say(app, 'B');
    expect(llm.calls).not.toContain('doubt');
  });

  it('without an LLM, notes the question for the teacher', async () => {
    const { app } = await makeApp();
    await say(app, 'hi');
    const r = (await say(app, 'samajh nahi aya')).body.replies;
    expect(r[0].startsWith(NOTED)).toBe(true);
    expect((await request(app).get('/api/stats').set(admin)).body.help_requests).toBe(1);
  });
});
