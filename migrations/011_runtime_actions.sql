ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CHECK(kind IN ('verify','collect','health','renew','action'));
ALTER TABLE jobs DROP CONSTRAINT jobs_check;
ALTER TABLE jobs ADD CHECK((kind='action' AND purpose='check') OR (kind<>'action' AND (purpose='runtime' OR kind IN ('health','renew'))));
CREATE TABLE runtime_actions (
 id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id),
 workflow text NOT NULL CHECK(workflow='bluebeam.create_user@1'),
 actor text NOT NULL, input_blob uuid NOT NULL, input_hash text NOT NULL,
 resource_hash text NOT NULL, config_blob uuid NOT NULL,
 idempotency_key text NOT NULL, state text NOT NULL CHECK(state IN
 ('previewing','ready','queued','running','submitting','succeeded','failed','cancelled','expired','uncertain')),
 phase text NOT NULL CHECK(phase IN ('preview','execute','reconcile')),
 job_id uuid REFERENCES jobs(id), preview_blob uuid, preview_hash text, preview_expires_at timestamptz,
 result_blob uuid, response_blob uuid, confirmed_by text, confirmed_at timestamptz, submitted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(runtime_id,idempotency_key)
);
CREATE UNIQUE INDEX one_unresolved_action_resource ON runtime_actions(runtime_id,resource_hash)
 WHERE state IN ('queued','running','submitting','uncertain');
CREATE TABLE action_jobs (
 job_id uuid PRIMARY KEY REFERENCES jobs(id), action_id uuid NOT NULL REFERENCES runtime_actions(id),
 phase text NOT NULL CHECK(phase IN ('preview','execute','reconcile'))
);
