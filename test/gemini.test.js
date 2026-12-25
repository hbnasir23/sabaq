import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { createGemini } from '../src/ai/gemini.js';
import { fakeFetch } from './helpers.js';

const ok = (text) => ({ body: { candidates: [{ content: { parts: [{ text }] } }] } });
const schema = z.object({ correct: z.boolean() });

function client(responses, extra = {}) {
  const slept = [];
  const fetchImpl = fakeFetch(responses);
  const llm = createGemini({ apiKey: 'k', model: 'm', fetchImpl, sleep: async (ms) => slept.push(ms), ...extra });
  return { llm, fetchImpl, slept };
}

describe('Gemini client', () => {
  it('returns schema-validated JSON and sends the key as a header, not in the URL', async () => {
    const { llm, fetchImpl } = client([ok('{"correct": true}')]);
    expect(await llm.json({ task: 't', system: 's', prompt: 'p', schema })).toEqual({ correct: true });
    expect(fetchImpl.calls[0].url).not.toContain('key=');
    expect(fetchImpl.calls[0].init.headers['x-goog-api-key']).toBe('k');
  });

  it('waits for the retryDelay a 429 asks for, then retries', async () => {
    const { llm, slept } = client([
      { status: 429, body: { error: { message: 'quota', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7s' }] } } },
      ok('{"correct": false}'),
    ]);
    expect(await llm.json({ task: 't', system: 's', prompt: 'p', schema })).toEqual({ correct: false });
    expect(slept).toEqual([7000]);
  });

  it('rejects output that is not valid JSON or does not match the schema', async () => {
    await expect(client([ok('not json')]).llm.json({ task: 'g', system: 's', prompt: 'p', schema })).rejects.toThrow(/invalid JSON/);
    await expect(client([ok('{"correct": "yes"}')]).llm.json({ task: 'g', system: 's', prompt: 'p', schema })).rejects.toThrow(/failed schema/);
  });

  it('does not retry a 400', async () => {
    const { llm, fetchImpl } = client([{ status: 400, body: { error: { message: 'bad request' } } }]);
    await expect(llm.json({ task: 't', system: 's', prompt: 'p', schema })).rejects.toThrow('bad request');
    expect(fetchImpl.calls.length).toBe(1);
  });

  it('is disabled without an API key', () => {
    expect(createGemini({ apiKey: undefined, model: 'm' })).toBeNull();
  });
});
