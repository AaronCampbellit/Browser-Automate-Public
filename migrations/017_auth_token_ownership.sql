-- Retain ownership for the lifetime of the history, including rejected/revoked
-- tokens. Conflicting legacy owners abort migration rather than choosing one.
CREATE TABLE auth_refresh_tokens (
 digest text PRIMARY KEY,
 connection_id uuid NOT NULL REFERENCES auth_connections(id),
 UNIQUE(digest,connection_id)
);
INSERT INTO auth_refresh_tokens(digest,connection_id)
 SELECT DISTINCT token_digest,connection_id FROM auth_sessions;
ALTER TABLE auth_sessions ADD FOREIGN KEY(token_digest,connection_id)
 REFERENCES auth_refresh_tokens(digest,connection_id);
