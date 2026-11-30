-- Accepted snapshots, a durable event journal and a transactional webhook outbox.
CREATE TABLE collections (
 id uuid PRIMARY KEY, runtime_id uuid NOT NULL REFERENCES runtimes(id), job_id uuid REFERENCES jobs(id),
 blob_id uuid NOT NULL, source_blob uuid NOT NULL, sequence bigint NOT NULL,
 schema_version text NOT NULL, content_hash text NOT NULL, changed boolean NOT NULL,
 started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL,
 counts jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(runtime_id,sequence), UNIQUE(runtime_id,source_blob)
);
CREATE INDEX collections_history ON collections(runtime_id,sequence DESC);
CREATE TABLE integration_tokens (
 id uuid PRIMARY KEY, tenant_id text NOT NULL, label text NOT NULL, token_hash text NOT NULL UNIQUE,
 owner_ids uuid[], permissions text[] NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL, revoked_at timestamptz, last_used_at timestamptz
);
CREATE TABLE webhook_endpoints (
 id uuid PRIMARY KEY, tenant_id text NOT NULL, label text NOT NULL, destination text NOT NULL,
 secret_blob uuid NOT NULL, owner_ids uuid[], event_types text[] NOT NULL,
 enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE integration_events (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 tenant_id text NOT NULL, owner_kind text NOT NULL CHECK(owner_kind IN ('runtime','connection','system')),
 owner_id uuid, owner_label text NOT NULL, source text NOT NULL, type text NOT NULL,
 data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((owner_kind='system')=(owner_id IS NULL))
);
CREATE INDEX integration_events_scope ON integration_events(tenant_id,sequence);
CREATE TABLE webhook_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id),
 event_id uuid NOT NULL REFERENCES integration_events(id),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','delivered','failed')),
 attempts integer NOT NULL DEFAULT 0, cycle_attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(), lease_until timestamptz, owner uuid,
 last_status integer, last_error text, delivered_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(endpoint_id,event_id)
);
CREATE INDEX webhook_due ON webhook_deliveries(next_attempt_at) WHERE state IN ('queued','sending');
CREATE TABLE webhook_attempts (
 delivery_id uuid NOT NULL REFERENCES webhook_deliveries(id), attempt integer NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 status integer, error text, PRIMARY KEY(delivery_id,attempt)
);
CREATE TABLE integration_health (
 tenant_id text NOT NULL, component text NOT NULL, failed boolean NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,component)
);
CREATE TABLE integration_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id text NOT NULL,
 actor text NOT NULL, kind text NOT NULL, resource_id uuid NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rba_emit(t text,k text,o uuid,l text,s text,e text,d jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE event_id uuid;
BEGIN
 -- Serialize each tenant's journal writes so a cursor cannot skip an uncommitted event.
 PERFORM pg_advisory_xact_lock(hashtextextended('rba:integration-events:'||t,0));
 INSERT INTO integration_events(tenant_id,owner_kind,owner_id,owner_label,source,type,data)
 VALUES(t,k,o,l,s,e,d) RETURNING id INTO event_id;
 INSERT INTO webhook_deliveries(endpoint_id,event_id)
 SELECT id,event_id FROM webhook_endpoints w WHERE w.tenant_id=t AND w.enabled
 AND (w.owner_ids IS NULL OR o=ANY(w.owner_ids)) AND e=ANY(w.event_types)
 AND (e<>'webhook.delivery_failed' OR w.id::text IS DISTINCT FROM d->>'endpointId');
END $$;

CREATE FUNCTION rba_collection_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r runtimes; d jsonb;
BEGIN
 SELECT * INTO STRICT r FROM runtimes WHERE id=NEW.runtime_id;
 d=jsonb_build_object('collectionId',NEW.id,'jobId',NEW.job_id,'collectionSequence',NEW.sequence::text,
  'schemaVersion',NEW.schema_version,'finishedAt',NEW.finished_at,'complete',true,'changed',NEW.changed,
  'recordCounts',NEW.counts,'contentHash',NEW.content_hash,
  'collectionPath','/api/runtimes/'||r.id||'/collections/'||NEW.id);
 PERFORM rba_emit(r.tenant_id,'runtime',r.id,r.label,r.site,'collection.completed',d);
 IF NEW.changed THEN PERFORM rba_emit(r.tenant_id,'runtime',r.id,r.label,r.site,'collection.changed',d); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER collection_event AFTER INSERT ON collections FOR EACH ROW EXECUTE FUNCTION rba_collection_event();

CREATE FUNCTION rba_incident_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t text; o uuid; l text; s text; k text; e text;
BEGIN
 IF TG_TABLE_NAME='incidents' THEN
  SELECT tenant_id,id,label,site INTO t,o,l,s FROM runtimes WHERE id=NEW.runtime_id; k='runtime';
 ELSE
  SELECT tenant_id,id,label,provider INTO t,o,l,s FROM auth_connections WHERE id=NEW.connection_id; k='connection';
 END IF;
 IF TG_OP='INSERT' THEN e='incident.opened';
 ELSIF NEW.resolved_at IS NOT NULL AND OLD.resolved_at IS NULL THEN e='incident.resolved';
 ELSE RETURN NEW; END IF;
 PERFORM rba_emit(t,k,o,l,s,e,jsonb_build_object('incidentId',NEW.id,'reason',CASE WHEN NEW.reason~'^[a-z][a-z0-9_]{0,79}$' THEN NEW.reason ELSE 'operation_failed' END));
 RETURN NEW;
END $$;
CREATE TRIGGER incident_event AFTER INSERT OR UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION rba_incident_event();
CREATE TRIGGER auth_incident_event AFTER INSERT OR UPDATE ON auth_incidents FOR EACH ROW EXECUTE FUNCTION rba_incident_event();

-- State triggers cover direct scheduler/admission/worker-loss paths as well as worker exceptions.
CREATE FUNCTION rba_failure_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r runtimes; c auth_connections; t text; o uuid; l text; s text; k text; i uuid; e text; d jsonb; failure_reason text;
BEGIN
 IF NEW.state<>'failed' OR OLD.state='failed' OR NEW.cancel_requested THEN RETURN NEW; END IF;
 failure_reason=CASE WHEN NEW.reason~'^[a-z][a-z0-9_]{0,79}$' THEN NEW.reason ELSE 'operation_failed' END;
 IF TG_TABLE_NAME='jobs' OR TG_TABLE_NAME='session_captures' AND NEW.runtime_id IS NOT NULL THEN
  SELECT * INTO STRICT r FROM runtimes WHERE id=NEW.runtime_id;
  t=r.tenant_id; o=r.id; l=r.label; s=r.site; k='runtime';
  INSERT INTO incidents(id,runtime_id,reason) VALUES(gen_random_uuid(),o,failure_reason)
   ON CONFLICT(runtime_id,reason) WHERE resolved_at IS NULL DO NOTHING;
  SELECT id INTO i FROM incidents WHERE runtime_id=o AND reason=failure_reason AND resolved_at IS NULL;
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
CREATE TRIGGER job_failure_event AFTER UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION rba_failure_event();
CREATE TRIGGER auth_job_failure_event AFTER UPDATE ON auth_jobs FOR EACH ROW EXECUTE FUNCTION rba_failure_event();
CREATE TRIGGER capture_failure_event AFTER UPDATE ON session_captures FOR EACH ROW EXECUTE FUNCTION rba_failure_event();

CREATE FUNCTION rba_owner_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k text; s text; d jsonb;
BEGIN
 IF TG_TABLE_NAME='runtimes' THEN k='runtime';s=NEW.site; ELSE k='connection';s=NEW.provider; END IF;
 IF NEW.health IS DISTINCT FROM OLD.health THEN
  d=jsonb_build_object('previousHealth',OLD.health,'health',NEW.health);
  PERFORM rba_emit(NEW.tenant_id,k,NEW.id,NEW.label,s,k||'.health_changed',d);
  IF NEW.health IN ('degraded','needs_login') THEN
   PERFORM rba_emit(NEW.tenant_id,k,NEW.id,NEW.label,s,k||'.failed',d);
  END IF;
 END IF;
 IF NEW.desired_state IS DISTINCT FROM OLD.desired_state THEN
  PERFORM rba_emit(NEW.tenant_id,k,NEW.id,NEW.label,s,k||'.state_changed',
   jsonb_build_object('previousState',OLD.desired_state,'state',NEW.desired_state));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER runtime_integration_event AFTER UPDATE ON runtimes FOR EACH ROW EXECUTE FUNCTION rba_owner_event();
CREATE TRIGGER connection_integration_event AFTER UPDATE ON auth_connections FOR EACH ROW EXECUTE FUNCTION rba_owner_event();

CREATE FUNCTION rba_expiry_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r runtimes;
BEGIN
 IF NEW.state='expired' AND OLD.state<>'expired' THEN
  SELECT * INTO STRICT r FROM runtimes WHERE id=NEW.runtime_id;
  PERFORM rba_emit(r.tenant_id,'runtime',r.id,r.label,r.site,'session.expired',jsonb_build_object('reason','session_expired'));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER session_expiry_event AFTER UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION rba_expiry_event();

CREATE FUNCTION rba_auth_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c auth_connections;
BEGIN
 IF NEW.kind='connection_paused' AND NEW.reason='refresh_deadline' THEN
  SELECT * INTO STRICT c FROM auth_connections WHERE id=NEW.connection_id;
  PERFORM rba_emit(c.tenant_id,'connection',c.id,c.label,c.provider,'session.expired',jsonb_build_object('reason','refresh_deadline'));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER auth_expiry_event AFTER INSERT ON auth_events FOR EACH ROW EXECUTE FUNCTION rba_auth_audit_event();
