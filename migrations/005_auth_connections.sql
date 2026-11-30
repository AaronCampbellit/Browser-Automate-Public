CREATE TABLE auth_connections (
 id uuid PRIMARY KEY, tenant_id text NOT NULL, provider text NOT NULL CHECK(provider='kaseyaone'),
 label text NOT NULL, identity_hash text NOT NULL, config_blob uuid NOT NULL,
 current_session uuid, generation integer NOT NULL DEFAULT 0, next_version integer NOT NULL DEFAULT 1,
 desired_state text NOT NULL DEFAULT 'paused' CHECK(desired_state IN ('enabled','paused','disabled')),
 health text NOT NULL DEFAULT 'needs_login', last_verified_at timestamptz, last_refresh_at timestamptz,
 next_check_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,provider,identity_hash)
);
CREATE TABLE auth_sessions (
 id uuid PRIMARY KEY, connection_id uuid NOT NULL REFERENCES auth_connections(id), version integer NOT NULL,
 parent_id uuid REFERENCES auth_sessions(id), blob_id uuid NOT NULL, token_digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('candidate','verified','superseded','rejected','revoked')),
 access_expires_at timestamptz NOT NULL, refresh_expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), verified_at timestamptz,
 UNIQUE(connection_id,version)
);
CREATE INDEX auth_token_lineage ON auth_sessions(connection_id,token_digest);
ALTER TABLE auth_connections ADD FOREIGN KEY(current_session) REFERENCES auth_sessions(id);
CREATE TABLE auth_links (
 runtime_id uuid PRIMARY KEY REFERENCES runtimes(id), connection_id uuid NOT NULL REFERENCES auth_connections(id),
 linked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE auth_jobs (
 id uuid PRIMARY KEY, connection_id uuid NOT NULL REFERENCES auth_connections(id), actor text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('verify','health','recover')), session_id uuid NOT NULL REFERENCES auth_sessions(id),
 expected_current uuid, generation integer, owner uuid,
 runtime_id uuid REFERENCES runtimes(id), runtime_generation integer, runtime_session uuid,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
 queued_at timestamptz NOT NULL DEFAULT clock_timestamp(), started_at timestamptz, finished_at timestamptz,
 deadline_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes', lease_until timestamptz,
 cancel_requested boolean NOT NULL DEFAULT false, reason text, result jsonb,
 CHECK((kind='recover')=(runtime_id IS NOT NULL))
);
CREATE UNIQUE INDEX one_auth_owner ON auth_jobs(connection_id) WHERE state IN ('queued','running');
CREATE UNIQUE INDEX one_auth_recovery ON auth_jobs(runtime_id) WHERE state IN ('queued','running');
CREATE TABLE auth_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, connection_id uuid NOT NULL REFERENCES auth_connections(id),
 actor text NOT NULL, kind text NOT NULL, reason text, at timestamptz NOT NULL DEFAULT clock_timestamp()
);
