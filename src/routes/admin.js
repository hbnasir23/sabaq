import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { maskWaId } from '../lib/logger.js';

// Read-only REST API for the admin dashboard. Bearer-token auth; learner phone numbers are masked.
export function adminRouter({ db, config, evalResultsPath }) {
  const r = Router();

  r.use((req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const a = Buffer.from(token);
    const b = Buffer.from(config.adminToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  r.get('/stats', async (_req, res) => {
    const { rows } = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM learners) AS learners,
        (SELECT COUNT(*)::int FROM learners WHERE last_seen_at > now() - interval '24 hours') AS active_24h,
        (SELECT COUNT(*)::int FROM learners WHERE state = 'done') AS completed,
        (SELECT COUNT(*)::int FROM attempts) AS attempts,
        (SELECT COALESCE(ROUND(100.0 * AVG(CASE WHEN correct THEN 1 ELSE 0 END)), 0)::int FROM attempts) AS accuracy_pct,
        (SELECT COUNT(*)::int FROM attempts WHERE source = 'voice') AS voice_answers,
        (SELECT COUNT(*)::int FROM outbound_messages WHERE status = 'failed' AND created_at > now() - interval '24 hours') AS failed_sends_24h`);
    const graded = await db.query('SELECT graded_by, COUNT(*)::int AS n FROM attempts GROUP BY graded_by ORDER BY n DESC');
    res.json({ ...rows[0], graded_by: Object.fromEntries(graded.rows.map((g) => [g.graded_by, g.n])) });
  });

  const page = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).default(0),
  });

  r.get('/learners', async (req, res) => {
    const p = page.safeParse(req.query);
    if (!p.success) return res.status(400).json({ error: 'invalid paging params' });
    const { rows } = await db.query(
      `SELECT l.id, l.wa_id, l.name, l.state, l.current_lesson, l.current_question, l.last_seen_at,
              COUNT(a.id)::int AS answered, COUNT(a.id) FILTER (WHERE a.correct)::int AS correct,
              COALESCE(json_object_agg(a.question_id, a.correct) FILTER (WHERE a.id IS NOT NULL), '{}'::json) AS marks
       FROM learners l LEFT JOIN attempts a ON a.learner_id = l.id
       GROUP BY l.id ORDER BY l.last_seen_at DESC LIMIT $1 OFFSET $2`,
      [p.data.limit, p.data.offset],
    );
    // Column headings for the register grid: every question in course order.
    const cols = await db.query(
      `SELECT q.id, l.position AS lesson, q.position, q.kind
       FROM questions q JOIN lessons l ON l.id = q.lesson_id ORDER BY l.position, q.position`,
    );
    res.json({ items: rows.map(maskLearner), questions: cols.rows, ...p.data });
  });

  r.get('/learners/:id', async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: 'invalid id' });
    const l = await db.query('SELECT * FROM learners WHERE id = $1', [id.data]);
    if (!l.rows.length) return res.status(404).json({ error: 'not found' });
    const attempts = await db.query(
      `SELECT a.id, q.prompt, a.answer_text, a.source, a.correct, a.graded_by, a.tries, a.updated_at
       FROM attempts a JOIN questions q ON q.id = a.question_id WHERE a.learner_id = $1 ORDER BY a.updated_at DESC`,
      [id.data],
    );
    const messages = await db.query(
      'SELECT body, status, created_at FROM outbound_messages WHERE learner_id = $1 ORDER BY id DESC LIMIT 30',
      [id.data],
    );
    res.json({ learner: maskLearner(l.rows[0]), attempts: attempts.rows, messages: messages.rows });
  });

  // Hardest questions first: where content or grading needs attention.
  r.get('/questions', async (_req, res) => {
    const { rows } = await db.query(`
      SELECT q.id, l.position AS lesson, q.position, q.kind, q.prompt,
             COUNT(a.id)::int AS attempts,
             COUNT(a.id) FILTER (WHERE a.correct)::int AS correct,
             COUNT(a.id) FILTER (WHERE a.graded_by = 'fallback')::int AS fallback_graded
      FROM questions q JOIN lessons l ON l.id = q.lesson_id LEFT JOIN attempts a ON a.question_id = q.id
      GROUP BY q.id, l.position ORDER BY (COUNT(a.id) FILTER (WHERE a.correct))::float / NULLIF(COUNT(a.id), 0) ASC NULLS LAST, l.position, q.position`);
    res.json({ items: rows });
  });

  r.get('/evals/latest', async (_req, res) => {
    try {
      res.json(JSON.parse(await readFile(evalResultsPath, 'utf8')));
    } catch {
      res.status(404).json({ error: 'no eval results yet; run npm run eval' });
    }
  });

  return r;
}

function maskLearner(l) {
  const { wa_id, ...rest } = l;
  return { ...rest, wa_id: maskWaId(wa_id) };
}
