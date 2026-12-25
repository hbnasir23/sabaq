import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';
import pinoHttp from 'pino-http';
import { createMetrics } from './lib/metrics.js';
import { createWhatsAppClient } from './whatsapp/client.js';
import { createQueue } from './whatsapp/queue.js';
import { createGemini } from './ai/gemini.js';
import { createGrader } from './bot/grader.js';
import { createFeedback } from './ai/feedback.js';
import { createEngine } from './bot/engine.js';
import { webhookRouter } from './routes/webhook.js';
import { adminRouter } from './routes/admin.js';
import { buildTextPayload, parseWebhook } from './whatsapp/parse.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Builds the app from injected dependencies, so tests can pass a PGlite db, a fake fetch
// for WhatsApp, and a fake LLM, and exercise the real HTTP + SQL paths.
export function createApp({ config, db, logger, llm: llmOverride, fetchImpl, sleep }) {
  const metrics = createMetrics();
  const llm = llmOverride !== undefined ? llmOverride : createGemini({ ...config.llm, metrics, fetchImpl, sleep });
  const wa = createWhatsAppClient({ config: config.whatsapp, db, logger, metrics, fetchImpl, sleep });
  const grade = createGrader({ llm, logger, metrics });
  const feedback = createFeedback({ llm, logger });
  const engine = createEngine({ db, wa, grade, feedback, llm, logger, metrics, courseSlug: config.courseSlug });
  const queue = createQueue({ handle: engine.handle, logger });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = req.get('x-request-id') ?? randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === '/healthz' || req.url === '/metrics' },
      // Log what helps debugging, not full headers (which can carry tokens and signatures).
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use((req, res, next) => {
    const end = metrics.httpDuration.startTimer({ method: req.method });
    res.on('finish', () => end({ route: req.route?.path ?? req.path.split('/').slice(0, 3).join('/'), status: res.statusCode }));
    next();
  });
  // Keep the raw bytes: the webhook signature is computed over them.
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

  app.get('/', (_req, res) => res.redirect('/admin/'));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', async (_req, res) => {
    try {
      await db.ping();
      res.json({ ok: true, db: db.driver, whatsapp: wa.simulate ? 'simulator' : 'cloud-api', llm: llm ? llm.model : 'off' });
    } catch (err) {
      res.status(503).json({ ok: false, error: err.message });
    }
  });
  app.get('/metrics', async (_req, res) => {
    res.type(metrics.registry.contentType).send(await metrics.registry.metrics());
  });

  app.use(webhookRouter({ config, queue, logger, metrics }));
  app.use('/api', adminRouter({ db, config, evalResultsPath: path.join(root, 'evals', 'results', 'latest.json') }));

  // Simulator: chat with the bot without a WhatsApp account. Runs the exact same pipeline
  // (parse -> queue -> engine -> outbox). Disabled when real WhatsApp credentials are set.
  // In production it only runs as an opt-in live demo, behind the admin token.
  const liveDemo = config.env === 'production' && config.demoSimulator;
  if (wa.simulate && (config.env !== 'production' || liveDemo)) {
    app.post('/dev/simulate', async (req, res) => {
      if (liveDemo && !bearerMatches(req, config.adminToken)) return res.status(401).json({ error: 'unauthorized' });
      const from = String(req.body?.from ?? '923000000000').replace(/\D/g, '').slice(0, 15);
      const text = String(req.body?.text ?? '').slice(0, 1000);
      if (!from || !text) return res.status(400).json({ error: 'from and text are required' });
      const before = await db.query('SELECT COALESCE(MAX(id), 0)::int AS id FROM outbound_messages');
      for (const m of parseWebhook(buildTextPayload({ from, text, name: req.body?.name }))) queue.push(m);
      await queue.idle();
      const { rows } = await db.query(
        'SELECT body FROM outbound_messages WHERE id > $1 AND to_wa_id = $2 ORDER BY id',
        [before.rows[0].id, from],
      );
      res.json({ replies: rows.map((r) => r.body) });
    });
  }

  const webDist = path.join(root, 'web', 'dist');
  if (existsSync(webDist)) {
    app.use('/admin', express.static(webDist));
    app.get('/admin/*splat', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    req.log?.error({ err: err.message, stack: err.stack }, 'unhandled error');
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    res.status(500).json({ error: 'internal error' });
  });

  return { app, queue, metrics, llm };
}

function bearerMatches(req, token) {
  const header = req.get('authorization') ?? '';
  const a = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
