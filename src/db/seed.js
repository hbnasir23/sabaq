import { fileURLToPath } from 'node:url';

// Original sample course: short spoken-English lessons for beginners.
export const COURSE = {
  slug: 'english-basics',
  title: 'Everyday English: 3-day starter',
  lessons: [
    {
      title: 'Greetings',
      body:
        'Day 1: Greetings.\n' +
        '"Good morning" is used until about 12 pm. "Good afternoon" is used until about 5 pm. ' +
        '"Good evening" is used when you meet someone at night. "Good night" means goodbye before sleeping.',
      questions: [
        {
          kind: 'mcq',
          prompt: 'You meet your teacher at 9 am. What do you say?',
          options: ['A) Good night', 'B) Good morning', 'C) Good evening'],
          answer: 'B',
        },
        {
          kind: 'short',
          prompt: 'Your friend is going to sleep. What do you say to them? (two words)',
          answer: 'Good night',
          accepted: ['goodnight', 'good nite'],
        },
      ],
    },
    {
      title: 'Introducing yourself',
      body:
        'Day 2: Introducing yourself.\n' +
        'Say your name with "My name is ..." or "I am ...". Ask someone else with "What is your name?". ' +
        'Answer "Nice to meet you" when you meet someone new.',
      questions: [
        {
          kind: 'short',
          prompt: 'How do you ask a new classmate for their name?',
          answer: 'What is your name?',
          accepted: ["what's your name", 'may i know your name'],
        },
        {
          kind: 'mcq',
          prompt: 'Someone says "I am Sara." What is a polite reply?',
          options: ['A) Nice to meet you', 'B) Good night', 'C) I am fine'],
          answer: 'A',
        },
      ],
    },
    {
      title: 'Asking for help',
      body:
        'Day 3: Asking for help.\n' +
        'Start with "Excuse me" to get attention. Use "Could you please ..." to ask politely, for example ' +
        '"Could you please repeat that?". Say "Thank you" after someone helps you.',
      questions: [
        {
          kind: 'mcq',
          prompt: 'You did not hear your teacher. Which sentence is most polite?',
          options: ['A) Say again', 'B) What?', 'C) Could you please repeat that?'],
          answer: 'C',
        },
        {
          kind: 'short',
          prompt: 'Write a polite sentence to ask a shopkeeper for the price of a pen.',
          answer: 'Excuse me, could you please tell me the price of this pen?',
          accepted: [],
        },
      ],
    },
  ],
};

// Idempotent: safe to run on every boot.
export async function seed(db, course = COURSE) {
  return db.tx(async (t) => {
    const c = await t.query(
      `INSERT INTO courses (slug, title) VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title RETURNING id`,
      [course.slug, course.title],
    );
    const courseId = c.rows[0].id;
    for (const [li, lesson] of course.lessons.entries()) {
      const l = await t.query(
        `INSERT INTO lessons (course_id, position, title, body) VALUES ($1, $2, $3, $4)
         ON CONFLICT (course_id, position) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body
         RETURNING id`,
        [courseId, li + 1, lesson.title, lesson.body],
      );
      const lessonId = l.rows[0].id;
      for (const [qi, q] of lesson.questions.entries()) {
        await t.query(
          `INSERT INTO questions (lesson_id, position, kind, prompt, options, answer, accepted)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (lesson_id, position) DO UPDATE SET kind = EXCLUDED.kind, prompt = EXCLUDED.prompt,
             options = EXCLUDED.options, answer = EXCLUDED.answer, accepted = EXCLUDED.accepted`,
          [
            lessonId,
            qi + 1,
            q.kind,
            q.prompt,
            q.options ? JSON.stringify(q.options) : null,
            q.answer,
            JSON.stringify(q.accepted ?? []),
          ],
        );
      }
    }
    return courseId;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { loadConfig } = await import('../config.js');
  const { createDb } = await import('./index.js');
  const { migrate } = await import('./migrate.js');
  const db = await createDb(loadConfig().db);
  await migrate(db);
  const id = await seed(db);
  console.log(`seeded course ${id}`);
  await db.close();
}
