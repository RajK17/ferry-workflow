ALTER TABLE task ADD COLUMN key text;

UPDATE task SET key = id::text WHERE key IS NULL;

ALTER TABLE task ALTER COLUMN key SET NOT NULL;

ALTER TABLE task ADD CONSTRAINT task_workflow_id_key_unique UNIQUE (workflow_id, key);

CREATE TABLE task_dependencies (
  task_id       bigint NOT NULL REFERENCES task (id) ON DELETE CASCADE,
  depends_on_id bigint NOT NULL REFERENCES task (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);

CREATE INDEX task_dependencies_depends_on_idx ON task_dependencies (depends_on_id);
