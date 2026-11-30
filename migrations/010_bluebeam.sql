ALTER TABLE runtimes DROP CONSTRAINT runtimes_site_check;
ALTER TABLE runtimes ADD CHECK(site IN ('lenovo','threatlocker','rocketcyber','infocyte','autodesk','bluebeam','synthetic'));
-- A global digest uniqueness constraint prevents
-- two managed runtimes owning the same rotating credential.
CREATE TABLE bluebeam_tokens (
  digest text PRIMARY KEY CHECK(digest ~ '^[a-f0-9]{64}$'),
  runtime_id uuid NOT NULL REFERENCES runtimes(id),
  parent_digest text UNIQUE REFERENCES bluebeam_tokens(digest),
  blob_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('ready','inflight','retired','uncertain','revoked')),
  job_id uuid REFERENCES jobs(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX bluebeam_tokens_runtime ON bluebeam_tokens(runtime_id);
CREATE TABLE bluebeam_auth_attempts (
  job_id uuid PRIMARY KEY REFERENCES jobs(id), runtime_id uuid NOT NULL REFERENCES runtimes(id),
  source_digest text REFERENCES bluebeam_tokens(digest),
  canonical boolean NOT NULL, response_blob uuid,
  state text NOT NULL CHECK(state IN ('started','checkpointed','uncertain')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
