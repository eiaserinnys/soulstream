const soulstreamMcpServerNames = new Set(["soulstream", "soulstream-cogito", "soul-server-ts"]);

export function isSoulstreamMcpServerName(name: string): boolean {
  return soulstreamMcpServerNames.has(name.trim());
}

export function matchesSoulstreamMcpTool(entry: string, name: string): boolean {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(entry.trim()) ?? [];
  return !!server && isSoulstreamMcpServerName(server) && (tool === name || tool === "*");
}
