import { withRetry, HttpError, fetchWithTimeout } from '../lib/retry.js';
import { maskWaId } from '../lib/logger.js';

const GRAPH = 'https://graph.facebook.com';
const MAX_TEXT = 4096; // WhatsApp text message limit

// Sends messages through the WhatsApp Cloud API, or records them in simulator mode.
// Every outbound message is logged in outbound_messages either way.
export function createWhatsAppClient({ config, db, logger, metrics, fetchImpl = fetch, sleep }) {
  const { accessToken, phoneNumberId, apiVersion, simulate } = config;
  const auth = { Authorization: `Bearer ${accessToken}` };

  async function graph(path, init = {}) {
    const res = await fetchWithTimeout(`${GRAPH}/${apiVersion}/${path}`, { ...init, headers: { ...auth, ...init.headers } }, 10_000, fetchImpl);
    const text = await res.text();
    const body = text ? safeJson(text) : null;
    if (!res.ok) throw new HttpError(res.status, body?.error?.message ?? `Graph API ${res.status}`, body);
    return body;
  }

  async function record(learnerId, to, body, status, error = null) {
    await db.query(
      'INSERT INTO outbound_messages (learner_id, to_wa_id, body, status, error) VALUES ($1, $2, $3, $4, $5)',
      [learnerId ?? null, to, body, status, error],
    );
    metrics?.outbound.inc({ status });
  }

  return {
    simulate,

    async sendText(to, body, { learnerId } = {}) {
      const text = body.length > MAX_TEXT ? body.slice(0, MAX_TEXT - 1) + '…' : body;
      if (simulate) {
        await record(learnerId, to, text, 'simulated');
        return { status: 'simulated' };
      }
      try {
        const res = await withRetry(
          () =>
            graph(`${phoneNumberId}/messages`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text, preview_url: false } }),
            }),
          { retries: 3, sleep },
        );
        await record(learnerId, to, text, 'sent');
        return { status: 'sent', id: res?.messages?.[0]?.id };
      } catch (err) {
        logger.error({ err: err.message, status: err.status, learner: maskWaId(to) }, 'whatsapp send failed');
        await record(learnerId, to, text, 'failed', err.message);
        return { status: 'failed', error: err.message };
      }
    },

    // Voice notes: GET /{media-id} gives a short-lived URL, which must be fetched with the same token.
    async downloadMedia(mediaId) {
      const meta = await withRetry(() => graph(mediaId), { retries: 2, sleep });
      const res = await withRetry(async () => {
        const r = await fetchWithTimeout(meta.url, { headers: auth }, 15_000, fetchImpl);
        if (!r.ok) throw new HttpError(r.status, `media download ${r.status}`);
        return r;
      }, { retries: 2, sleep });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 16 * 1024 * 1024) throw new Error('voice note too large');
      return { data: buf, mimeType: meta.mime_type ?? 'audio/ogg' };
    },
  };
}

function safeJson(t) {
  try {
    return JSON.parse(t);
  } catch {
    return { raw: t };
  }
}
