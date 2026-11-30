ALTER TABLE runtimes DROP CONSTRAINT runtimes_renewal_capability_check;
ALTER TABLE runtimes ADD CHECK(renewal_capability IN ('unknown','unverified','validated','unsupported','native_refresh'));
-- Token values stay encrypted. A global digest uniqueness constraint prevents
-- two managed runtimes owning the same rotating credential.
CREATE TABLE autodesk_tokens (
  digest text PRIMARY KEY CHECK(digest ~ '^[a-f0-9]{64}$'),
  runtime_id uuid NOT NULL REFERENCES runtimes(id),
  parent_digest text UNIQUE REFERENCES autodesk_tokens(digest),
  blob_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('ready','inflight','retired','uncertain','revoked')),
  job_id uuid REFERENCES jobs(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX autodesk_tokens_runtime ON autodesk_tokens(runtime_id);
CREATE TABLE autodesk_auth_attempts (
  job_id uuid PRIMARY KEY REFERENCES jobs(id), runtime_id uuid NOT NULL REFERENCES runtimes(id),
  source_digest text REFERENCES autodesk_tokens(digest),
  canonical boolean NOT NULL, response_blob uuid,
  state text NOT NULL CHECK(state IN ('started','checkpointed','uncertain')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
