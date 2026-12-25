import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { createLogger } from './lib/logger.js';
import { createApp } from './app.js';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, pretty: config.env === 'development' });
const db = await createDb(config.db);
const applied = await migrate(db);
if (applied.length) logger.info({ applied }, 'migrations applied');
await seed(db);

const { app, queue } = createApp({ config, db, logger });
const server = app.listen(config.port, () => {
  logger.info(
    { port: config.port, db: db.driver, whatsapp: config.whatsapp.simulate ? 'simulator' : 'cloud-api', llm: config.llm.apiKey ? config.llm.model : 'off' },
    'sabaq listening',
  );
});

// Graceful shutdown: stop taking requests, finish queued messages, close the pool.
let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  server.close();
  const timer = setTimeout(() => process.exit(1), 15_000).unref();
  await queue.idle();
  await db.close();
  clearTimeout(timer);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err: String(err) }, 'unhandled rejection'));
