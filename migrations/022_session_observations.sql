-- Passive observations never change production dispatch or credential ownership.
CREATE TABLE session_observations (
 id uuid PRIMARY KEY, tenant_id text NOT NULL,
 owner_kind text NOT NULL CHECK(owner_kind IN ('runtime','connection')), owner_id uuid NOT NULL,
 initial_session uuid NOT NULL, current_session uuid NOT NULL,
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','failed','inconclusive','stopped','completed')),
 reason text, first_failure_job uuid,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), last_success_at timestamptz NOT NULL,
 finished_at timestamptz, successful_checks integer NOT NULL DEFAULT 0,
 renewal_count integer NOT NULL DEFAULT 0, max_gap_seconds integer NOT NULL DEFAULT 0,
 passed_hours integer[] NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX one_session_observation ON session_observations(owner_kind,owner_id) WHERE status='running';
CREATE INDEX session_observation_history ON session_observations(owner_kind,owner_id,started_at DESC);

-- Defense in depth: event consumers receive only operational enums and numbers.
CREATE FUNCTION rba_diagnostics(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) FROM jsonb_each(CASE WHEN jsonb_typeof(v)='object' THEN v ELSE '{}'::jsonb END)
 WHERE (key=ANY(ARRAY['stage','recoveryStage']) AND value#>>'{}'=ANY(ARRAY['browser_start','navigation','authentication','inventory_request','inventory','final_identity','save_state','identity','catalog','users','products','token_refresh','product_sso']))
 OR (key=ANY(ARRAY['endpoint','recoveryEndpoint']) AND value#>>'{}'=ANY(ARRAY['entry','profile','team','users','license_pools','catalog','inventory','native_refresh','token','login_status','other']))
 OR (key='providerError' AND value#>>'{}'=ANY(ARRAY['invalid_grant','invalid_token','invalid_request','invalid_client','unauthorized_client','access_denied','login_required','interaction_required','temporarily_unavailable','server_error']))
 OR (key=ANY(ARRAY['httpStatus','recoveryHttpStatus','authenticationHttpStatus','inventoryHttpStatus','refreshHttpStatus','identityHttpStatus']) AND jsonb_typeof(value)='number' AND value::text~'^[1-5][0-9]{2}$')
 OR (key=ANY(ARRAY['refreshAttempted','refreshAccepted','credentialCheckpointed','recoveryAttempted','loginRedirectObserved']) AND jsonb_typeof(value)='boolean')
 OR (key=ANY(ARRAY['refreshRequests','blockedRefreshRequests','blockedRequiredRequests','blockedAuthenticationRequests']) AND jsonb_typeof(value)='number' AND value::text~'^(0|[1-9][0-9]{0,3}|10000)$')
 OR (key='networkFailure' AND value#>>'{}'=ANY(ARRAY['timeout','dns','connection','tls','other']));
$$;
CREATE OR REPLACE FUNCTION rba_failure_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r runtimes; c auth_connections; t text; o uuid; l text; s text; k text; i uuid; e text; d jsonb; failure_reason text;
BEGIN
 IF NEW.state<>'failed' OR OLD.state='failed' OR NEW.cancel_requested THEN RETURN NEW; END IF;
 failure_reason=CASE WHEN NEW.reason~'^[a-z][a-z0-9_]{0,79}$' THEN NEW.reason ELSE 'operation_failed' END;
 IF TG_TABLE_NAME='jobs' OR TG_TABLE_NAME='session_captures' AND NEW.runtime_id IS NOT NULL THEN
  SELECT * INTO STRICT r FROM runtimes WHERE id=NEW.runtime_id;
  t=r.tenant_id; o=r.id; l=r.label; s=r.site; k='runtime';
  INSERT INTO incidents(id,runtime_id,reason) VALUES(gen_random_uuid(),o,failure_reason)
   ON CONFLICT(runtime_id,reason) WHERE resolved_at IS NULL AND action_id IS NULL DO NOTHING;
  SELECT id INTO i FROM incidents WHERE runtime_id=o AND reason=failure_reason AND resolved_at IS NULL AND action_id IS NULL;
 ELSE
  SELECT * INTO STRICT c FROM auth_connections WHERE id=NEW.connection_id;
  t=c.tenant_id; o=c.id; l=c.label; s=c.provider; k='connection';
  INSERT INTO auth_incidents(id,connection_id,reason) VALUES(gen_random_uuid(),o,failure_reason)
   ON CONFLICT(connection_id,reason) WHERE resolved_at IS NULL DO NOTHING;
  SELECT id INTO i FROM auth_incidents WHERE connection_id=o AND reason=failure_reason AND resolved_at IS NULL;
 END IF;
 d=jsonb_build_object('jobId',NEW.id,'reason',failure_reason,'incidentId',i);
 IF TG_TABLE_NAME='session_captures' THEN e='session.capture_failed';
 ELSE
  d=d||jsonb_build_object('operation',NEW.kind,'diagnostics',rba_diagnostics(CASE WHEN TG_TABLE_NAME='auth_jobs' THEN NEW.result->'diagnostics' ELSE NEW.result END));
  PERFORM rba_emit(t,k,o,l,s,'job.failed',d);
  IF NEW.kind='verify' THEN e='session.verification_failed';
  ELSIF NEW.kind='renew' THEN e='session.renewal_failed';
  ELSIF NEW.kind='recover' THEN e='session.recovery_failed';
  ELSIF NEW.kind='action' THEN e='action.failed';
  ELSIF TG_TABLE_NAME='auth_jobs' THEN e='session.check_failed';
  ELSIF NEW.purpose='session' OR NEW.purpose='check' THEN e='session.check_failed';
  ELSE e='collection.failed'; END IF;
 END IF;
 PERFORM rba_emit(t,k,o,l,s,e,d);
 IF TG_TABLE_NAME='auth_jobs' AND NEW.runtime_id IS NOT NULL THEN
  -- Recovery also belongs to the product. Do not acquire a runtime lock after
  -- the connection lock, or reveal the independently scoped root incident.
  SELECT * INTO STRICT r FROM runtimes WHERE id=NEW.runtime_id;
  PERFORM rba_emit(r.tenant_id,'runtime',r.id,r.label,r.site,'session.recovery_failed',d-'incidentId'-'diagnostics');
 END IF;
 RETURN NEW;
END $$;
