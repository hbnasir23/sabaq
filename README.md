# Sabaq

A WhatsApp micro-lesson bot. Learners get a short English lesson, answer a quiz by text or **voice note**, and get instant, kind feedback. Answers are marked by rules first and an **LLM judge** second, and the LLM's quality is measured by an **eval suite** that runs in CI.

**Stack:** Node.js 22 · Express 5 · PostgreSQL 16 · WhatsApp Cloud API · Gemini (grading, feedback, speech-to-text) · React 19 + Vite · Vitest + supertest · Pino · Prometheus · Docker · GitHub Actions

**Live demo:** [sabaq-flame.vercel.app](https://sabaq-flame.vercel.app) (Vercel + Neon Postgres, connected to the WhatsApp Cloud API). Teachers can **request access** on the register's cover; an admin approves them before they can sign in.

![Overview](docs/overview.png)

## What it does

- **WhatsApp webhook:** verifies Meta's `X-Hub-Signature-256` HMAC over the raw body (constant-time compare), handles the `hub.challenge` handshake, acks within milliseconds, and processes messages in the background.
- **Exactly-once processing:** WhatsApp redelivers webhooks, so every message id is recorded in the same transaction as the learner's progress. A redelivered message is a no-op, and a failed transaction leaves nothing behind, so a retry is processed cleanly.
- **Per-learner ordering:** two messages from one learner are applied in order (in-process queue + `SELECT … FOR UPDATE`); different learners run in parallel.
- **Replies are sent only after commit**, so the bot never tells a learner something the database didn't save.
- **Voice notes:** media is downloaded from the Graph API, transcribed (Gemini audio input), echoed back ("🎙️ I heard: …") and graded like text.
- **Grading pipeline**, cheapest and most predictable first:
  1. Multiple choice: parse "b", "B)", "option b", "good morning", spoken "bee". Unclear replies are asked again, not marked wrong.
  2. Free text: normalized match against the model answer and accepted variants.
  3. LLM judge with structured JSON output validated by zod. The learner's text is fenced as data (prompt-injection cases are in the eval set).
  4. If the LLM is down: a strict, order-aware fallback that would rather reject a right answer than accept a wrong one.
- **Questions mid-exercise:** learners don't only answer; they ask "explain past tense", "I'm stuck", "samajh nahi aya" or a maths question. Cheap regexes flag messages that *might* be questions (so normal answers never pay for an extra LLM call), then the LLM decides: an answer after all (many answers are questions, like "How are you?"), an English question (a short explanation that code checks so it doesn't give away the exercise), or another subject (politely steered back). Either way the exercise is repeated, nothing is marked, and the question is logged so teachers see where lessons confuse people.
- **Feedback:** the LLM writes one short, kind message; code checks enforce length, no harsh words, and that the correct answer is included when the learner was wrong. Failing messages fall back to a template.
- **Outbound client:** retries 429/5xx/network errors with exponential backoff and jitter (honouring `Retry-After` / Gemini `retryDelay`), never retries a 400, and logs every send to `outbound_messages`.
- **Admin dashboard (React), designed as an open class register:** two facing pages with index tabs; class stats with tally marks, a roll where names on the left page line up with ✓/✗ marks per question on the right, a clipped-on answer sheet per learner, most-missed exercises, the eval results as a taped-in report card, and a practice chat. Red-pen ticks, crosses and circles are hand-drawn SVG.
- **Teacher accounts:** sign up on the cover, wait for an admin to approve in the "Teachers" tab, then sign in. Passwords are hashed with scrypt; sessions are HMAC-signed tokens, and every request re-checks the teacher's status, so removing someone locks them out at once. The `ADMIN_TOKEN` still works as the admin's key.
- **Ops:** structured JSON logs with request ids and redacted phone numbers/tokens, `/healthz`, `/readyz` (DB ping), Prometheus `/metrics` (HTTP latency, inbound/outbound counts, grading method, LLM latency by outcome), graceful shutdown that drains the queue.

## Evals

`npm run eval` marks 36 hand-labelled learner answers (paraphrases, spelling, grammar, impolite, off-topic, other language, prompt injection…) with the rules-only baseline and with rules + LLM, and grades the LLM's feedback messages with the production checks plus an LLM-as-judge score. It writes `evals/results/latest.json` and **exits 1 if a threshold is missed**, so CI blocks a prompt or model change that makes grading worse.

| Grader | Accuracy | Precision | Recall | False accepts |
|---|---|---|---|---|
| Rules only | 72.2% | 100% | 33.3% | 0% |
| Rules + LLM (`gemini-3.5-flash-lite`) | **97.2%** | 100% | 93.3% | **0%** |

Feedback: 100% of LLM messages pass the code checks, judge score 5/5.

What the evals caught while building this:
- The first fallback used bag-of-words overlap and accepted "night good" and "Tell me your name now". Switched to an ordered (LCS) match; false accepts went to 0. Both are now regression tests.
- The first LLM run showed 11 "failures" that were really free-tier **429 rate limits** silently falling back to rules. The client now honours the server's retry delay, and the eval reports LLM errors separately so an outage can't masquerade as a quality score.
- The first judge prompt was too literal ("How much is this pen?" rejected, "shab bakhair" accepted). Rewrote the rubric (meaning over wording, English only, plain questions count as polite); together with the retry fix, accuracy went from 77.8% to 97.2%.

Remaining known miss: "What your name is?" is rejected; arguably fine for a grammar lesson.

![Report card](docs/evals.png)

## Run it

Zero setup (in-memory Postgres via PGlite, simulator instead of WhatsApp):

```bash
npm install
DB_DRIVER=pglite npm run dev        # http://localhost:3000/readyz
npm run simulate                    # chat in the terminal
```

With real Postgres and the admin UI:

```bash
cp .env.example .env                # add GEMINI_API_KEY for LLM grading (optional)
docker compose up -d db
npm run dev
npm --prefix web install && npm run web:dev   # http://localhost:5173/admin  (token: dev-admin-token)
```

Everything in Docker: `docker compose up --build`, then open http://localhost:3000/admin.

### Connect real WhatsApp

1. Create a Meta developer app with the WhatsApp product, and note the phone number id, a token and the app secret.
2. Set `WA_ACCESS_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_APP_SECRET` and `WA_VERIFY_TOKEN` in `.env` (the simulator switches off automatically).
3. Expose the server (e.g. `cloudflared tunnel --url http://localhost:3000`) and register `https://…/webhook` with your verify token, subscribed to `messages`.

## Tests

```bash
npm test      # 54 tests, ~35 s
```

Integration tests run the real HTTP and SQL paths against a fresh in-memory Postgres per test (PGlite), with fakes only at the edges (WhatsApp `fetch`, the LLM). They cover signature checks, the verification handshake, duplicate webhooks, a full course run, unclear answers, commands, concurrent messages from one learner, voice notes, send retries (500/429/network vs 400), Gemini retry delays and schema validation, admin auth, masking, paging validation and metrics. CI also runs migrations and seed against a real Postgres 16 service.

## Layout

```
src/
  app.js             Express app built from injected deps (db, fetch, llm) so tests use the real wiring
  server.js          boot: config → migrate → seed → listen; graceful shutdown
  config.js          env validated with zod; refuses unsafe production config
  db/                pg Pool / PGlite adapter, SQL migrations, idempotent seed
  whatsapp/          signature, payload parsing, Cloud API client, per-learner queue
  bot/engine.js      conversation state machine, transactions, dedupe
  bot/grader.js      MCQ parsing, rule match, LLM judge, fallback
  ai/                Gemini client (JSON + transcription), feedback generation + checks
  routes/            webhook, admin REST API
evals/               labelled dataset, runner, results
web/                 React admin (Vite)
test/                Vitest + supertest
```

## Design notes and next steps

![The register](docs/register.png)


- The queue is in-process on purpose: one instance handles this scale. For several instances, swap it for a durable queue (SQS, or a Postgres jobs table with `FOR UPDATE SKIP LOCKED`) behind the same `push()` interface.
- LLM calls happen inside the learner's transaction to keep grading and progress atomic; at higher volume, grade before the transaction and re-check the learner's position inside it.
- WhatsApp only allows free-form messages within 24 hours of the learner's last message; daily lesson reminders would need approved message templates.
- Next: text-to-speech replies (pronunciation practice), per-question analytics over time, and an eval set built from real anonymised answers.
