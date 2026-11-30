-- Bound accepted collection history independently of session/recovery evidence.
ALTER TABLE runtimes ADD COLUMN collection_retention_limit integer NOT NULL DEFAULT 100
 CHECK(collection_retention_limit BETWEEN 1 AND 10000);

-- Enqueued in the pruning transaction; files are removed only after it commits.
-- A crash after unlink is safe: missing files count as successful cleanup.
CREATE TABLE collection_blob_deletions (
 blob_id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id),
 queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX collection_blob_deletions_owner ON collection_blob_deletions(runtime_id,queued_at);
