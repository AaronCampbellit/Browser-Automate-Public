ALTER TABLE incidents ADD COLUMN action_id uuid REFERENCES runtime_actions(id);
DROP INDEX one_open_incident;
CREATE UNIQUE INDEX one_open_incident ON incidents(runtime_id,reason) WHERE resolved_at IS NULL AND action_id IS NULL;
CREATE UNIQUE INDEX one_open_action_incident ON incidents(action_id,reason) WHERE resolved_at IS NULL AND action_id IS NOT NULL;
-- Restore alerts that older successful reads may have incorrectly closed.
INSERT INTO incidents(id,runtime_id,reason,action_id)
 SELECT gen_random_uuid(),runtime_id,'action_submission_uncertain',id
 FROM runtime_actions WHERE submitted_at IS NOT NULL AND state<>'succeeded';
-- The legacy grouped alert is replaced only when individual alerts exist.
UPDATE incidents i SET resolved_at=clock_timestamp()
 WHERE i.reason='action_submission_uncertain' AND i.action_id IS NULL AND i.resolved_at IS NULL
 AND EXISTS(SELECT 1 FROM incidents a WHERE a.runtime_id=i.runtime_id AND a.action_id IS NOT NULL AND a.resolved_at IS NULL);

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
  d=d||jsonb_build_object('operation',NEW.kind);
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
  PERFORM rba_emit(r.tenant_id,'runtime',r.id,r.label,r.site,'session.recovery_failed',d-'incidentId');
 END IF;
 RETURN NEW;
END $$;
