export interface AtomFetchConfig {
  enabled: boolean;
  serverUrl: string;
  apiKey?: string;
  resolveApiKey?: () => Promise<string>;
}

export interface ResolvedAtomFetchConfig {
  enabled: boolean;
  serverUrl: string;
  apiKey: string;
}

export function atomFetchConfigFromSkills(skills: {
  enabled: boolean;
  serverUrl: string;
  apiKey?: string;
  resolveApiKey?: () => Promise<string>;
}): AtomFetchConfig {
  return {
    enabled: skills.enabled,
    serverUrl: skills.serverUrl,
    ...(skills.apiKey === undefined ? {} : { apiKey: skills.apiKey }),
    ...(skills.resolveApiKey === undefined ? {} : { resolveApiKey: skills.resolveApiKey }),
  };
}

export async function resolveAtomFetchConfig(atom: AtomFetchConfig): Promise<ResolvedAtomFetchConfig> {
  if (!atom.enabled || !atom.serverUrl) {
    return { enabled: atom.enabled, serverUrl: atom.serverUrl, apiKey: atom.apiKey ?? "" };
  }
  if (!atom.resolveApiKey) {
    return { enabled: atom.enabled, serverUrl: atom.serverUrl, apiKey: atom.apiKey ?? "" };
  }
  try {
    return { enabled: atom.enabled, serverUrl: atom.serverUrl, apiKey: await atom.resolveApiKey() };
  } catch {
    return { enabled: atom.enabled, serverUrl: atom.serverUrl, apiKey: "" };
  }
}
