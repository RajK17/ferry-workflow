CREATE INDEX task_pending_run_at_idx
  ON task (run_at, id)
  WHERE status = 'pending';
