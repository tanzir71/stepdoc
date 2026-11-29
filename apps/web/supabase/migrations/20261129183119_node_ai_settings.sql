-- Existing workspace RLS constrains both the old and new row identity.
-- Provider settings contain only authenticated ciphertext; never grant ID/name updates.
GRANT UPDATE(settings_json) ON stepdoc_v2.workspaces TO stepdoc_v2_app;
