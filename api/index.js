// Vercel entry point. One app per warm instance: config, pool, migrations and seed run on
// the first request. The webhook replies 200 straight away and the queued work keeps the
// function alive via waitUntil, so WhatsApp messages are still processed after the ack.
import { waitUntil } from '@vercel/functions';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import { createLogger } from '../src/lib/logger.js';
import { createApp } from '../src/app.js';

let booting;
function boot() {
  booting ??= (async () => {
    const config = loadConfig();
    const logger = createLogger({ level: config.logLevel });
    const db = await createDb({ ...config.db, max: 3 });
    await migrate(db);
    await seed(db);
    return createApp({ config, db, logger });
  })().catch((err) => {
    booting = undefined; // let the next request retry a failed cold start
    throw err;
  });
  return booting;
}

export default async function handler(req, res) {
  let built;
  try {
    built = await boot();
  } catch (err) {
    console.error('boot failed', err);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ok: false, error: 'starting up failed' }));
  }
  res.on('finish', () => waitUntil(built.queue.idle()));
  return built.app(req, res);
}
