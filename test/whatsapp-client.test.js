import { describe, it, expect } from 'vitest';
import { createWhatsAppClient } from '../src/whatsapp/client.js';
import { createDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { createLogger } from '../src/lib/logger.js';
import { fakeFetch } from './helpers.js';

async function client(responses) {
  const db = await createDb({ pglite: true });
  await migrate(db);
  const fetchImpl = fakeFetch(responses);
  const wa = createWhatsAppClient({
    config: { accessToken: 'TOKEN', phoneNumberId: 'PID', apiVersion: 'v21.0', simulate: false },
    db,
    logger: createLogger({ level: 'silent' }),
    fetchImpl,
    sleep: async () => {},
  });
  const statuses = async () => (await db.query('SELECT status, error FROM outbound_messages')).rows;
  return { wa, fetchImpl, statuses };
}

describe('WhatsApp Cloud API client', () => {
  it('sends a text message with the right request shape', async () => {
    const { wa, fetchImpl, statuses } = await client([]);
    expect((await wa.sendText('923001234567', 'hello')).status).toBe('sent');
    const call = fetchImpl.calls[0];
    expect(call.url).toBe('https://graph.facebook.com/v21.0/PID/messages');
    expect(call.init.headers.Authorization).toBe('Bearer TOKEN');
    expect(JSON.parse(call.init.body)).toMatchObject({ messaging_product: 'whatsapp', to: '923001234567', type: 'text', text: { body: 'hello' } });
    expect(await statuses()).toEqual([{ status: 'sent', error: null }]);
  });

  it('retries on 500 and 429, then succeeds', async () => {
    const { wa, fetchImpl } = await client([{ status: 500, body: {} }, { status: 429, body: {} }, { status: 200, body: { messages: [{ id: 'm1' }] } }]);
    expect(await wa.sendText('92300', 'hi')).toEqual({ status: 'sent', id: 'm1' });
    expect(fetchImpl.calls.length).toBe(3);
  });

  it('does not retry a 400 and records the failure', async () => {
    const { wa, fetchImpl, statuses } = await client([{ status: 400, body: { error: { message: 'Invalid parameter' } } }]);
    expect((await wa.sendText('92300', 'hi')).status).toBe('failed');
    expect(fetchImpl.calls.length).toBe(1);
    expect(await statuses()).toEqual([{ status: 'failed', error: 'Invalid parameter' }]);
  });

  it('retries network errors', async () => {
    const { wa, fetchImpl } = await client([new TypeError('fetch failed'), { status: 200, body: { messages: [{ id: 'm2' }] } }]);
    expect((await wa.sendText('92300', 'hi')).status).toBe('sent');
    expect(fetchImpl.calls.length).toBe(2);
  });

  it('trims messages longer than the WhatsApp limit', async () => {
    const { wa, fetchImpl } = await client([]);
    await wa.sendText('92300', 'x'.repeat(5000));
    expect(JSON.parse(fetchImpl.calls[0].init.body).text.body.length).toBe(4096);
  });
});
