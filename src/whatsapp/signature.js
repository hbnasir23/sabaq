import { createHmac, timingSafeEqual } from 'node:crypto';

// Meta signs every webhook POST: X-Hub-Signature-256: sha256=<hex HMAC of the raw body>.
// Must be computed over the exact raw bytes (not re-serialized JSON) and compared in constant time.
export function signBody(rawBody, appSecret) {
  return 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
}

export function verifySignature(rawBody, header, appSecret) {
  if (!appSecret) return true; // dev/simulator only; config refuses this in production
  if (!rawBody || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = Buffer.from(signBody(rawBody, appSecret));
  const got = Buffer.from(header);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
