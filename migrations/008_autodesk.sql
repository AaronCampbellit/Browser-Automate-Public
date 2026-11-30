ALTER TABLE runtimes DROP CONSTRAINT runtimes_site_check;
ALTER TABLE runtimes ADD CHECK(site IN ('lenovo','threatlocker','rocketcyber','infocyte','autodesk','synthetic'));
