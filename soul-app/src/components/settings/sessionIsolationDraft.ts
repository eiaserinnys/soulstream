export const documentText = (value: unknown) => JSON.stringify(value, null, 2);

export const emptyIsolationDocument = () => ({
  additionalSensitiveRoots: [],
  writableSensitiveRoots: [],
  readOnlyReexposedPaths: [],
  nodes: {},
  localMcp: [],
  excludedMcpServerNames: [],
});

export function jsonSyntaxError(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}
