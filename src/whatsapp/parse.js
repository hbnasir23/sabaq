// Turns a WhatsApp Cloud API webhook payload into a flat list of inbound messages.
// Payload shape: { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { contacts, messages, statuses } }] }] }
// Status callbacks (sent/delivered/read) carry no messages and are ignored here.

export function parseWebhook(body) {
  if (body?.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return [];
  const out = [];
  for (const entry of body.entry) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value;
      if (!value || !Array.isArray(value.messages)) continue;
      const names = new Map((value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of value.messages) {
        if (!m?.id || !m?.from) continue;
        out.push(normalize(m, names.get(m.from)));
      }
    }
  }
  return out;
}

function normalize(m, name) {
  const base = { id: m.id, from: m.from, name: name ?? null, timestamp: Number(m.timestamp) || null };
  switch (m.type) {
    case 'text':
      return { ...base, type: 'text', text: m.text?.body ?? '' };
    case 'audio': // voice notes arrive as audio with voice: true
      return { ...base, type: 'audio', mediaId: m.audio?.id, mimeType: m.audio?.mime_type ?? 'audio/ogg' };
    case 'interactive': {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      return { ...base, type: 'text', text: r?.title ?? r?.id ?? '' };
    }
    case 'button':
      return { ...base, type: 'text', text: m.button?.text ?? '' };
    default:
      return { ...base, type: 'unsupported', original: m.type };
  }
}

// Builds a realistic payload; used by the simulator and tests.
export function buildTextPayload({ from, text, id, name }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: 'PHONE_ID' },
              contacts: name ? [{ wa_id: from, profile: { name } }] : [],
              messages: [
                { id: id ?? `wamid.${Date.now()}${Math.random().toString(16).slice(2)}`, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function buildAudioPayload({ from, mediaId, id }) {
  const p = buildTextPayload({ from, text: '', id });
  const msg = p.entry[0].changes[0].value.messages[0];
  delete msg.text;
  msg.type = 'audio';
  msg.audio = { id: mediaId, mime_type: 'audio/ogg; codecs=opus', voice: true };
  return p;
}
