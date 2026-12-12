import { createKeptDraft } from "../config/json-document-draft";

export const { read: readKeptIsolationDraft, keep: keepIsolationDraft, clear: clearKeptIsolationDraft } = createKeptDraft();

export const emptyIsolationDocument = () => ({
  additionalSensitiveRoots: [],
  writableSensitiveRoots: [],
  readOnlyReexposedPaths: [],
  nodes: {},
  localMcp: [],
  excludedMcpServerNames: [],
});
