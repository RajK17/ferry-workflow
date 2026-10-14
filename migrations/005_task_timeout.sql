ALTER TABLE task
  ADD COLUMN timeout_ms integer NOT NULL DEFAULT 30000
  CHECK (timeout_ms > 0);
