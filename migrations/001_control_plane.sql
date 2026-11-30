CREATE TABLE runtimes (
  id uuid PRIMARY KEY, tenant_id text NOT NULL, account_ref text NOT NULL,
  site text NOT NULL CHECK (site IN ('lenovo','threatlocker','rocketcyber','synthetic')),
  label text NOT NULL, tier text NOT NULL CHECK (tier IN ('main','test')),
  desired_state text NOT NULL DEFAULT 'paused' CHECK (desired_state IN ('enabled','paused','disabled')),
  adapter_version text, renewal_capability text NOT NULL DEFAULT 'unknown'
    CHECK (renewal_capability IN ('unknown','unverified','validated','unsupported')),
  config_blob uuid, current_session uuid, result_blob uuid,
  generation integer NOT NULL DEFAULT 0, next_version integer NOT NULL DEFAULT 1,
  health text NOT NULL DEFAULT 'unknown', last_verified_at timestamptz,
  health_interval_seconds integer NOT NULL DEFAULT 300 CHECK (health_interval_seconds BETWEEN 60 AND 86400),
  next_check_at timestamptz, next_renewal_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,site,account_ref), CHECK (site <> 'synthetic' OR tier = 'test')
);
CREATE TABLE sessions (
  id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id), version integer NOT NULL,
  parent_id uuid REFERENCES sessions(id), blob_id uuid NOT NULL, key_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('candidate','verifying','verified','superseded','rejected','expired','revoked')),
  clocks jsonb NOT NULL DEFAULT '{}', expires_at timestamptz, imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz, verifier_version text, UNIQUE(runtime_id,version)
);
ALTER TABLE runtimes ADD FOREIGN KEY (current_session) REFERENCES sessions(id);
CREATE TABLE jobs (
  id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id), actor text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('verify','collect','health','renew')),
  workflow_version text NOT NULL, session_id uuid NOT NULL REFERENCES sessions(id),
  expected_current uuid, generation integer, owner uuid,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
  idempotency_key text NOT NULL, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz, finished_at timestamptz, deadline_at timestamptz,
  lease_until timestamptz, cancel_requested boolean NOT NULL DEFAULT false,
  reason text, result jsonb, UNIQUE(runtime_id,idempotency_key)
);
CREATE UNIQUE INDEX one_active_job_per_runtime ON jobs(runtime_id) WHERE state IN ('queued','running');
CREATE INDEX queue_order ON jobs(queued_at) WHERE state = 'queued';
CREATE TABLE events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id),
  job_id uuid REFERENCES jobs(id), actor text NOT NULL, kind text NOT NULL, reason text,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE workers (id uuid PRIMARY KEY, started_at timestamptz NOT NULL DEFAULT clock_timestamp(), heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE incidents (
 id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id), reason text NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(), resolved_at timestamptz, acknowledged_at timestamptz, acknowledged_by text
);
CREATE UNIQUE INDEX one_open_incident ON incidents(runtime_id,reason) WHERE resolved_at IS NULL;
