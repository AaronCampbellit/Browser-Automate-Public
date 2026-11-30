ALTER TABLE runtime_actions DROP CONSTRAINT runtime_actions_workflow_check;
ALTER TABLE runtime_actions ADD CHECK(workflow IN ('bluebeam.create_user@1','autodesk.create_user@1','lenovo.search_devices@1'));
-- Existing API credentials receive no new workflow grants.
