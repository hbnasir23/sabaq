import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/lib/logger.js';
import { createApp } from '../src/app.js';

export const APP_SECRET = 'test-app-secret';
export const ADMIN = 'test-admin-token';

// Fresh in-memory Postgres (PGlite) per app, migrated and seeded with the real course.
export async function makeApp({ llm = null, env = {}, fetchImpl } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    DB_DRIVER: 'pglite',
    WA_APP_SECRET: APP_SECRET,
    ADMIN_TOKEN: ADMIN,
    ...env,
  });
  const db = await createDb(config.db);
  await migrate(db);
  await seed(db);
  const logger = createLogger({ level: 'silent' });
  const built = createApp({ config, db, logger, llm, fetchImpl, sleep: async () => {} });
  return { ...built, db, config };
}

// Fake LLM with the same interface as src/ai/gemini.js. Each handler can be swapped per test.
export function fakeLlm(overrides = {}) {
  const calls = [];
  return {
    model: 'fake-llm',
    calls,
    async json(args) {
      calls.push(args.task);
      if (overrides[args.task]) return overrides[args.task](args);
      if (args.task === 'grade') return { correct: true, confidence: 0.9, reason: 'fake' };
      if (args.task === 'feedback') return { message: 'Great job!' };
      throw new Error(`unexpected task ${args.task}`);
    },
    async transcribe(media) {
      calls.push('transcribe');
      return overrides.transcribe ? overrides.transcribe(media) : 'good night';
    },
  };
}

// Records every outbound fetch and replies from a queue of scripted responses.
export function fakeFetch(responses = []) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const next = responses.length ? responses.shift() : { status: 200, body: { messages: [{ id: 'wamid.out' }] } };
    if (next instanceof Error) throw next;
    const body = next.raw ?? JSON.stringify(next.body ?? {});
    return new Response(body, { status: next.status ?? 200, headers: next.headers });
  };
  fn.calls = calls;
  return fn;
}

export async function outbox(db, waId) {
  const { rows } = await db.query('SELECT body, status FROM outbound_messages WHERE to_wa_id = $1 ORDER BY id', [waId]);
  return rows;
}
