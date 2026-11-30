-- Existing credentials keep no action grants. Workflow IDs are selected explicitly
-- when an administrator creates a new action-enabled integration credential.
ALTER TABLE integration_tokens ADD COLUMN action_workflows text[] NOT NULL DEFAULT '{}';
