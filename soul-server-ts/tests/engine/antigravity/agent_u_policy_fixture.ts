/** 운영 agents.yaml의 agent-u 항목과 같은 시험용 목록. */
export const AGENT_U_SEAL_SCRIPTS =
  "/home/user/migration/sample-bootstrap/prod-state/agent-common-files/skills/seal/scripts";

export const AGENT_U_ALLOWED = [
  "Read",
  "Agent",
  "SendMessage",
  `Bash(python3 ${AGENT_U_SEAL_SCRIPTS}/seal.py spec:*)`,
  `Bash(python3 ${AGENT_U_SEAL_SCRIPTS}/haniel_approve.py:*)`,
  "Write(//home/user/workspace/.local/tmp/**)",
  "Edit(//home/user/workspace/.local/tmp/**)",
  "mcp__soulstream__get_card",
  "mcp__soulstream__update_card_now",
  "mcp__soulstream__create_agent_session",
  "mcp__atom__compile_subtree",
];

export const AGENT_U_DENIED = [
  "Glob",
  "Grep",
  "TodoWrite",
  "WebSearch",
  "WebFetch",
  "Agent(general-purpose)",
  "Agent(Explore)",
  "Agent(Plan)",
  "Agent(claude)",
  "Agent(statusline-setup)",
  "mcp__soulstream__delete_session",
  "mcp__atom__update_card",
];
