import { withRetry, HttpError, fetchWithTimeout } from '../lib/retry.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// Thin Gemini REST client. Two jobs:
//   json(): structured output, parsed and validated against a zod schema (never trust raw LLM text)
//   transcribe(): speech-to-text for WhatsApp voice notes (audio sent inline)
export function createGemini({ apiKey, model, timeoutMs = 12_000, retries = 2, metrics, fetchImpl = fetch, sleep }) {
  if (!apiKey) return null;

  async function generate(task, body, { allowEmpty = false } = {}) {
    const end = metrics?.llm.startTimer({ task });
    try {
      const out = await withRetry(
        async () => {
          const res = await fetchWithTimeout(
            `${BASE}/${model}:generateContent`,
            { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body) },
            timeoutMs,
            fetchImpl,
          );
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new HttpError(res.status, json?.error?.message ?? `Gemini ${res.status}`, null, retryDelayMs(json, res));
          const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
          if (!text && !allowEmpty) throw new Error(`empty response (finishReason: ${json?.candidates?.[0]?.finishReason ?? 'none'})`);
          return text;
        },
        { retries, sleep },
      );
      end?.({ outcome: 'ok' });
      return out;
    } catch (err) {
      end?.({ outcome: err.name === 'TimeoutError' ? 'timeout' : 'error' });
      throw err;
    }
  }

  return {
    model,

    async json({ task, system, prompt, schema, temperature = 0 }) {
      const text = await generate(task, {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, responseMimeType: 'application/json', maxOutputTokens: 400 },
      });
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`LLM returned invalid JSON for ${task}`);
      }
      const result = schema.safeParse(parsed);
      if (!result.success) throw new Error(`LLM output failed schema for ${task}: ${result.error.issues[0]?.message}`);
      return result.data;
    },

    async transcribe({ data, mimeType }) {
      const text = await generate('transcribe', {
        systemInstruction: {
          parts: [{ text: 'You transcribe short voice notes from English learners. Return only the words spoken, as plain text, no quotes or commentary. If nothing intelligible is said, return an empty string.' }],
        },
        contents: [
          {
            role: 'user',
            parts: [
              { inline_data: { mime_type: mimeType.split(';')[0], data: data.toString('base64') } },
              { text: 'Transcribe this voice note.' },
            ],
          },
        ],
        generationConfig: { temperature: 0, maxOutputTokens: 200 },
      }, { allowEmpty: true });
      return text.trim().replace(/^["']|["']$/g, '');
    },
  };
}

// 429s carry a hint: Retry-After header, or google.rpc.RetryInfo { retryDelay: "7s" } in the body.
function retryDelayMs(json, res) {
  const header = Number(res.headers.get('retry-after'));
  if (header > 0) return header * 1000;
  const info = json?.error?.details?.find((d) => String(d['@type']).endsWith('RetryInfo'));
  const s = parseFloat(info?.retryDelay);
  return s > 0 ? Math.ceil(s * 1000) : undefined;
}
