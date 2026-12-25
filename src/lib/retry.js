// Retry with exponential backoff + jitter. Only retries errors marked retryable
// (network errors, 429, 5xx); a 400 from an API is a bug, not something to retry.
export async function withRetry(fn, { retries = 3, baseMs = 300, maxMs = 4000, sleep = defaultSleep } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !isRetryable(err)) throw err;
      // Honour the server's own hint (Retry-After / Gemini retryDelay) when it gives one.
      const delay = err.retryAfterMs
        ? Math.min(err.retryAfterMs, 30_000)
        : Math.min(maxMs, baseMs * 2 ** attempt) * (0.5 + Math.random() / 2);
      await sleep(delay);
      attempt += 1;
    }
  }
}

export class HttpError extends Error {
  constructor(status, message, body, retryAfterMs) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isRetryable(err) {
  if (err instanceof HttpError) return err.status === 429 || err.status >= 500;
  // fetch() network failures and our own timeouts
  return err?.name === 'TypeError' || err?.name === 'TimeoutError' || err?.code === 'ECONNRESET';
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch with a hard timeout, so one slow upstream can't hang a webhook.
export async function fetchWithTimeout(url, opts = {}, timeoutMs = 10_000, fetchImpl = fetch) {
  return fetchImpl(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
}
