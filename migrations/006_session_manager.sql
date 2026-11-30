-- Session supervision is independent of scheduled product collection.
ALTER TABLE runtimes ADD COLUMN maintenance_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE runtimes ADD COLUMN maintenance_interval_seconds integer NOT NULL DEFAULT 300
 CHECK(maintenance_interval_seconds BETWEEN 300 AND 3600);
ALTER TABLE runtimes ADD COLUMN next_session_check_at timestamptz;
ALTER TABLE jobs ADD COLUMN purpose text NOT NULL DEFAULT 'runtime' CHECK(purpose IN ('runtime','session','check'));
ALTER TABLE jobs ADD CHECK(purpose='runtime' OR kind IN ('health','renew'));
ALTER TABLE auth_connections ADD COLUMN health_interval_seconds integer NOT NULL DEFAULT 300
 CHECK(health_interval_seconds BETWEEN 300 AND 3600);
CREATE TABLE auth_incidents (
 id uuid PRIMARY KEY, connection_id uuid NOT NULL REFERENCES auth_connections(id), reason text NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(), resolved_at timestamptz,
 acknowledged_at timestamptz, acknowledged_by text
);
CREATE UNIQUE INDEX one_open_auth_incident ON auth_incidents(connection_id,reason) WHERE resolved_at IS NULL;
-- A capture reserves its existing owner, then hands off to its normal verifier.
CREATE TABLE session_captures (
 id uuid PRIMARY KEY, runtime_id uuid REFERENCES runtimes(id), connection_id uuid REFERENCES auth_connections(id),
 actor text NOT NULL, expected_current uuid, generation integer NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
 owner uuid, queued_at timestamptz NOT NULL DEFAULT clock_timestamp(), started_at timestamptz, finished_at timestamptz,
 deadline_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '5 minutes', lease_until timestamptz,
 cancel_requested boolean NOT NULL DEFAULT false, reason text, verifier_job_id uuid,
 CHECK((runtime_id IS NULL)<>(connection_id IS NULL))
);
CREATE UNIQUE INDEX one_runtime_capture ON session_captures(runtime_id) WHERE state IN ('queued','running');
CREATE UNIQUE INDEX one_connection_capture ON session_captures(connection_id) WHERE state IN ('queued','running');
