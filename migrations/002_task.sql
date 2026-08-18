CREATE TABLE task (
  id         bigserial PRIMARY KEY,
  workflow_id bigint NOT NULL REFERENCES workflows(id),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts     int NOT NULL DEFAULT 0,
  run_at       timestamptz NOT NULL DEFAULT now(),
  locked_by    text,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);