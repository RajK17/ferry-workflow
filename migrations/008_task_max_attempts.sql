ALTER TABLE task
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 3
  CHECK (max_attempts > 0);
