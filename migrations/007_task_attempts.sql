CREATE TABLE task_attempts (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES task (id) ON DELETE CASCADE,
  attempt     integer NOT NULL CHECK (attempt > 0),
  worker_id   text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  outcome     text CHECK (outcome IN ('succeeded', 'failed', 'expired')),
  error       text,
  UNIQUE (task_id, attempt),
  CHECK (
    (finished_at IS NULL AND outcome IS NULL)
    OR (finished_at IS NOT NULL AND outcome IS NOT NULL)
  )
);
