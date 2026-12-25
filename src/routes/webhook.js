import { Router } from 'express';
import { verifySignature } from '../whatsapp/signature.js';
import { parseWebhook } from '../whatsapp/parse.js';

export function webhookRouter({ config, queue, logger, metrics }) {
  const r = Router();

  // Meta's one-time verification handshake when the webhook URL is registered.
  r.get('/webhook', (req, res) => {
    const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
    if (mode === 'subscribe' && token === config.whatsapp.verifyToken && typeof challenge === 'string') {
      return res.status(200).type('text/plain').send(challenge);
    }
    return res.sendStatus(403);
  });

  r.post('/webhook', (req, res) => {
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), config.whatsapp.appSecret)) {
      logger.warn('webhook rejected: bad signature');
      return res.sendStatus(401);
    }
    const messages = parseWebhook(req.body);
    for (const m of messages) {
      if (!queue.push(m)) metrics?.inbound.inc({ type: m.type, outcome: 'ignored' });
    }
    // Always 200 for a validly signed payload (including status callbacks with no messages),
    // otherwise Meta keeps retrying and eventually disables the webhook.
    res.sendStatus(200);
  });

  return r;
}
