import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { maskWaId } from '../lib/logger.js';

// REST API for the register. Admin token or approved-teacher session; learner phone numbers are masked.
export function adminRouter({ db, auth, evalResultsPath }) {
  const r = Router();

  // Admin token or an approved teacher's session. Teachers see the class; only admins manage teachers.
  r.use(async (req, res, next) => {
    try {
      req.user = await auth.identify(req);
    } catch (err) {
      return next(err);
    }
    if (!req.user) return res.status(401).json({ error: 'unauthorized' });
    next();
  });
  const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admins only' }));

  r.get('/me', (req, res) => res.json({ role: req.user.role, name: req.user.name }));

  r.get('/stats', async (_req, res) => {
    const { rows } = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM learners) AS learners,
        (SELECT COUNT(*)::int FROM learners WHERE last_seen_at > now() - interval '24 hours') AS active_24h,
        (SELECT COUNT(*)::int FROM learners WHERE state = 'done') AS completed,
        (SELECT COUNT(*)::int FROM attempts) AS attempts,
        (SELECT COALESCE(ROUND(100.0 * AVG(CASE WHEN correct THEN 1 ELSE 0 END)), 0)::int FROM attempts) AS accuracy_pct,
        (SELECT COUNT(*)::int FROM attempts WHERE source = 'voice') AS voice_answers,
        (SELECT COUNT(*)::int FROM help_requests) AS help_requests,
        (SELECT COUNT(*)::int FROM teachers WHERE status = 'pending') AS pending_teachers,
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

  // What learners asked mid-exercise: shows where lessons leave them confused.
  r.get('/help', async (_req, res) => {
    const { rows } = await db.query(
      `SELECT h.id, h.text, h.kind, h.created_at, l.name AS learner, lp.position AS lesson, q.position
       FROM help_requests h JOIN learners l ON l.id = h.learner_id
       LEFT JOIN questions q ON q.id = h.question_id LEFT JOIN lessons lp ON lp.id = q.lesson_id
       ORDER BY h.created_at DESC LIMIT 30`,
    );
    res.json({ items: rows });
  });

  r.get('/teachers', adminOnly, async (_req, res) => {
    const { rows } = await db.query(
      `SELECT id, name, email, status, created_at, decided_at FROM teachers
       ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 200`,
    );
    res.json({ items: rows });
  });

  r.post('/teachers/:id/:decision', adminOnly, async (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    const status = { approve: 'approved', reject: 'rejected' }[req.params.decision];
    if (!id.success || !status) return res.status(400).json({ error: 'invalid request' });
    const { rows } = await db.query(
      'UPDATE teachers SET status = $1, decided_at = now() WHERE id = $2 RETURNING id, name, email, status',
      [status, id.data],
    );
    if (!rows.length) return res.status(404).json({ error: 'not found' });
    res.json(rows[0]);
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
