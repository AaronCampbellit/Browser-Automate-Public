ALTER TABLE runtime_actions DROP CONSTRAINT runtime_actions_workflow_check;
ALTER TABLE runtime_actions ADD CHECK(workflow IN (
 'bluebeam.create_user@1','autodesk.create_user@1','lenovo.search_devices@1',
 'lenovo.add_device_to_cart@1','lenovo.create_quote@1',
 'lenovo.prepare_quote_handoff@1','lenovo.verify_saved_quote@1',
 'lenovo.add_device_to_cart@2','lenovo.create_quote@2'
));
-- New exact workflow grants are required. Preserve old actions and locks.
