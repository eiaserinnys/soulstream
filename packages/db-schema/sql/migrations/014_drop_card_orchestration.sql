DROP TABLE IF EXISTS card_orchestration_dispatches;
DROP TABLE IF EXISTS card_orchestration_runs;
DROP TABLE IF EXISTS card_orchestration_state;
DELETE FROM system_settings WHERE setting_key='card_orchestration';
ALTER TABLE agent_profiles DROP COLUMN IF EXISTS dedicated_purpose;
