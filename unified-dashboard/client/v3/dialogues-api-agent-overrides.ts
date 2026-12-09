export function overrideSampleProfile(base: Record<string, any>): Record<string, any> {
  return {
    ...structuredClone(base),
    agent_id: "override-sample",
    name: "노드별 설정 프로필",
    disallowed_tools: ["Write", "Edit", "NotebookEdit"],
    node_bindings: [
      {
        node_id: "sample-node", workspace_dir: "/home/sample/haniel-root/workspace",
        overrides: { default_preset: "sample-a", max_turns: 8, disallowed_tools: ["Write", "Bash(git push:*)"] },
      },
      { node_id: "sample-render-node", workspace_dir: "/home/sample/workspace", overrides: { backend: "claude", context_scope: "full" } },
    ],
  };
}

export function keepSampleOverrides(previous: Record<string, any>[] = [], next?: Record<string, any>[]) {
  return next?.map((binding) => ({
    ...binding,
    overrides: binding.overrides ?? previous.find((item) => item.node_id === binding.node_id)?.overrides ?? {},
  })) ?? previous;
}
