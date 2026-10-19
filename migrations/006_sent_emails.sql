CREATE TABLE sent_emails (
  id               bigserial PRIMARY KEY,
  idempotency_key  text NOT NULL UNIQUE,
  task_id          bigint NOT NULL REFERENCES task (id) ON DELETE CASCADE,
  recipient        text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
