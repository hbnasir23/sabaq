import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeApp, fakeLlm, fakeFetch, outbox } from './helpers.js';
import { COURSE } from '../src/db/seed.js';
import { buildAudioPayload, parseWebhook } from '../src/whatsapp/parse.js';

const say = (app, from, text) => request(app).post('/dev/simulate').send({ from, text }).then((r) => r.body.replies);

describe('full course over the simulator', () => {
  it('walks through all lessons with correct answers and finishes with a full score', async () => {
    const { app, db } = await makeApp({ llm: fakeLlm() });
    const from = '923002220001';
    await say(app, from, 'hi');
    const answers = COURSE.lessons.flatMap((l) => l.questions.map((q) => q.answer));
    let last;
    for (const a of answers) last = await say(app, from, a);
    expect(last.join('\n')).toContain('Lesson 3 complete: 2/2 correct.');
    expect(last.join('\n')).toContain('📊 Your score: 6/6 correct (100%).');
    const l = (await db.query('SELECT state FROM learners WHERE wa_id = $1', [from])).rows[0];
    expect(l.state).toBe('done');
  });

  it('does not record an attempt for an unclear MCQ reply, and re-asks', async () => {
    const { app, db } = await makeApp();
    const from = '923002220002';
    await say(app, from, 'hi');
    const replies = await say(app, from, 'hmm not sure');
    expect(replies[0]).toBe('Please reply with A, B or C.');
    expect(replies[1]).toContain('You meet your teacher at 9 am');
    expect((await db.query('SELECT COUNT(*)::int AS n FROM attempts')).rows[0].n).toBe(0);
  });

  it('gives the correct answer when wrong, and moves on', async () => {
    const { app } = await makeApp();
    const from = '923002220003';
    await say(app, from, 'hi');
    const replies = await say(app, from, 'a');
    expect(replies[0]).toBe('❌ Good try! The answer is "Good morning".');
    expect(replies[1]).toContain('Your friend is going to sleep');
  });

  it('SCORE, HELP and RESTART commands work', async () => {
    const { app, db } = await makeApp();
    const from = '923002220004';
    await say(app, from, 'hi');
    await say(app, from, 'b');
    expect((await say(app, from, 'score'))[0]).toBe('📊 Your score: 1/1 correct (100%).');
    expect((await say(app, from, 'HELP'))[0]).toMatch(/^Sabaq help/);
    const r = await say(app, from, 'restart');
    expect(r[0]).toMatch(/^Starting again/);
    expect((await db.query('SELECT COUNT(*)::int AS n FROM attempts')).rows[0].n).toBe(0);
  });

  it('serializes two messages from the same learner sent at the same moment', async () => {
    const { app, db, queue } = await makeApp();
    const from = '923002220005';
    await say(app, from, 'hi');
    // Both answers arrive together; they must be applied in order: Q1 then Q2.
    await Promise.all([say(app, from, 'b'), say(app, from, 'good night')]);
    await queue.idle();
    const { rows } = await db.query(
      'SELECT q.position, a.correct FROM attempts a JOIN questions q ON q.id = a.question_id ORDER BY q.position',
    );
    expect(rows).toEqual([{ position: 1, correct: true }, { position: 2, correct: true }]);
  });
});

describe('voice notes', () => {
  it('downloads, transcribes and grades a voice answer', async () => {
    const fetchImpl = fakeFetch([
      { body: { url: 'https://media.example/voice.ogg', mime_type: 'audio/ogg' } }, // GET /{media-id}
      { raw: 'OggS-fake-bytes' }, // GET media url
    ]);
    const llm = fakeLlm({ transcribe: () => 'Good night' });
    const { app, db, queue } = await makeApp({ llm, fetchImpl });
    const from = '923002220006';
    await say(app, from, 'hi');
    await say(app, from, 'b');
    const before = (await outbox(db, from)).length;
    for (const m of parseWebhook(buildAudioPayload({ from, mediaId: 'MEDIA1' }))) queue.push(m);
    await queue.idle();
    const replies = (await outbox(db, from)).slice(before).map((r) => r.body);
    expect(replies[0]).toBe('🎙️ I heard: "Good night"');
    expect(replies[1]).toMatch(/^✅/);
    const a = (await db.query("SELECT source, graded_by FROM attempts WHERE source = 'voice'")).rows;
    expect(a).toEqual([{ source: 'voice', graded_by: 'rule' }]);
  });

  it('asks the learner to type when transcription returns nothing', async () => {
    const fetchImpl = fakeFetch([{ body: { url: 'https://m/x', mime_type: 'audio/ogg' } }, { raw: 'x' }]);
    const { db, queue } = await makeApp({ llm: fakeLlm({ transcribe: () => '' }), fetchImpl });
    const from = '923002220007';
    for (const m of parseWebhook(buildAudioPayload({ from, mediaId: 'M2' }))) queue.push(m);
    await queue.idle();
    expect((await outbox(db, from))[0].body).toMatch(/couldn't hear that clearly/);
  });
});
