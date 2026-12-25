import pino from 'pino';

// Structured JSON logs in prod (ship to CloudWatch/Loki/etc.), pretty logs in dev.
// Phone numbers and tokens are redacted so they never land in log storage.
export function createLogger({ level = 'info', pretty = false } = {}) {
  // pino-pretty is a dev dependency: only use it when it is installed and we're in a terminal,
  // so a dev-mode container built with --omit=dev still boots (and logs JSON).
  const usePretty = pretty && process.stdout.isTTY && hasModule('pino-pretty');
  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-hub-signature-256"]',
        'waId',
        'to',
        'from',
        '*.waId',
        '*.to',
        '*.from',
      ],
      censor: '[redacted]',
    },
    ...(usePretty ? { transport: { target: 'pino-pretty', options: { singleLine: true } } } : {}),
  });
}

// For logs and the admin UI: show only the last 4 digits of a WhatsApp id.
export const maskWaId = (waId) => (waId ? `***${String(waId).slice(-4)}` : waId);

function hasModule(name) {
  try {
    import.meta.resolve(name);
    return true;
  } catch {
    return false;
  }
}
