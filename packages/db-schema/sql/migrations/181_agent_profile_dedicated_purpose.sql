ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS dedicated_purpose TEXT CHECK (dedicated_purpose IN ('card_orchestration_decision'));
