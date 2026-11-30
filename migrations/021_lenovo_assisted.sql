ALTER TABLE runtime_actions DROP CONSTRAINT runtime_actions_workflow_check;
ALTER TABLE runtime_actions ADD CHECK(workflow IN ('bluebeam.create_user@1','autodesk.create_user@1','lenovo.search_devices@1','lenovo.add_device_to_cart@1','lenovo.create_quote@1','lenovo.prepare_quote_handoff@1','lenovo.verify_saved_quote@1'));
-- Preserve legacy action/incident history and existing credential grants.
