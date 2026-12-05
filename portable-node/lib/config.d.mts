export function writeConfigGeneration(options: {
  templatesDir: string;
  configRoot: string;
  hostPort: number;
}): Promise<{ dir: string; files: Record<string, string>; generation: string }>;
