-- Issuance evidence is encrypted; public metadata never includes provider bodies.
ALTER TABLE auth_connections ADD COLUMN pending_session uuid REFERENCES auth_sessions(id);
ALTER TABLE auth_connections ADD COLUMN transient_failures integer NOT NULL DEFAULT 0 CHECK(transient_failures>=0);
CREATE TABLE auth_issuances (
 job_id uuid PRIMARY KEY REFERENCES auth_jobs(id), connection_id uuid NOT NULL REFERENCES auth_connections(id),
 blob_id uuid NOT NULL, state text NOT NULL CHECK(state IN ('unsent','submitted','response_saved','unknown')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION rba_diagnostics(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) FROM jsonb_each(CASE WHEN jsonb_typeof(v)='object' THEN v ELSE '{}'::jsonb END)
 WHERE (key=ANY(ARRAY['stage','recoveryStage']) AND value#>>'{}'=ANY(ARRAY['browser_start','navigation','authentication','inventory_request','inventory','final_identity','save_state','identity','catalog','users','products','token_refresh','product_sso']))
 OR (key=ANY(ARRAY['endpoint','recoveryEndpoint']) AND value#>>'{}'=ANY(ARRAY['entry','profile','team','users','license_pools','catalog','inventory','native_refresh','token','login_status','other']))
 OR (key='providerError' AND value#>>'{}'=ANY(ARRAY['invalid_grant','invalid_token','invalid_request','invalid_client','unauthorized_client','access_denied','login_required','interaction_required','temporarily_unavailable','server_error']))
 OR (key=ANY(ARRAY['httpStatus','recoveryHttpStatus','authenticationHttpStatus','inventoryHttpStatus','refreshHttpStatus','identityHttpStatus']) AND jsonb_typeof(value)='number' AND value::text~'^[1-5][0-9]{2}$')
 OR (key=ANY(ARRAY['refreshAttempted','refreshAccepted','credentialCheckpointed','recoveryAttempted','loginRedirectObserved','refreshResponseReceived','refreshResponseSaved','inventoryRequestObserved','browserPageClosed','browserDisconnected']) AND jsonb_typeof(value)='boolean')
 OR (key=ANY(ARRAY['refreshRequests','blockedRefreshRequests','blockedRequiredRequests','blockedAuthenticationRequests']) AND jsonb_typeof(value)='number' AND value::text~'^(0|[1-9][0-9]{0,3}|10000)$')
 OR (key='recoveryDecision' AND value#>>'{}'=ANY(ARRAY['retry_scheduled','refresh_unknown','retry_exhausted','sign_in_required','verified']))
 OR (key='networkFailure' AND value#>>'{}'=ANY(ARRAY['timeout','dns','connection','tls','other']));
$$;
