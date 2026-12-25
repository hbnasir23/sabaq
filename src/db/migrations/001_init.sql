-- Sabaq schema. Plain Postgres; runs on real Postgres and on PGlite (tests).

CREATE TABLE IF NOT EXISTS courses (
  id          SERIAL PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lessons (
  id          SERIAL PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL CHECK (position > 0),
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  UNIQUE (course_id, position)
);

-- kind: 'mcq' (options + exact key), 'short' (free text graded by rules, then LLM)
CREATE TABLE IF NOT EXISTS questions (
  id          SERIAL PRIMARY KEY,
  lesson_id   INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL CHECK (position > 0),
  kind        TEXT NOT NULL CHECK (kind IN ('mcq', 'short')),
  prompt      TEXT NOT NULL,
  options     JSONB,                       -- ["A) ...", "B) ..."] for mcq
  answer      TEXT NOT NULL,               -- mcq: "B"; short: model answer
  accepted    JSONB NOT NULL DEFAULT '[]', -- extra accepted short answers
  UNIQUE (lesson_id, position),
  CHECK (kind <> 'mcq' OR options IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS learners (
  id               SERIAL PRIMARY KEY,
  wa_id            TEXT NOT NULL UNIQUE,   -- WhatsApp phone id, never shown in full in the admin UI
  name             TEXT,
  course_id        INTEGER REFERENCES courses(id),
  current_lesson   INTEGER NOT NULL DEFAULT 1,
  current_question INTEGER NOT NULL DEFAULT 0, -- 0 = lesson not started / showing lesson text
  state            TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'learning', 'done')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One graded attempt per learner per question; a retry updates the row (see attempts upsert).
CREATE TABLE IF NOT EXISTS attempts (
  id           SERIAL PRIMARY KEY,
  learner_id   INTEGER NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  question_id  INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer_text  TEXT NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('text', 'voice')),
  correct      BOOLEAN NOT NULL,
  graded_by    TEXT NOT NULL CHECK (graded_by IN ('exact', 'rule', 'llm', 'fallback')),
  tries        INTEGER NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (learner_id, question_id)
);

-- Idempotency: WhatsApp retries webhooks, so every inbound message id is processed once.
CREATE TABLE IF NOT EXISTS inbound_messages (
  wa_message_id TEXT PRIMARY KEY,
  learner_id    INTEGER REFERENCES learners(id) ON DELETE SET NULL,
  type          TEXT NOT NULL,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Outbound log (also the "outbox" in simulator mode).
CREATE TABLE IF NOT EXISTS outbound_messages (
  id          SERIAL PRIMARY KEY,
  learner_id  INTEGER REFERENCES learners(id) ON DELETE SET NULL,
  to_wa_id    TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('sent', 'simulated', 'failed')),
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS attempts_learner_idx ON attempts (learner_id);
CREATE INDEX IF NOT EXISTS attempts_question_idx ON attempts (question_id);
CREATE INDEX IF NOT EXISTS outbound_learner_idx ON outbound_messages (learner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS learners_last_seen_idx ON learners (last_seen_at DESC);
