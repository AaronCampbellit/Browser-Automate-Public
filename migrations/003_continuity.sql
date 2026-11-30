CREATE TABLE continuity_trials (
  id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id), actor text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','passed','failed','inconclusive','stopped')),
  reason text, adapter_version text NOT NULL, target_hours integer NOT NULL CHECK (target_hours IN (24,72,168)),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(), target_at timestamptz NOT NULL,
  hard_stop_at timestamptz NOT NULL, finished_at timestamptz,
  initial_session uuid NOT NULL REFERENCES sessions(id), expected_session uuid NOT NULL REFERENCES sessions(id),
  original_clocks jsonb NOT NULL, last_success_at timestamptz NOT NULL,
  successful_checks integer NOT NULL DEFAULT 0, max_gap_seconds double precision NOT NULL DEFAULT 0,
  gap_limit_seconds integer NOT NULL DEFAULT 900 CHECK (gap_limit_seconds=900),
  CHECK (hard_stop_at > target_at AND target_at > started_at)
);
CREATE UNIQUE INDEX one_active_continuity_trial ON continuity_trials(runtime_id) WHERE status='running';
