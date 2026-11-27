ALTER TABLE task_attempts DROP CONSTRAINT task_attempts_outcome_check;

ALTER TABLE task_attempts
  ADD CONSTRAINT task_attempts_outcome_check
  CHECK (outcome IN ('succeeded', 'failed', 'expired', 'released'));
