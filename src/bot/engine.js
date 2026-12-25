import { normalize, letterList } from './grader.js';
import { maskWaId } from '../lib/logger.js';
import { OFF_TOPIC, NOTED, BACK } from './doubt.js';

// Conversation engine. For each inbound WhatsApp message:
//   1. (voice) download + transcribe OUTSIDE the transaction (slow network work, no locks held)
//   2. in ONE transaction: dedupe by message id, lock the learner row (FOR UPDATE), grade, save progress
//   3. AFTER commit: send replies. If the transaction rolls back, nothing was sent and nothing was
//      recorded, so a WhatsApp retry of the same message is processed cleanly.

export function createEngine({ db, wa, grade, feedback, doubt, llm, logger, metrics, courseSlug }) {
  async function handle(msg) {
    const log = logger.child({ msgId: msg.id, learner: maskWaId(msg.from) });

    // Cheap pre-check so a redelivered voice note isn't transcribed twice.
    const seen = await db.query('SELECT 1 FROM inbound_messages WHERE wa_message_id = $1', [msg.id]);
    if (seen.rows.length) {
      metrics?.inbound.inc({ type: msg.type, outcome: 'duplicate' });
      return { duplicate: true, replies: [] };
    }

    let input = null;
    let pre = [];
    if (msg.type === 'text') input = { text: msg.text, source: 'text' };
    else if (msg.type === 'audio') {
      const r = await transcribe(msg, log);
      input = r.input;
      pre = r.replies;
    }

    let result;
    try {
      result = await db.tx(async (t) => {
        const ins = await t.query(
          'INSERT INTO inbound_messages (wa_message_id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING wa_message_id',
          [msg.id, msg.type],
        );
        if (!ins.rows.length) return { duplicate: true, replies: [] };

        const learner = await lockLearner(t, msg);
        await t.query('UPDATE inbound_messages SET learner_id = $1 WHERE wa_message_id = $2', [learner.id, msg.id]);

        let replies;
        if (msg.type === 'unsupported') replies = ['I can read text messages and voice notes. Please reply with one of those.'];
        else if (!input) replies = pre; // voice note we couldn't use; explanation already in pre
        else replies = [...pre, ...(await converse(t, learner, input, log))];
        return { duplicate: false, learner, replies };
      });
    } catch (err) {
      metrics?.inbound.inc({ type: msg.type, outcome: 'error' });
      log.error({ err: err.message }, 'processing failed');
      await wa.sendText(msg.from, 'Sorry, something went wrong on our side. Please send that again.');
      return { error: true, replies: [] };
    }

    if (result.duplicate) {
      metrics?.inbound.inc({ type: msg.type, outcome: 'duplicate' });
      return result;
    }
    metrics?.inbound.inc({ type: msg.type, outcome: 'processed' });
    for (const text of result.replies) await wa.sendText(msg.from, text, { learnerId: result.learner.id });
    log.info({ replies: result.replies.length, state: result.learner.state }, 'message processed');
    return result;
  }

  async function transcribe(msg, log) {
    if (!llm) return { input: null, replies: ['Voice notes are not available right now. Please type your answer.'] };
    try {
      const media = await wa.downloadMedia(msg.mediaId);
      const text = await llm.transcribe(media);
      if (!text) return { input: null, replies: ["Sorry, I couldn't hear that clearly. Please try again or type your answer."] };
      return { input: { text, source: 'voice' }, replies: [`🎙️ I heard: "${text}"`] };
    } catch (err) {
      log.warn({ err: err.message }, 'transcription failed');
      return { input: null, replies: ["Sorry, I couldn't process that voice note. Please try again or type your answer."] };
    }
  }

  async function lockLearner(t, msg) {
    await t.query(
      `INSERT INTO learners (wa_id, name) VALUES ($1, $2)
       ON CONFLICT (wa_id) DO UPDATE SET last_seen_at = now(), name = COALESCE(EXCLUDED.name, learners.name)`,
      [msg.from, msg.name],
    );
    const { rows } = await t.query('SELECT * FROM learners WHERE wa_id = $1 FOR UPDATE', [msg.from]);
    return rows[0];
  }

  async function converse(t, learner, input, log) {
    const cmd = normalize(input.text);
    if (cmd === 'help') return [HELP];
    if (cmd === 'restart' || cmd === 'start over') {
      await t.query('DELETE FROM attempts WHERE learner_id = $1', [learner.id]);
      Object.assign(learner, { state: 'new' });
      return start(t, learner, true);
    }
    if (cmd === 'score' || cmd === 'progress') return [await summary(t, learner)];

    if (learner.state === 'new') return start(t, learner, false);
    if (learner.state === 'done') return [await summary(t, learner), 'Send RESTART to begin the course again.'];

    const q = await question(t, learner.course_id, learner.current_lesson, learner.current_question);
    if (!q) {
      log.warn({ lesson: learner.current_lesson, q: learner.current_question }, 'learner points at a missing question, restarting lesson');
      return moveTo(t, learner, learner.current_lesson, 1, []);
    }

    // Multiple choice: a valid letter/option is always an answer, so grade first.
    // Free text: check for a question first, so "explain past tense" isn't marked wrong.
    let g = q.kind === 'mcq' ? await grade(q, input.text) : null;
    if (!g || g.unclear) {
      const d = doubt ? await doubt(q, input.text) : null;
      if (d) return answerDoubt(t, learner, q, input, d);
    }
    g ??= await grade(q, input.text);
    if (g.unclear) return [g.hint, formatQuestion(q)];

    await t.query(
      `INSERT INTO attempts (learner_id, question_id, answer_text, source, correct, graded_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (learner_id, question_id) DO UPDATE SET answer_text = EXCLUDED.answer_text, source = EXCLUDED.source,
         correct = EXCLUDED.correct, graded_by = EXCLUDED.graded_by, tries = attempts.tries + 1, updated_at = now()`,
      [learner.id, q.id, input.text.slice(0, 1000), input.source, g.correct, g.gradedBy],
    );
    const fb = await feedback({ question: q, answer: input.text, correct: g.correct });
    const out = [`${g.correct ? '✅' : '❌'} ${fb.message}`];

    const next = await question(t, learner.course_id, learner.current_lesson, learner.current_question + 1);
    if (next) return moveTo(t, learner, learner.current_lesson, learner.current_question + 1, out);

    const s = await lessonScore(t, learner.id, q.lesson_id);
    out.push(`Lesson ${learner.current_lesson} complete: ${s.correct}/${s.total} correct.`);
    const nextLesson = await lesson(t, learner.course_id, learner.current_lesson + 1);
    if (nextLesson) return moveTo(t, learner, learner.current_lesson + 1, 1, out, nextLesson);

    await t.query("UPDATE learners SET state = 'done', current_question = 0 WHERE id = $1", [learner.id]);
    learner.state = 'done';
    out.push(await summary(t, learner), 'Well done for finishing! Send RESTART to practise again.');
    return out;
  }

  async function answerDoubt(t, learner, q, input, d) {
    await t.query('INSERT INTO help_requests (learner_id, question_id, text, kind) VALUES ($1, $2, $3, $4)', [
      learner.id, q.id, input.text.slice(0, 500), d.kind,
    ]);
    metrics?.help?.inc({ kind: d.kind });
    if (d.kind === 'english' && d.reply) return [`💡 ${d.reply}`, `${BACK}\n${formatQuestion(q)}`];
    return [`${d.kind === 'other' ? OFF_TOPIC : NOTED}\n${formatQuestion(q)}`];
  }

  async function start(t, learner, restarted) {
    const c = await t.query('SELECT id, title FROM courses WHERE slug = $1', [courseSlug]);
    if (!c.rows.length) throw new Error(`course ${courseSlug} not found (did you run the seed?)`);
    learner.course_id = c.rows[0].id;
    await t.query('UPDATE learners SET course_id = $1 WHERE id = $2', [learner.course_id, learner.id]);
    const hello = restarted
      ? `Starting again: ${c.rows[0].title}.`
      : `Assalam o Alaikum${learner.name ? ` ${learner.name.split(' ')[0]}` : ''}! Welcome to Sabaq: ${c.rows[0].title}. One short lesson a day, then a quick quiz. Send HELP any time.`;
    return moveTo(t, learner, 1, 1, [hello], await lesson(t, learner.course_id, 1));
  }

  // Persist position, then append the lesson text (when entering a lesson) and the question.
  async function moveTo(t, learner, lessonPos, qPos, out, enteringLesson = null) {
    await t.query(
      "UPDATE learners SET state = 'learning', current_lesson = $1, current_question = $2 WHERE id = $3",
      [lessonPos, qPos, learner.id],
    );
    Object.assign(learner, { state: 'learning', current_lesson: lessonPos, current_question: qPos });
    const l = enteringLesson ?? (qPos === 1 ? await lesson(t, learner.course_id, lessonPos) : null);
    if (l) out.push(`📘 ${l.body}`);
    const q = await question(t, learner.course_id, lessonPos, qPos);
    if (q) out.push(formatQuestion(q));
    return out;
  }

  return { handle };
}

export const HELP = 'Sabaq help:\n• Answer the question by text or voice note\n• Stuck? Ask me about English any time, e.g. "explain past tense"\n• SCORE: see your progress\n• RESTART: start the course again';

export function formatQuestion(q) {
  if (q.kind === 'mcq') return `❓ ${q.prompt}\n${q.options.join('\n')}\nReply with ${letterList(q.options)}.`;
  return `❓ ${q.prompt}\nType your answer or send a voice note 🎙️`;
}

async function lesson(t, courseId, position) {
  const { rows } = await t.query('SELECT * FROM lessons WHERE course_id = $1 AND position = $2', [courseId, position]);
  return rows[0] ?? null;
}

async function question(t, courseId, lessonPos, qPos) {
  if (!courseId || qPos < 1) return null;
  const { rows } = await t.query(
    `SELECT q.* FROM questions q JOIN lessons l ON l.id = q.lesson_id
     WHERE l.course_id = $1 AND l.position = $2 AND q.position = $3`,
    [courseId, lessonPos, qPos],
  );
  return rows[0] ?? null;
}

async function lessonScore(t, learnerId, lessonId) {
  const { rows } = await t.query(
    `SELECT COUNT(q.id)::int AS total, COUNT(a.id) FILTER (WHERE a.correct)::int AS correct
     FROM questions q LEFT JOIN attempts a ON a.question_id = q.id AND a.learner_id = $1
     WHERE q.lesson_id = $2`,
    [learnerId, lessonId],
  );
  return rows[0];
}

async function summary(t, learner) {
  const { rows } = await t.query(
    `SELECT COUNT(*)::int AS answered, COUNT(*) FILTER (WHERE correct)::int AS correct FROM attempts WHERE learner_id = $1`,
    [learner.id],
  );
  const { answered, correct } = rows[0];
  if (!answered) return 'You have not answered any questions yet.';
  return `📊 Your score: ${correct}/${answered} correct (${Math.round((100 * correct) / answered)}%).`;
}
