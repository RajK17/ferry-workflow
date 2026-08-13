CREATE TABLE workflows (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending', 'running', 'done', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
