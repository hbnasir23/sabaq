// Terminal chat with the bot through the running server's simulator endpoint.
//   npm run simulate              (server must be running: npm run dev)
//   SABAQ_URL=http://localhost:3000 FROM=923001234567 npm run simulate
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const url = process.env.SABAQ_URL ?? 'http://localhost:3000';
const from = process.env.FROM ?? '923001234567';
const rl = readline.createInterface({ input, output });
console.log(`Chatting as ${from} with ${url}. Type "hi" to start, Ctrl+C to quit.\n`);

for (;;) {
  const text = (await rl.question('you › ')).trim();
  if (!text) continue;
  try {
    const res = await fetch(`${url}/dev/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, text }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? res.status);
    for (const r of body.replies) console.log(`\nbot › ${r.replace(/\n/g, '\n      ')}`);
    console.log();
  } catch (err) {
    console.error(`error: ${err.message}`);
  }
}
