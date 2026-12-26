import { z } from 'zod';

// All config comes from env vars, validated once at startup so a bad deploy fails fast.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default('info'),

  DB_DRIVER: z.enum(['pg', 'pglite']).default('pg'),
  DATABASE_URL: z.string().optional(),
  // Folder for PGlite data. Empty keeps it in memory (wiped on restart).
  PGLITE_DIR: z.string().optional(),

  // WhatsApp Cloud API. Leave WA_ACCESS_TOKEN empty to run in simulator mode.
  WA_VERIFY_TOKEN: z.string().default('sabaq-dev-verify'),
  WA_APP_SECRET: z.string().optional(),
  WA_ACCESS_TOKEN: z.string().optional(),
  WA_PHONE_NUMBER_ID: z.string().optional(),
  WA_API_VERSION: z.string().default('v21.0'),

  // LLM (Gemini). Without a key, grading uses rules only and feedback uses templates.
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(12_000),

  ADMIN_TOKEN: z.string().default('dev-admin-token'),
  // Signs teacher sessions. Optional: derived from ADMIN_TOKEN when unset.
  SESSION_SECRET: z.string().optional(),
  // Live demo: keep the /dev/simulate chat on in production (simulator mode only, admin token required).
  DEMO_SIMULATOR: z.enum(['true', 'false']).default('false'),
  COURSE_SLUG: z.string().default('english-basics'),
});

export function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid config: ${msg}`);
  }
  const c = parsed.data;
  if (c.NODE_ENV === 'production') {
    if (c.WA_ACCESS_TOKEN && !c.WA_APP_SECRET) throw new Error('WA_APP_SECRET is required in production (webhook signatures)');
    if (c.ADMIN_TOKEN === 'dev-admin-token') throw new Error('Set a real ADMIN_TOKEN in production');
  }
  return {
    env: c.NODE_ENV,
    port: c.PORT,
    logLevel: c.LOG_LEVEL,
    db: { pglite: c.DB_DRIVER === 'pglite', url: c.DATABASE_URL, dir: c.PGLITE_DIR },
    whatsapp: {
      verifyToken: c.WA_VERIFY_TOKEN,
      appSecret: c.WA_APP_SECRET,
      accessToken: c.WA_ACCESS_TOKEN,
      phoneNumberId: c.WA_PHONE_NUMBER_ID,
      apiVersion: c.WA_API_VERSION,
      simulate: !c.WA_ACCESS_TOKEN,
    },
    llm: { apiKey: c.GEMINI_API_KEY, model: c.GEMINI_MODEL, timeoutMs: c.LLM_TIMEOUT_MS },
    adminToken: c.ADMIN_TOKEN,
    sessionSecret: c.SESSION_SECRET,
    demoSimulator: c.DEMO_SIMULATOR === 'true',
    courseSlug: c.COURSE_SLUG,
  };
}
