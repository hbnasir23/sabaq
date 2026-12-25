-- Questions learners ask in the middle of an exercise ("explain past tense", "I'm stuck").
CREATE TABLE IF NOT EXISTS help_requests (
  id           SERIAL PRIMARY KEY,
  learner_id   INTEGER NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  question_id  INTEGER REFERENCES questions(id) ON DELETE SET NULL,
  text         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('english', 'other', 'unknown')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS help_requests_created_idx ON help_requests (created_at DESC);

-- Teachers sign up for the register; an admin approves them before they can sign in.
CREATE TABLE IF NOT EXISTS teachers (
  id          SERIAL PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  pass_hash   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at  TIMESTAMPTZ
);
